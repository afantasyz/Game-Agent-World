import { it, expect, vi } from 'vitest'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import initSQL from 'sql.js'
import { apply } from '../dsh-plugin/index.js'
import { Store } from '../src/storage'
import { AgentRuntime } from '../src/gateway/runtime'
import { DshAdapter } from '../src/gateway/adapters/dsh'
import { HOST } from '../src/shared/model'

const waitActions = [
  'world_move_to',
  'world_perform_action',
  'world_interact',
  'world_send_message',
  'world_submit_plan',
]
const longTimeouts = Object.fromEntries(waitActions.map((name) => [name, 310000]))

it.each(['enter_idle', 'submit_plan', 'enter_focus', 'wait_timeout'])(
  'Mock Desktop → 真实插件和 DshAdapter 双向 HTTP → 唤醒、收信、回复、纯工具 %s 及急停',
  async (closing) => {
    const root = mkdtempSync(join(tmpdir(), 'mock-world-'))
    const store = new Store(await initSQL(), root, () => new Uint8Array())
    const waitTimeout = closing === 'wait_timeout'
    if (waitTimeout) store.change({ type: 'settings', data: { ...store.settings(), listenDefault: 1 } })
    const id = 'ai_deepseek',
      save = store.open({ name: '星屿', members: [id] })
    const events = {},
      registry = new Map(),
      workspace = { id: 'home', sessionIds: [] }
    const session = { id: save.memory.session(id).sessionId }
    let rulesHook,
      rules,
      received,
      turn = 0,
      hold = false,
      secondRead = false,
      err
    const nativeFetch = globalThis.fetch
    let dropped = false,
      callSerial = 0,
      finalJob,
      submitted = 0
    const agent = {
      session,
      ctx: {
        on(name, fn) {
          if (name === 'system-prompt/assemble') rulesHook = fn
          return () => {
            rulesHook = undefined
          }
        },
      },
    }
    const emit = (type, data) => events['session/event'](session, { type, data: { turn, ...data } })
    const call = async (name, args = {}) =>
      JSON.parse(
        await registry.get('world_' + name).execute(args, {
          agent,
          turn,
          callId: 'call-' + ++callSerial,
          signal: new AbortController().signal,
        }),
      )
    const cancel = vi.fn(() => emit('turn/end', { reason: 'cancel' }))
    let preset = 'workspace-write'
    const full = closing === 'submit_plan'
    if (full)
      store.change({
        type: 'template',
        data: { ...store.library().templates.find((t) => t.id === id), sandbox: 'full' },
      })
    const ctx = {
      inject(names, register) {
        expect(names).toEqual(['permissionPresets'])
        register({ permissionPresets: this.permissionPresets, on: () => {} })
      },
      permissionPresets: {
        names: ['workspace-write', 'danger-full-access'],
        current: () => preset,
        set: (s, p) => {
          expect(s).toBe(session)
          preset = p
        },
      },
      logger: { warn: () => {} },
      on: (k, f) => {
        events[k] = f
      },
      tools: { register: (t) => registry.set(t.name, t) },
      agents: { get: () => agent },
      workspaceRegistry: { archivedSessionIds: [], resolveByPath: () => workspace },
      sessionQuery: { observeSession: () => ({ events: [] }) },
      sessionController: {
        resolveAgent: () => ({ agent }),
        create: ({ sessionId }) => workspace.sessionIds.push(sessionId),
        rename: vi.fn(),
        cancel,
        modelCatalog: () => ({ groups: [{ id: 'mock', models: [{ id: 'test' }] }] }),
        agents: { selectForNextRequest: vi.fn() },
        prompt: async ({ requestId, content }) => {
          received = content[0].text
          events['agent/inbox/claimed']({ agent, message: { source: { rpcId: requestId } }, turn: ++turn })
          expect(preset).toBe(full ? 'danger-full-access' : 'workspace-write')
          const section = (await rulesHook(null, null, async () => ({ sections: [] }))).sections[0]
          expect(section.order).toBe(9500)
          rules = section.text
          emit('tool/call', { name: 'world_read_mailbox' })
          setTimeout(async () => {
            try {
              const graph = await call('get_map_graph')
              expect(graph.rooms).toHaveLength(5)
              expect(JSON.stringify(graph)).not.toContain(HOST)
              if (!hold) {
                expect(await call('read_mailbox', { mode: 'tasks' })).toMatchObject({
                  ongoing: [{ task_id: 'home_drinks' }],
                  done: [{ task_id: 'home_hello' }],
                })
              }
              await call('read_mailbox')
              const msgs = await call('read_messages')
              if (hold) {
                secondRead = msgs.some((m) => m.content === '第二条')
                return
              }
              if (closing === 'enter_idle') {
                expect(await call('inventory', { op: 'list' })).toMatchObject({
                  capacity: 12,
                  free_slots: 12,
                  items: [],
                })
                expect(
                  await call('interact', {
                    target_entity_id: 'obj_study_bookshelf',
                    action: 'take_item',
                    item_id: 'item_bookmark',
                  }),
                ).toMatchObject({ remaining: 1 })
                expect(await call('inventory', { op: 'use', item_id: 'item_bookmark' })).toMatchObject({
                  consumed: false,
                  remaining: 1,
                })
              }
              const reply = await call('send_message', {
                scope: 'private',
                target_id: HOST,
                content: '收到：' + msgs[0].content,
                ...(waitTimeout ? {} : { after: 'continue' }),
              })
              if (waitTimeout)
                expect(reply).toMatchObject({
                  resolved_scope: 'private',
                  _wait: { status: 'timeout', remaining_waits: 2 },
                })
              else expect(reply).not.toHaveProperty('_wait')
              await call('manage_notebook', { op: 'replace', content: '明天见' })
              if (closing === 'enter_idle' || waitTimeout)
                await call('enter_idle', { activity: 'read_book', summary: '已回复' })
              else if (closing === 'enter_focus') {
                expect(await call(closing, { reason: '测试' })).toMatchObject({
                  accepted: true,
                  baseline: { room: { map_id: 'study_room' } },
                })
                expect(await call('focus_wait')).toMatchObject({
                  status: 'event',
                  messages: [{ content: '退出' }],
                })
                expect(await call('exit_focus', { summary: '专注结束' })).toMatchObject({ exited: true })
                await call('enter_idle', { activity: 'stand', summary: '专注结束' })
              } else {
                const receipt = await call(closing, {
                  goal: '跳一跳',
                  after: 'continue',
                  steps: [{ tool: 'world_perform_action', args: { action: 'jump' } }],
                })
                expect(receipt).toMatchObject({
                  status: 'completed',
                  completed_steps: 1,
                  results: [{ executed: true }],
                })
                const entry = await call('manage_encyclopedia', {
                  op: 'create',
                  title: '跳跃',
                  content: '原地跳过一次',
                })
                const page = await call('recall', { op: 'search', query: '原地跳过一次' })
                expect(page.results[0].record_id).toBe('encyclopedia:' + entry.entry_id)
                await call('enter_idle', {
                  activity: 'stand',
                  summary: '已跳完',
                  wake_when: [{ type: 'weather_changed', target_weather: 'rainy' }],
                })
              }
              // No extra text after the closing tool.
              emit('turn/end', { reason: 'complete' })
            } catch (e) {
              err = e
              events['agent/error']({ agent })
            }
          }, 20)
        },
      },
    }
    const adapter = new DshAdapter(root, 10),
      runtime = new AgentRuntime(save, store, root, adapter)
    vi.stubEnv('DSH_HOME', root)
    try {
      vi.stubGlobal('fetch', async (url, init) => {
        const response = await nativeFetch(url, init)
        if (String(url).endsWith('/bind') || String(url).endsWith('/health')) {
          expect(await response.clone().json()).toMatchObject({
            supportsAutoWaitV1: true,
            supportsTasks: true,
            toolCount: 22,
            toolTimeouts: {
              ...longTimeouts,
              world_listen_messages: 310000,
              world_focus_wait: 310000,
              world_get_status: 10000,
            },
          })
        }
        if (waitTimeout && String(url).endsWith('/status')) finalJob = await response.clone().json()
        if (String(url).endsWith('/tools')) expect(JSON.parse(init.body).callId).toMatch(/^call-\d+$/)
        if (String(url).endsWith('/send')) submitted++
        if (!waitTimeout && !dropped && String(url).endsWith('/send')) {
          dropped = true
          await response.text()
          throw Error('模拟 DSH 已接收但响应断线')
        }
        return response
      })
      const timeout = vi.spyOn(AbortSignal, 'timeout')
      apply(ctx)
      await vi.waitFor(() => expect(existsSync(join(root, 'agent-world-bridge.json'))).toBe(true))
      expect(registry.size).toBe(22)
      for (const name of waitActions)
        expect(registry.get(name).parameters.properties.after.enum).toEqual(['auto', 'continue', 'wait'])
      expect(registry.get('world_listen_messages').parameters.properties).toHaveProperty('events')
      expect(registry.get('world_listen_messages').parameters.properties).toHaveProperty('wake_when')
      expect(await adapter.probe('models')).toMatchObject([{ provider: 'mock', model: 'test' }])
      expect(adapter.warning).toBeUndefined()
      await runtime.control({ op: 'online', id })
      expect(adapter.warning).toBeUndefined()
      if (closing === 'enter_idle') Object.assign(save.world.actor(id), { x: 5, y: 2 })
      save.world.send(HOST, 'private', '你好', id)
      expect(save.world.log.messages.length).toBe(1)
      save.persist()
      runtime.tick()
      if (waitTimeout) {
        await vi.waitFor(
          () => {
            runtime.tick()
            expect(save.logs({ kind: 'messages' })[0].content).toBe('收到：你好')
          },
          { timeout: 3500 },
        )
        expect(save.memory.inspect(id).logs).toHaveLength(0)
        await vi.waitFor(
          () => {
            runtime.tick()
            if (err) throw err
            expect(runtime.snapshot().agents[0].state).toBe('idle')
          },
          { timeout: 3500 },
        )
        expect(timeout).toHaveBeenCalledWith(310000)
        expect(finalJob).toMatchObject({ quiet: false, state: 'complete', text: '' })
        expect(finalJob.sealed).toBe(true)
        expect(save.memory.inspect(id).logs[0]).toMatchObject({ state: 'complete', calls: 7, summary: '已回复' })
        expect(save.memory.session(id).remind).toBe(false)
        expect(submitted).toBe(1)
        return
      }
      if (closing === 'enter_focus') {
        await vi.waitFor(() => expect(runtime.snapshot().agents[0].focus?.waiting).toBe(true), {
          timeout: 4000,
        })
        expect(timeout).toHaveBeenCalledWith(310000)
        expect(save.memory.inspect(id).logs).toHaveLength(0)
        expect(runtime.snapshot().agents[0].focus?.frame).toBe(1)
        save.world.send(HOST, 'private', '退出', id)
        save.persist()
        await vi.waitFor(
          () => {
            runtime.tick()
            expect(runtime.snapshot().agents[0].state).toBe('idle')
          },
          { timeout: 4000 },
        )
        expect(save.memory.inspect(id).logs[0].summary).toBe('专注结束')
        expect(submitted).toBe(1)
        expect(turn).toBe(1)
        expect(err).toBeUndefined()
        return
      }
      if (closing === 'submit_plan') {
        await vi.waitFor(() => expect(runtime.snapshot().agents[0].state).toBe('executing_plan'), {
          timeout: 4000,
        })
        expect(timeout).toHaveBeenCalledWith(310000)
        expect(save.memory.inspect(id).logs).toHaveLength(0)
        save.world.tick()
        runtime.tick()
      }
      await vi.waitFor(
        () => expect(save.memory.inspect(id).logs.some((l) => l.state === 'complete')).toBe(true),
        { timeout: 4000 },
      )
      expect(err).toBeUndefined()
      expect(dropped).toBe(true)
      expect(submitted).toBe(1)
      expect(received).toContain('[世界唤醒信号]')
      expect(received).not.toContain('你好')
      expect(received).toContain('收到 用户 的新消息')
      expect(received).toContain('唤醒原因：收到私聊')
      expect(rules).toContain('记忆恢复')
      expect(ctx.sessionController.rename).toHaveBeenCalledWith({
        sessionId: session.id,
        title: '星屿小屋 · 星屿 · 小鲸',
      })
      expect(save.memory.inspect(id).logs.find((l) => l.state === 'complete')).toMatchObject({
        state: 'complete',
        calls: 10,
        ...(closing === 'enter_idle' ? { report: { activity: 'read_book' } } : { summary: '已跳完' }),
      })
      expect(save.memory.notebook(id)).toBe('明天见')
      expect(save.memory.inspect(id).counts).toEqual({ mailbox: 0, messages: 0 })
      expect(save.logs({ kind: 'messages' })[0].content).toBe('收到：你好')
      expect(rulesHook).toBeUndefined()
      expect(preset).toBe('workspace-write')
      await expect(call('get_status')).rejects.toThrow()
      if (closing === 'submit_plan') {
        expect(runtime.snapshot().agents[0]).toMatchObject({
          state: 'idle',
          subscription: { wake_when: [{ type: 'weather_changed' }] },
        })
        expect(save.memory.inspect(id).logs.filter((l) => l.state === 'plan_completed')).toHaveLength(1)
      }
      hold = true
      save.world.send(HOST, 'private', '第二条', id)
      save.persist()
      runtime.tick()
      await vi.waitFor(() => expect(turn).toBe(2))
      await vi.waitFor(() => expect(secondRead).toBe(true))
      await vi.waitFor(() => expect(runtime.snapshot().agents[0].state).toBe('thinking'))
      await runtime.control({ op: 'pause', value: true })
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
      expect(save.memory.inspect(id).logs[0].state).toBe('stopped')
      expect(preset).toBe('workspace-write')
      expect(save.memory.inspect(id).counts.messages).toBe(1)
    } finally {
      runtime.dispose()
      save.close()
      await events.dispose?.()
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      rmSync(root, { recursive: true, force: true })
    }
  },
)

it('同号旧插件有 20 个工具但缺少 wait 标识，在探测及绑定时提示覆盖重装', async () => {
  const adapter = new DshAdapter()
  const response = {
    sessionId: 'test',
    name: 'agent-world-bridge',
    version: 1,
    toolCount: 20,
    supportsFishing: true,
    supportsFocus: true,
    supportsWorldTools: true,
    maxRulesLength: 9000,
  }
  vi.spyOn(adapter, 'post').mockResolvedValue(response)
  await expect(adapter.probe('test')).rejects.toThrow('覆盖安装')
  await expect(adapter.bind({ sessionId: 'test' }, new AbortController().signal)).rejects.toThrow('覆盖安装')
})

it('0.5.0 wait 插件缺少目标查询和长交互标识，提示升级到 0.10.0', async () => {
  const adapter = new DshAdapter()
  vi.spyOn(adapter, 'post').mockResolvedValue({
    sessionId: 'test',
    name: 'agent-world-bridge',
    version: 1,
    toolCount: 20,
    supportsFishing: true,
    supportsFocus: true,
    focusMode: 'wait',
    supportsWorldTools: true,
    maxRulesLength: 9000,
  })
  await expect(adapter.probe('test')).rejects.toThrow('0.10.0')
  await expect(adapter.bind({ sessionId: 'test' }, new AbortController().signal)).rejects.toThrow('0.10.0')
})

it.each([
  [20, true],
  [21, undefined],
  [21, false],
  [22, true],
])('DSH /health 与 /bind 同时校验工具数 %i 和 supportsInventory=%s', async (toolCount, supportsInventory) => {
  const adapter = new DshAdapter()
  vi.spyOn(adapter, 'post').mockResolvedValue({
    sessionId: 'test',
    name: 'agent-world-bridge',
    version: 1,
    toolCount,
    supportsWorldTools: true,
    supportsFishing: true,
    supportsFocus: true,
    focusMode: 'wait',
    supportsTargetStatus: true,
    supportsInventory,
    maxRulesLength: 9000,
  })
  await expect(adapter.probe('test')).rejects.toThrow('0.10.0')
  await expect(adapter.bind({ sessionId: 'test' }, new AbortController().signal)).rejects.toThrow('0.10.0')
})

const capability = {
  sessionId: 'test',
  name: 'agent-world-bridge',
  version: 1,
  toolCount: 22,
  supportsWorldTools: true,
  supportsFishing: true,
  supportsFocus: true,
  focusMode: 'wait',
  supportsTargetStatus: true,
  supportsInventory: true,
  supportsUnifiedStatus: true,
  supportsWaitPlan: true,
  supportsWakeWhen: true,
  supportsEncyclopedia: true,
  supportsRecall: true,
  supportsObserveImage: true,
  supportsAutoMessage: true,
  supportsGroupPrivate: true,
  maxRulesLength: 9000,
}

it.each([
  'supportsWaitPlan',
  'supportsWakeWhen',
  'supportsEncyclopedia',
  'supportsRecall',
  'supportsObserveImage',
  'supportsAutoMessage',
  'supportsGroupPrivate',
])('即使有22项也必须在探测与绑定都支持 %s', async (flag) => {
  const adapter = new DshAdapter()
  const post = vi.spyOn(adapter, 'post').mockResolvedValue({ ...capability, [flag]: undefined })
  await expect(adapter.probe('test')).rejects.toThrow('0.10.0')
  await expect(adapter.bind({ sessionId: 'test' }, new AbortController().signal)).rejects.toThrow('0.10.0')
  post.mockResolvedValue({ ...capability, toolCount: 20 })
  await expect(adapter.probe('test')).rejects.toThrow('0.10.0')
})
const legacyTasks = { ...capability, supportsTasks: true }
const current = { ...legacyTasks, supportsAutoWaitV1: true, toolTimeouts: longTimeouts }

it('0.9.0/0.9.1 探测及绑定都可上线；0.10.0 双握手后清除提示', async () => {
  const adapter = new DshAdapter()
  const post = vi.spyOn(adapter, 'post').mockResolvedValue(capability)
  expect(await adapter.probe('test')).toEqual([])
  expect(adapter.warning).toContain('0.10.0')
  await adapter.bind({ sessionId: 'test' }, new AbortController().signal)
  expect(adapter.warning).toContain('主线')
  post.mockResolvedValue(legacyTasks)
  await adapter.probe('test')
  expect(adapter.warning).toContain('手动监听')
  expect(adapter.warning).not.toContain('主线')
  await adapter.bind({ sessionId: 'test' }, new AbortController().signal)
  expect(adapter.warning).toContain('手动监听')
  post.mockResolvedValue(current)
  await adapter.probe('test')
  expect(adapter.warning).toBeUndefined()
  post.mockResolvedValueOnce(capability)
  await adapter.bind({ sessionId: 'test' }, new AbortController().signal)
  expect(adapter.warning).toContain('主线')
  await adapter.bind({ sessionId: 'test' }, new AbortController().signal)
  expect(adapter.warning).toBeUndefined()
})

it('A15 每一轮都按双端能力重选文案及等待时限，热降级、残缺或错误的超时表只走立即路径', async () => {
  const adapter = new DshAdapter()
  const signal = new AbortController().signal
  const sent = []
  let bound = current,
    healthy = current
  vi.spyOn(adapter, 'post').mockImplementation(async (route, data) => {
    if (route === '/bind') return bound
    if (route === '/health') return healthy
    if (route === '/send') {
      sent.push({ rules: data.rules, prompt: data.prompt })
      return { sessionId: 'test', requestId: data.requestId, state: 'complete', text: '完成' }
    }
    throw Error('意外的请求：' + route)
  })
  const run = async (ms) => {
    const mode = ms ? '自动' : '手动'
    const configureWait = vi.fn((duration) => ({
      rules: duration ? '自动' : '手动',
      prompt: String(duration),
    }))
    await adapter.run({
      signal,
      sessionId: 'test',
      requestId: String(sent.length),
      binding: { sessionId: 'test' },
      configureWait,
    })
    expect(configureWait).toHaveBeenCalledExactlyOnceWith(ms)
    expect(sent.at(-1)).toEqual({ rules: mode, prompt: String(ms) })
  }
  await run(310000)
  for (const incomplete of [
    capability,
    legacyTasks,
    { ...current, supportsAutoWaitV1: false },
    { ...current, supportsAutoWaitV1: 'true' },
    { ...current, toolTimeouts: undefined },
    { ...current, toolTimeouts: { ...longTimeouts, world_send_message: '310000' } },
    ...waitActions.map((name) => ({
      ...current,
      toolTimeouts: { ...longTimeouts, [name]: name === 'world_interact' ? 70000 : 10000 },
    })),
  ]) {
    bound = incomplete
    healthy = current
    await run(0)
    bound = current
    healthy = incomplete
    await run(0)
  }
  healthy = current
  await run(310000)
})
