import type { AgentAdapter, Binding, Turn } from '..'
import type { Template } from '../../shared/model'
import type { ModelChoice } from '../../shared/agents'
import { toolSpecsFor } from '../../core/tools/schema'
import { trackCalls } from './bridge'
import { clientInfo, Rpc, type Params } from './rpc'
import { launch, nativeToolBudgetMs, program, type Launch } from './programs'

const approvals: Record<string, string> = {
  'item/commandExecution/requestApproval': '执行本机命令',
  'item/fileChange/requestApproval': '修改工作区文件',
  'item/permissions/requestApproval': '授予本轮权限',
}
export class CodexAdapter implements AgentAdapter {
  constructor(
    private spawn: Launch = launch,
    private readonly toolBudgetMs = spawn === launch ? nativeToolBudgetMs : 0,
  ) {}
  autoWaitMs() {
    return this.toolBudgetMs
  }
  async bind(_: Binding, signal: AbortSignal, t?: Template) {
    signal.throwIfAborted()
    if (!t) throw Error('缺少 Codex 模板')
    if (this.spawn === launch) program(t)
  }
  private async connect(t: Template, cwd: string, signal: AbortSignal) {
    const rpc = new Rpc(this.spawn(t, ['app-server'], cwd), signal)
    try {
      await rpc.request('initialize', { clientInfo, capabilities: { experimentalApi: true } })
      rpc.notify('initialized')
      return rpc
    } catch (e) {
      await rpc.close()
      throw e
    }
  }
  async probe(t: Template, cwd: string, _op: 'test' | 'models') {
    const rpc = await this.connect(t, cwd, AbortSignal.timeout(45000))
    try {
      const models: ModelChoice[] = []
      const seen = new Set<string>()
      let cursor
      do {
        const page = await rpc.request('model/list', { limit: 100, includeHidden: false, cursor })
        for (const m of page.data)
          if (!m.hidden)
            models.push({ provider: '', model: m.model || m.id, name: m.displayName || m.model || m.id })
        cursor = page.nextCursor
        if (seen.has(cursor)) break
        seen.add(cursor)
      } while (cursor)
      return models
    } finally {
      await rpc.close()
    }
  }
  async run(turn: Turn) {
    if (!turn.native) throw Error('缺少 Codex 配置')
    const {
      binding: { cwd, title },
      signal,
      native: { template: t, threadId: prior, approve, saveThread },
    } = turn
    const rpc = await this.connect(t, cwd, signal)
    const timeoutMs = turn.autoWait ? this.autoWaitMs() : 0
    const toolSpecs = toolSpecsFor(timeoutMs > 0)
    const track = trackCalls()
    let turnId: string | undefined,
      threadId: string | undefined,
      accepting = false
    rpc.interrupt = () => {
      if (turnId) rpc.notify('turn/interrupt', { threadId, turnId }, true)
    }
    try {
      const settings = {
        cwd,
        sandbox:
          t.sandbox === 'full'
            ? 'danger-full-access'
            : t.sandbox === 'workspace-write'
              ? 'workspace-write'
              : 'read-only',
        approvalPolicy: t.sandbox === 'full' ? 'never' : 'on-request',
        developerInstructions: turn.rules,
      }
      const { thread } = prior
        ? await rpc.request('thread/resume', { ...settings, threadId: prior, excludeTurns: true })
        : await rpc.request('thread/start', { ...settings, ephemeral: false, dynamicTools: toolSpecs })
      if (thread?.status?.type === 'active') throw Error('Codex 会话正在使用，请稍后重试或新建会话')
      threadId = thread.id
      if (!threadId || (prior && threadId !== prior)) throw Error('Codex 会话归属不匹配')
      if (!prior) {
        saveThread(threadId)
        await rpc.request('thread/name/set', { threadId, name: title })
      }
      const parts = new Map<string, string>()
      const actions = new Map<string, unknown>()
      let usage: Record<string, number> | undefined
      let complete!: (v: Params) => void
      const done = new Promise<Params>((resolve) => {
        complete = resolve
      })
      const current = (p: Params) =>
        accepting && !signal.aborted && !!turnId && p.threadId === threadId && p.turnId === turnId
      const event = (method: string, p: Params) => {
        if (!accepting || p.threadId !== threadId || !turnId) return
        if (method === 'turn/completed' && p.turn?.id === turnId) {
          accepting = false
          complete(p.turn)
          return
        }
        if (!current(p)) return
        if (method === 'item/agentMessage/delta') {
          const part = ((parts.get(p.itemId) ?? '') + (p.delta ?? '')).slice(-5000)
          parts.set(p.itemId, part)
          turn.progress('回复：' + part.slice(-110))
        } else if (method === 'item/completed' && p.item?.type === 'agentMessage') {
          parts.set(p.item.id, p.item.text ?? parts.get(p.item.id) ?? '')
        } else if (
          method === 'item/started' &&
          ['commandExecution', 'fileChange', 'mcpToolCall'].includes(p.item?.type)
        ) {
          const item = p.item
          if (item.id)
            actions.set(item.id, {
              command: item.command,
              cwd: item.cwd,
              paths: item.changes?.map((c: Params) => c.path),
            })
          turn.progress('正在使用本机工具')
        } else if (method === 'thread/tokenUsage/updated') {
          const u = p.tokenUsage?.last
          if (u && Number.isSafeInteger(u.totalTokens)) {
            usage = {
              total: u.totalTokens,
              input: Number(u.inputTokens) || 0,
              output: Number(u.outputTokens) || 0,
            }
            turn.progress('正在处理回复', usage)
          }
        }
      }
      // Some servers flush notifications in the same stdout chunk as the start response.
      const early: [string, Params][] = []
      let started: Promise<any>
      rpc.notification = (method, p) => {
        if (turnId) event(method, p)
        else if (p.threadId === threadId && early.length < 1024) early.push([method, p])
      }
      rpc.requestHandler = async (method, p, requestId) => {
        if (!turnId) await started
        if (method === 'item/tool/call') {
          try {
            if (!current(p) || typeof p.tool !== 'string' || !toolSpecs.some((s) => s.name === p.tool))
              throw Error('当前回合未开放此工具')
            // Older envelopes may only carry the transport request ID.
            const fallback =
              typeof requestId === 'number' || typeof requestId === 'string'
                ? 'rpc:' + JSON.stringify(requestId)
                : undefined
            const callId = track(p.callId ?? p.itemId ?? fallback)
            const value = await turn.invoke(p.tool, p.arguments, {
              callId,
              timeoutMs: callId ? timeoutMs : 0,
            })
            return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] }
          } catch (e) {
            return {
              success: false,
              contentItems: [
                { type: 'inputText', text: e instanceof Error ? e.message.slice(0, 220) : '调用失败' },
              ],
            }
          }
        }
        if (method === 'item/tool/requestUserInput') return { answers: {} }
        if (!Object.hasOwn(approvals, method)) return
        const { threadId: _, turnId: __, itemId, ...detail } = p
        if (actions.has(itemId)) detail.operation = actions.get(itemId)
        const allow =
          current(p) &&
          (t.sandbox === 'full' || (await approve('Codex · ' + approvals[method], detail))) &&
          current(p)
        if (method === 'item/permissions/requestApproval')
          return { permissions: allow ? p.permissions : {}, scope: 'turn' }
        return { decision: allow ? 'accept' : 'decline' }
      }
      signal.throwIfAborted()
      started = rpc.request('turn/start', {
        threadId,
        model: t.model || undefined,
        effort: t.effort,
        input: [{ type: 'text', text: turn.prompt }],
      })
      turnId = (await started).turn?.id
      if (!turnId) throw Error('缺少 Codex 回合标识')
      signal.throwIfAborted()
      accepting = true
      for (const [method, p] of early) event(method, p)
      const result = await rpc.until(done)
      if (result.status !== 'completed') throw Error('Codex 回合未正常结束，请检查登录、模型与原生会话')
      if (!parts.size)
        for (const item of result.items ?? []) if (item.type === 'agentMessage') parts.set(item.id, item.text)
      return { text: [...parts.values()].join(''), usage }
    } finally {
      accepting = false
      // Do not keep executing steps while waiting for a dead RPC child to exit.
      turn.disconnectPlan?.()
      await rpc.close()
    }
  }
}
