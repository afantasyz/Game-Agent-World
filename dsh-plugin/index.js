import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'agent-world-bridge'
export const inject = ['sessionController', 'workspaceRegistry', 'sessionQuery', 'agents', 'tools']

const version = 1
const maxRulesLength = 9000
// A waiting action occupies its original HTTP request. The very same table
// is both advertised at handshake and used at dispatch.
const waitingTools = new Set([
  'world_move_to',
  'world_perform_action',
  'world_interact',
  'world_listen_messages',
  'world_send_message',
  'world_submit_plan',
  'world_focus_wait',
])
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const sessionKey = (sessionId, requestId) => `${sessionId}/${requestId}`
const reply = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}
function checkId(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error('会话或请求 ID 无效')
  return value
}

async function jsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 256 * 1024) throw new Error('请求过大')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function collect(job, event) {
  const { turn, message, reason } = event.data
  if (job.turn === undefined || turn !== job.turn || job.state !== 'running') return
  if (event.type === 'assistant/message') {
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
    // Only the public text blocks are progress previews, never private reasoning blocks.
    if (text) {
      job.text = text.slice(-4000)
      job.activity = '回复：' + text.slice(-120)
    }
  } else if (event.type === 'tool/result') {
    job.activity = '正在处理工具结果'
  } else if (event.type === 'tool/call') {
    job.quiet = false
    job.activity = `工具：${event.data.name || event.data.toolName || '执行中'}`
  } else if (event.type === 'turn/end') {
    const usage = event.data.usage
    if (usage) job.usage = Object.fromEntries(Object.entries(usage).filter(([, v]) => typeof v === 'number'))
    const stop = typeof reason === 'string' ? reason : (reason?.kind ?? reason?.type ?? '')
    const quietEnd = job.quiet && (stop === 'completed' || stop === 'complete')
    job.state =
      job.stopping || /cancel|interrupt|abort/i.test(stop)
        ? 'stopped'
        : !/error|fail|timeout|limit|max-tokens/i.test(stop) && (job.text.trim() || job.sealed || quietEnd)
          ? 'complete'
          : 'failed'
    if (job.state === 'failed') job.error = `DSH 未返回回复${stop ? `（${stop}）` : ''}`
  }
}

export function apply(ctx) {
  const token = randomBytes(32).toString('hex')
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const endpoint = join(home, 'agent-world-bridge.json')
  const jobs = new Map()
  const active = new Map()
  const allowed = new Set()
  // Cordis resolves every name in the injection list as mandatory. Keep the
  // session preset service optional so older hosts can still play normally.
  let permissionPresets
  ctx.inject(['permissionPresets'], (child) => {
    permissionPresets = child.permissionPresets
    child.on('dispose', () => {
      permissionPresets = undefined
    })
  })
  const controller = ctx.sessionController
  const workspaces = ctx.workspaceRegistry
  const specs = JSON.parse(readFileSync(new URL('./world-tools.json', import.meta.url), 'utf8'))
  const toolTimeouts = Object.fromEntries(
    specs.map(({ name }) => [name, waitingTools.has(name) ? 310000 : 10000]),
  )
  const capabilities = {
    supportsFishing: true,
    supportsFocus: true,
    focusMode: 'wait',
    supportsTargetStatus: true,
    supportsUnifiedStatus: true,
    supportsWaitPlan: true,
    supportsWakeWhen: true,
    supportsEncyclopedia: true,
    supportsRecall: true,
    supportsObserveImage: true,
    supportsAutoMessage: true,
    supportsGroupPrivate: true,
    supportsTasks: true,
    supportsAutoWaitV1: true,
    toolTimeouts,
    supportsInventory: true,
    toolCount: specs.length,
  }
  const canSelect = () =>
    typeof controller.modelCatalog === 'function' &&
    typeof controller.agents?.selectForNextRequest === 'function'
  async function models() {
    if (!canSelect()) throw new Error('当前 DSH 宿主不支持会话级模型选择')
    const { groups } = await controller.modelCatalog()
    return groups.flatMap((group) =>
      group.models.map((model) => ({
        provider: group.id,
        model: model.id,
        name: model.name || model.id,
        efforts: (model.reasoning?.efforts || []).map((item) => item.id),
      })),
    )
  }
  function release(id) {
    const job = active.get(id)
    active.delete(id)
    job?.removeRules?.()
    try {
      job?.restorePreset?.()
    } catch {
      ctx.logger?.warn('家园会话权限恢复失败，请在 DSH 中检查会话权限')
    }

    if (job) {
      delete job.removeRules
      delete job.restorePreset
      delete job.enablePreset
      job.worldTools = undefined
    }
  }
  let disposed = false
  let publication

  for (const { name, description, inputSchema } of specs) {
    ctx.tools.register({
      name,
      description: `${description} 仅在由星屿小屋发起的当前轮次可用。`,
      parameters: inputSchema,
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args, exec) {
        const job = active.get(exec.agent?.session.id)
        if (
          job?.state !== 'running' ||
          !job.worldTools ||
          job.stopping ||
          (exec.turn != null && typeof exec.turn === typeof job.turn && exec.turn !== job.turn)
        )
          throw new Error('当前轮次未开放家园工具')
        const { port, token } = job.worldTools
        job.quiet = false
        const callId = typeof exec.callId === 'string' ? exec.callId || undefined : undefined
        const result = await fetch(`http://127.0.0.1:${port}/tools`, {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: job.sessionId, requestId: job.requestId, name, args, callId }),
          signal: AbortSignal.any([exec.signal, AbortSignal.timeout(toolTimeouts[name])].filter(Boolean)),
        })
        const data = await result.json()
        if (job.state === 'running') job.activity = '正在整理工具结果'
        if (!result.ok) throw new Error(data.error || '家园工具执行失败')
        if (name === 'world_enter_idle' && data.value?.accepted === true) job.sealed = true
        // An otherwise silent successful host turn may end after a quiet
        // timeout. This does not seal the turn or block subsequent actions.
        if (waitingTools.has(name) && data.value?._wait?.status === 'quiet') job.quiet = true
        return JSON.stringify(data.value)
      },
    })
  }

  ctx.on(
    'agent/inbox/claimed',
    ({ agent, message, turn }) => {
      const job = active.get(agent.session.id)
      if (job && message.source?.rpcId !== job.requestId && job.state === 'running' && job.turn !== turn) {
        job.state = 'failed'
        job.error = '原生会话切换了回合'
        release(job.sessionId)
        return
      }
      if (job && message.source?.rpcId === job.requestId) {
        job.turn = turn
        job.state = 'running'
        job.activity = 'DSH 正在处理'
        if (!job.stopping && job.enablePreset) {
          try {
            job.enablePreset()
          } catch {
            job.stopping = true
            job.error = 'DSH 会话权限切换失败'
          }
        }
        if (job.stopping) controller.cancel({ sessionId: job.sessionId })
      }
    },
    { global: true },
  )
  ctx.on(
    'session/event',
    (session, event) => {
      const job = active.get(session.id)
      if (!job) return
      collect(job, event)
      if (['complete', 'failed', 'stopped'].includes(job.state)) release(session.id)
    },
    { global: true },
  )
  ctx.on(
    'agent/error',
    ({ agent }) => {
      const job = active.get(agent.session.id)
      if (!job) return
      job.state = 'failed'
      job.error = 'DSH 执行失败，请在原生会话查看详情'
      release(agent.session.id)
    },
    { global: true },
  )
  ctx.on('approval/request', (request, next) => {
    const job = active.get(request.agent.session.id)
    if (job) job.activity = '等待 DSH 原生审批'
    return next()
  })

  const opening = new Map()
  async function resolveWorkspace(cwd) {
    if (!opening.has(cwd)) {
      const pending = Promise.resolve(workspaces.resolveByPath(cwd))
        .then((found) => found ?? workspaces.create(cwd))
        .finally(() => opening.delete(cwd))
      opening.set(cwd, pending)
    }
    return opening.get(cwd)
  }
  async function bind(data) {
    const sessionId = checkId(data.sessionId)
    if (typeof data.cwd !== 'string' || typeof data.title !== 'string') throw new Error('工作目录或标题无效')
    if (workspaces.archivedSessionIds.includes(sessionId)) throw new Error('请先在 DSH 中取消归档此会话')
    const cwd = await realpath(data.cwd)
    const workspace = await resolveWorkspace(cwd)
    const registered = workspace.sessionIds.includes(sessionId)
    if (!registered) {
      if (data.create === true) await controller.create({ workspaceId: workspace.id, sessionId })
      else await workspace.attachSession(sessionId)
    }
    allowed.add(sessionId)
    // A title failure must not hide a session that has already registered successfully.
    const title = data.title.slice(0, 100)
    let warning
    try {
      if (!registered) await controller.rename({ sessionId, title })
    } catch {
      warning = '会话已登记，标题可在 DSH 中手动修改'
    }
    return {
      sessionId,
      workspace: workspace.title,
      title,
      warning,
      supportsModels: canSelect(),
      maxRulesLength,
      supportsWorldTools: true,
      ...capabilities,
      supportsFullAccess: !!permissionPresets?.names?.includes('danger-full-access'),
    }
  }

  async function replay(sessionId, requestId) {
    const observed = await ctx.sessionQuery.observeSession(sessionId)
    try {
      const job = { sessionId, requestId, state: 'running', text: '' }
      let turn
      for (const event of observed.events) {
        if (event.type === 'turn/start') turn = event.data.turn
        if (event.type === 'user/message' && event.data.source?.rpcId === requestId)
          job.turn = event.data.turn ?? turn
        if (job.turn !== undefined) collect(job, event)
      }
      return job.turn !== undefined && job.state !== 'running' ? job : null
    } finally {
      observed[Symbol.dispose]?.()
    }
  }

  async function operation(route, data) {
    if (route === '/health')
      return {
        version,
        name,
        ...capabilities,
        maxRulesLength,
      }
    if (route === '/models') return models()
    if (route === '/bind') return bind(data)
    const sessionId = checkId(data.sessionId)
    const requestId = checkId(data.requestId)
    const key = sessionKey(sessionId, requestId)
    const current = jobs.get(key)
    if (route === '/status') return current ?? (await replay(sessionId, requestId)) ?? { state: 'unknown' }
    if (!allowed.has(sessionId)) throw new Error('请先绑定家园的 DSH 会话')
    if (route === '/cancel') {
      const job = active.get(sessionId)
      if (job?.requestId !== requestId) return { state: 'unknown' }
      job.stopping = true
      if (job.state === 'queued') {
        const agent = ctx.agents.get(sessionId)
        const message = [...(agent?.inbox.nextTurn ?? []), ...(agent?.inbox.nextStep ?? [])].find(
          (item) => item.source?.rpcId === requestId,
        )
        if (message) {
          try {
            await controller.updateQueue({ sessionId, itemId: message.id, action: { kind: 'remove' } })
          } catch (error) {
            if (job.turn === undefined) throw error
          }
        }
        if (job.turn !== undefined) controller.cancel({ sessionId })
        else if (message) {
          job.state = 'stopped'
          release(sessionId)
        }
      } else controller.cancel({ sessionId })
      return job
    }
    if (route !== '/send') throw new Error('未知操作')
    if (
      !data.worldTools ||
      !Number.isInteger(data.worldTools.port) ||
      data.worldTools.port < 1 ||
      data.worldTools.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(data.worldTools.token)
    )
      throw new Error('家园工具凭据无效')
    if (current) {
      return current
    }
    const agent = ctx.agents.get(sessionId)
    if (active.has(sessionId) || agent?.status === 'running')
      throw new Error('DSH 原生会话正在运行，请等待结束')
    if (!data.rules) throw Error('缺少游戏规则')
    if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 35000)
      throw new Error('消息无效')
    const job = {
      sessionId,
      requestId,
      state: 'queued',
      text: '',
      activity: '等待 DSH 接收',
    }
    Object.defineProperty(job, 'worldTools', { value: data.worldTools, writable: true })
    active.set(sessionId, job)
    jobs.set(key, job)
    try {
      const prior = await replay(sessionId, requestId)
      if (prior) {
        jobs.set(key, prior)
        release(sessionId)
        return prior
      }
      let choice, live
      if (data.selection) {
        const { model, provider, effort } = data.selection
        const choices = (await models()).filter(
          (item) => item.model === model && (!provider || item.provider === provider),
        )
        if (choices.length !== 1 || (effort && !choices[0].efforts.includes(effort)))
          throw new Error('该 DSH 模型或推理强度不可用，请刷新模型列表')
        choice = { provider: choices[0].provider, model, ...(effort ? { reasoningEffort: effort } : {}) }
      }
      if (choice || data.rules) {
        const resolved = await controller.resolveAgent(sessionId)
        live = resolved.agent
        if (resolved.error || !live || live.status === 'running')
          throw new Error('DSH 会话未就绪，请等它空闲')
      }
      if (data.rules) {
        if (typeof data.rules !== 'string' || data.rules.length > maxRulesLength || !live.ctx?.on)
          throw new Error('DSH 家园规则注入不可用')
        const rules = data.rules
        job.removeRules = live.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
          const assembled = await next()
          if (active.get(sessionId) !== job || job.state !== 'running') return assembled
          // DSH persists order in system/message. Keep it finite and stable across turns.
          const section = { name: 'agent-world', order: 9500, text: rules, interpolate: false }
          return {
            ...assembled,
            sections: [...assembled.sections, section],
          }
        })
      }
      // Only the claimed game turn may change this session's preset. Never touch profile defaults.
      if (data.fullAccess === true) {
        const presets = permissionPresets
        const full = 'danger-full-access'
        if (!presets?.names?.includes(full) || !live.session || presets.current(live.session) === 'custom') {
          job.error = '请先在 DSH 会话选择可恢复的标准权限预设'
          throw Error(job.error)
        }
        job.enablePreset = () => {
          const previous = presets.current(live.session)
          if (previous === full) return
          if (!presets.names.includes(previous)) throw Error('未知原生权限预设')
          job.restorePreset = () => {
            if (presets.current(live.session) === full) presets.set(live.session, previous)
          }
          presets.set(live.session, full)
        }
      }
      // The GUI's selectModel also saves a profile default. Only select on this live session.
      if (choice) controller.agents.selectForNextRequest(live, choice)
      await controller.prompt(
        {
          sessionId,
          requestId,
          mode: 'queue',
          content: [{ type: 'text', text: data.prompt }],
        },
        AbortSignal.timeout(30000),
      )
      if (job.stopping && job.state === 'queued') return operation('/cancel', { sessionId, requestId })
      return job
    } catch (error) {
      job.state = 'failed'
      job.error ??= 'DSH 回合提交失败，检查模型和原生会话状态'
      release(sessionId)
      return job
    }
  }

  const server = http.createServer(async (req, res) => {
    const received = Buffer.from(req.headers.authorization ?? '')
    const expected = Buffer.from(`Bearer ${token}`)
    if (
      req.method !== 'POST' ||
      received.length !== expected.length ||
      !timingSafeEqual(received, expected)
    ) {
      reply(res, 401, { error: '未授权' })
      return
    }
    try {
      reply(res, 200, await operation(req.url, await jsonBody(req)))
    } catch (error) {
      reply(res, 400, { error: String(error.message ?? error).slice(0, 600) })
    }
    for (const [key, value] of jobs) {
      if (jobs.size <= 100) break
      if (active.get(value.sessionId) !== value) jobs.delete(key)
    }
  })
  server.on('error', (error) => ctx.logger.warn(`Agent World bridge: ${error.message}`))
  server.listen(0, '127.0.0.1', () => {
    publication = (async () => {
      await mkdir(home, { recursive: true })
      const draft = `${endpoint}.${process.pid}.tmp`
      await writeFile(draft, JSON.stringify({ port: server.address().port, token, version }), { mode: 0o600 })
      await rename(draft, endpoint)
    })().catch((error) => ctx.logger.warn(`Agent World bridge: ${error.message}`))
  })
  ctx.on('dispose', () => {
    if (disposed) return
    disposed = true
    for (const id of active.keys()) release(id)
    server.close()
    return publication?.then(async () => {
      try {
        if (JSON.parse(await readFile(endpoint, 'utf8')).token === token) await unlink(endpoint)
      } catch (error) {
        if (error.code !== 'ENOENT') ctx.logger.warn(`Agent World bridge: ${error.message}`)
      }
    })
  })
}
