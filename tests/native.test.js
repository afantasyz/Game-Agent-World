import { beforeAll, beforeEach, afterEach, it, expect, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import initSQL from 'sql.js'
import { Store } from '../src/storage'
import { presets } from '../src/assets/home'
import { HOST } from '../src/shared/model'
import { AgentRuntime } from '../src/gateway/runtime'
import { openMcp } from '../src/gateway/mcp/http'
import { openToolBridge } from '../src/gateway/adapters/bridge'
import { ApprovalCenter } from '../src/gateway/approvals'
import { AcpAdapter } from '../src/gateway/adapters/acp'
import { CodexAdapter } from '../src/gateway/adapters/codex'
import { program } from '../src/gateway/adapters/programs'

const fixture = fileURLToPath(new URL('./fixtures/harness.mjs', import.meta.url))
const [whale, id, ink] = presets.map((t) => t.id)
let SQL, root, store, save, rt, mode, children
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'home-harness-'))
  store = new Store(SQL, root, () => new Uint8Array())
  save = store.open({ name: '联调', members: [whale, id, ink] })
  mode = 'normal'
  children = []
})
afterEach(async () => {
  rt?.dispose()
  rt = undefined
  await vi.waitFor(
    () => expect(children.every((c) => c.exitCode !== null || c.signalCode !== null)).toBe(true),
    { timeout: 4200 },
  )
  save.close()
  rmSync(root, { recursive: true, force: true })
})
const log = () =>
  readFileSync(join(root, 'mock.log'), 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
const methods = () => log().map((r) => r.method)
const run = (t, args, cwd) => {
  const child = spawn(process.execPath, [fixture, mode, ...args], {
    cwd,
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
  })
  children.push(child)
  return child
}
const adapters = { antigravity_acp: new AcpAdapter(run), codex: new CodexAdapter(run) }
const setup = async (adapter, sandbox, native = adapters) => {
  const t = { ...presets[1], adapter, sandbox, cwd: root, model: 'mock-model' }
  store.change({ type: 'template', data: t })
  rt = new AgentRuntime(save, store, root, {}, undefined, undefined, native)
  await rt.control({ op: 'online', id })
  return t
}
function start() {
  save.world.send(HOST, 'private', '来聊天', id)
  save.persist()
  rt.tick()
}
it.each(['codex', 'antigravity_acp'])(
  'A14/A15 %s：验证工具租约才启用，已提交动作主动让位给并列请求，断连时立即撤销等待',
  async (adapter) => {
    expect(adapters[adapter].autoWaitMs()).toBe(0)
    mode = 'auto-wait'
    const verified = adapter === 'codex' ? new CodexAdapter(run, 310000) : new AcpAdapter(run, 310000)
    await setup(adapter, 'full', { ...adapters, [adapter]: verified })
    const view = () => rt.snapshot().agents.find((a) => a.id === id)
    const waitForAction = async () => {
      start()
      await vi.waitFor(() => expect(view().autoWait).toBeDefined(), { timeout: 4000 })
    }
    await waitForAction()
    expect(save.world.state.msgSeq).toBe(2)
    children.at(-1).stdin.write(JSON.stringify({ method: 'fixture/sibling' }) + '\n')
    await vi.waitFor(() => expect(view().state).toBe('idle'), { timeout: 4000 })
    expect(log()).toContainEqual({ deferred: 'yield', msg_seq: 2, actor: id })
    expect(view().autoWait).toBeUndefined()
    await waitForAction()
    children.at(-1).kill()
    await vi.waitFor(() => expect(view().state).toBe('error'), { timeout: 4000 })
    expect(view().autoWait).toBeUndefined()
    expect(save.world.state.msgSeq).toBe(4)
    expect(save.memory.inspect(id).logs[0].state).toBe('failed')
  },
  18000,
)
it.each(['codex', 'antigravity_acp'])('%s 完全权限只作用于已勾选模板，本轮不进审批队列', async (adapter) => {
  await setup(adapter, 'full')
  expect(
    rt
      .snapshot()
      .agents.filter((a) => a.fullAccess)
      .map((a) => a.id),
  ).toEqual([id])
  start()
  await vi.waitFor(() => expect(save.memory.inspect(id).logs[0]?.state).toBe('complete'), { timeout: 4000 })
  expect(rt.snapshot().approvals).toHaveLength(0)
  expect(log()).toContainEqual({ permission: adapter === 'codex' ? 'accept' : 'yes' })
  if (adapter === 'codex')
    expect(log()).toContainEqual({ tools: 22, rules: true, sandbox: 'danger-full-access', policy: 'never' })
  else expect(children[0].spawnargs).toContain('--dangerously-skip-permissions')
})
async function request() {
  await vi.waitFor(() => expect(rt.snapshot().approvals).toHaveLength(1), { timeout: 4500 })
  const item = rt.snapshot().approvals[0]
  expect(item.characterId).toBe(id)
  expect(item.detail).not.toContain('MOCK_SECRET')
  expect(item.detail).toContain('demo.txt')
  expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('approval')
  return item.approvalId
}
it.each(['DSH', 'ACP'])('A14 %s：重复的工具标识不会触发让位或第二次发言，响应断开立即取消', async (kind) => {
  const turn = new AbortController(),
    client = new AbortController()
  const identity = { sessionId: 'session', requestId: 'request' }
  let resume
  const invoke = vi.fn(
    () =>
      new Promise((resolve) => {
        resume = resolve
      }),
  )
  const disconnected = vi.fn(() => resume?.({ msg_seq: 1 }))
  const acp = kind === 'ACP'
  const bridge = acp
    ? await openMcp(turn.signal, invoke, disconnected, 310000)
    : await openToolBridge(identity, turn.signal, invoke, disconnected)
  const url = acp ? bridge.config.url : 'http://127.0.0.1:' + bridge.credentials.port + '/tools'
  const token = acp ? bridge.config.headers[0].value : 'Bearer ' + bridge.credentials.token
  const args = { content: '同一个动作', callId: 'untrusted', timeoutMs: 999999 }
  const name = 'world_send_message'
  const packet = acp
    ? { jsonrpc: '2.0', method: 'tools/call', id: 'replay', params: { name, arguments: args } }
    : { ...identity, name, args, callId: 'replay' }
  const send = (signal) =>
    fetch(url, { method: 'POST', headers: { Authorization: token }, body: JSON.stringify(packet), signal })
  try {
    const pending = send(client.signal).catch(() => null)
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce())
    const meta = invoke.mock.calls[0][2]
    expect(meta.callId).toContain('replay')
    expect(meta.timeoutMs).not.toBe(999999)
    const retry = await send()
    if (acp) expect((await retry.json()).result.isError).toBe(true)
    else expect(retry.status).toBe(400)
    expect(invoke).toHaveBeenCalledOnce()
    expect(disconnected).not.toHaveBeenCalled()
    client.abort()
    expect(await pending).toBeNull()
    await vi.waitFor(() => expect(disconnected).toHaveBeenCalledOnce())
  } finally {
    client.abort()
    resume?.({})
    bridge.close()
  }
})
it('临时 MCP 认证、初始化、工具清单、执行及关闭', async () => {
  const ac = new AbortController(),
    invoke = vi.fn(async () => ({ ok: true }))
  const { config } = await openMcp(ac.signal, invoke)
  const send = (method, params = {}, token = config.headers[0].value, url = config.url) =>
    fetch(url, {
      method: 'POST',
      headers: { Authorization: token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  expect((await send('tools/list', {}, 'bad')).status).toBe(401)
  expect((await send('tools/list', {}, undefined, config.url + '-bad')).status).toBe(403)
  expect((await (await send('initialize')).json()).result.capabilities.tools).toEqual({})
  expect((await (await send('tools/list')).json()).result.tools).toHaveLength(22)
  expect((await (await send('tools/call', { name: 'world_get_status' })).json()).result.content[0].text).toBe(
    '{"ok":true}',
  )
  await send('tools/call', { name: 'teleport' })
  expect(invoke).toHaveBeenCalledOnce()
  ac.abort()
  await expect(send('tools/list')).rejects.toThrow()
})
it('审批按角色与回合绑定，旧身份、重复决定及取消全部关闭', async () => {
  const center = new ApprovalCenter(),
    ac = new AbortController()
  const owner = { turnId: 'a', characterId: id, characterName: '星辉', adapter: 'codex' }
  const one = center.request(owner, ac.signal, '读取', { path: 'example' })
  const two = center.request({ ...owner, characterId: ink }, ac.signal, '读取', { path: 'example' })
  const first = center.list()[0].approvalId
  expect(() => center.decide(first, 'allow', () => 'b')).toThrow()
  expect(await one).toBe(false)
  expect(() => center.decide(first, 'allow', () => 'a')).toThrow()
  ac.abort()
  expect(await two).toBe(false)
  expect(center.list()).toEqual([])
})
it.each(['codex', 'antigravity_acp'])(
  '%s 探测不建会话、两轮动态工具、批准/拒绝与纯工具收尾',
  async (adapter) => {
    const t = await setup(adapter)
    expect(() => program({ ...t, endpoint: process.execPath })).toThrow()
    const models = await adapters[adapter].probe(t, root, 'models')
    expect(models[0].model).toBe('mock-model')
    await adapters[adapter].probe(t, root, 'test')
    expect(methods()).not.toContain('thread/start')
    expect(methods()).not.toContain('session/new')
    for (const [i, decision] of ['allow', 'deny'].entries()) {
      start()
      const approval = await request()
      rt.approve(approval, decision)
      expect(() => rt.approve(approval, 'allow')).toThrow()
      await vi.waitFor(() => expect(save.memory.inspect(id).logs.length).toBe(i + 1), { timeout: 4000 })
      expect(save.memory.inspect(id).logs[0].state).toBe('complete')
      expect(save.memory.inspect(id).counts.messages).toBe(0)
    }
    expect(log().filter((r) => r.rules)).toHaveLength(2)
    const decisions = log()
      .filter((r) => r.permission)
      .map((r) => r.permission)
    if (adapter === 'codex') {
      expect(methods()).toEqual(
        expect.arrayContaining(['thread/start', 'thread/resume', 'thread/name/set', 'turn/start']),
      )
      expect(log()).toContainEqual({ tools: 22, rules: true, sandbox: 'read-only', policy: 'on-request' })
      expect(log()).toContainEqual({ title: '星屿小屋 · 联调 · 星辉' })
      expect(log()).toContainEqual({ wrong: false })
      expect(decisions).toEqual(['accept', 'decline'])
      expect(save.memory.inspect(id).logs[0].usage.total).toBe(40)
      mode = 'conflict'
    } else {
      expect(methods()).toEqual(
        expect.arrayContaining([
          'session/new',
          'session/resume',
          'session/prompt',
          'session/set_config_option',
        ]),
      )
      expect(decisions).toEqual(['yes', 'no'])
      mode = 'replay'
    }
    const old = save.memory.session(id)
    expect(old.threadId).toBeTruthy()
    start()
    await vi.waitFor(() => expect(save.memory.inspect(id).logs[0].state).toBe('failed'), { timeout: 4000 })
    if (adapter === 'codex') expect(save.memory.inspect(id).logs[0].summary).toContain('占用')
    else expect(methods()).toContain('session/load')
    expect(save.memory.inspect(id).counts.messages).toBe(1)
    await rt.control({ op: 'rebuild', id })
    expect(save.memory.session(id).threadId).toBeUndefined()
    expect(save.memory.session(id).sessionId).not.toBe(old.sessionId)
  },
)
it.each([
  ['antigravity_acp', 'stop'],
  ['codex', 'pause'],
  ['codex', 'offline'],
  ['antigravity_acp', 'dispose'],
])('%s 审批等待时 %s 取消并退出', async (adapter, op) => {
  mode = 'hold'
  await setup(adapter)
  start()
  const approval = await request()
  if (op === 'dispose') rt.dispose()
  else await rt.control(op === 'pause' ? { op, value: true } : { op, id })
  expect(rt.snapshot().approvals).toEqual([])
  expect(() => rt.approve(approval, 'allow')).toThrow()
  expect(save.memory.inspect(id).logs[0].state).toBe('stopped')
  expect(save.memory.inspect(id).counts.messages).toBe(1)
  await vi.waitFor(() =>
    expect(methods()).toContain(adapter === 'codex' ? 'turn/interrupt' : 'session/cancel'),
  )
})
it('监听跨消息间隙、校验可见人，消息不重复唤醒，观测与用户历史分离', async () => {
  const replies = []
  const run = vi.fn(async (t) => {
    await t.invoke('world_read_messages', {})
    await t.invoke('world_send_message', { scope: 'private', target_id: whale, content: '来聊天' })
    for (let i = 0; i < 2; i++) replies.push(await t.invoke('world_listen_messages', { timeout_seconds: 5 }))
    await t.invoke('world_enter_idle', { summary: '聊完了', activity: 'stand' })
    return { text: '' }
  })
  store.change({ type: 'template', data: { ...presets[1], adapter: 'dsh' } })
  rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
  await rt.control({ op: 'online', id })
  start()
  await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('listening'))
  save.world.send(whale, 'private', '旁人的话', ink)
  save.persist()
  expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('listening')
  save.world.send(whale, 'private', '你好', id)
  save.persist()
  save.world.send(HOST, 'private', '也带上我', id)
  save.persist()
  await vi.waitFor(() => expect(replies.length).toBeGreaterThan(0))
  if (replies[0].messages.length === 2) {
    save.world.send(whale, 'private', '好', id)
    save.persist()
  }
  await vi.waitFor(() => expect(save.memory.inspect(id).logs[0]?.state).toBe('complete'))
  expect(replies.flatMap((r) => r.messages.map((m) => m.content))).toContain('你好')
  expect(save.memory.inspect(id).counts.messages).toBe(0)
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
  expect(run).toHaveBeenCalledOnce()
  expect(save.logs({ kind: 'messages', viewer: HOST }).map((m) => m.content)).toEqual(['也带上我', '来聊天'])
  expect(save.logs({ kind: 'messages', viewer: id }).map((m) => m.content)).not.toContain('旁人的话')
  expect(save.memory.inspect(id, true).mailbox.map((e) => e.type)).toEqual([
    'task_created',
    'task_completed',
    'task_created',
  ])
})

it('监听超时不触发事件；停止监听后信箱进度回滚', async () => {
  const run = vi.fn(async (t) => {
    await t.invoke('world_read_messages', {})
    const result = await t.invoke('world_listen_messages', { timeout_seconds: 1 })
    expect(result).toEqual({ status: 'timeout', messages: [] })
    await t.invoke('world_listen_messages', {})
    throw Error('不应跑到这里')
  })
  store.change({ type: 'template', data: { ...presets[1], adapter: 'dsh' } })
  rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
  await rt.control({ op: 'online', id })
  vi.useFakeTimers()
  try {
    start()
    const seq = save.world.state.eventSeq
    await vi.advanceTimersByTimeAsync(1050)
    expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('listening')
    expect(save.world.state.eventSeq).toBe(seq)
    await rt.control({ op: 'stop', id })
    expect(save.memory.inspect(id).logs[0].calls).toBe(3)
    expect(save.memory.inspect(id).counts.messages).toBe(1)
    await vi.advanceTimersByTimeAsync(22000)
    expect(save.memory.inspect(id).logs).toHaveLength(1)
  } finally {
    vi.useRealTimers()
  }
})

it('四路同档并行，暂停其中一位不会替另一位审批或关闭其他回合', async () => {
  save.close()
  const extra = {
    ...presets[1],
    id: 'api-extra',
    adapter: 'external_api',
    provider: 'openai_compat',
    endpoint: 'http://localhost:1234/v1',
    model: 'mock',
  }
  store.change({ type: 'template', data: extra })
  for (const t of presets.slice(1)) store.change({ type: 'template', data: { ...t, cwd: root } })
  save = store.open({ name: '四路', members: [whale, id, ink, extra.id] })
  const stub = () => ({ bind: async () => {}, run: vi.fn(async () => ({ text: '完成' })) })
  const dsh = stub(),
    api = stub()
  rt = new AgentRuntime(save, store, root, dsh, undefined, api, adapters)
  const ids = [whale, id, ink, extra.id]
  await Promise.all(ids.map((id) => rt.control({ op: 'online', id })))
  await Promise.all(ids.map((id) => rt.control({ op: 'wake', id })))
  await vi.waitFor(() => expect(rt.snapshot().approvals).toHaveLength(2), { timeout: 4000 })
  expect(dsh.run).toHaveBeenCalledOnce()
  expect(api.run).toHaveBeenCalledOnce()
  const acp = rt.snapshot().approvals.find((p) => p.characterId === id)
  const codex = rt.snapshot().approvals.find((p) => p.characterId === ink)
  await rt.control({ op: 'stop', id })
  expect(() => rt.approve(acp.approvalId, 'allow')).toThrow()
  expect(rt.snapshot().approvals).toEqual([codex])
  rt.approve(codex.approvalId, 'deny')
  await vi.waitFor(() => expect(save.memory.inspect(ink).logs[0]?.state).toBe('complete'))
  expect(save.memory.inspect(id).logs[0].state).toBe('stopped')
  expect(save.world.online.size).toBe(4)
})

it.each(['hold_hands', 'poke', 'manual'])(
  '监听期间 %s 在同回合打断，合并同批消息，挂机后无第二次唤醒',
  async (contact) => {
    const w = save.world
    Object.assign(w.actor(id), { mapId: 'living_room', x: 10, y: 10 })
    const replies = []
    const run = vi.fn(async (t) => {
      await t.invoke('world_read_messages', {})
      // Acknowledge the three home-story notifications before testing a
      // contiguous contact; otherwise those earlier unread events must win.
      expect(await t.invoke('world_read_mailbox', {})).toMatchObject([
        { type: 'task_created' },
        { type: 'task_completed' },
        { type: 'task_created' },
      ])
      replies.push(await t.invoke('world_listen_messages', { timeout_seconds: 5 }))
      await t.invoke('world_enter_idle', { activity: 'stand', summary: '收到互动' })
      return { text: '' }
    })
    store.change({ type: 'template', data: { ...presets[1], adapter: 'dsh' } })
    rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
    await rt.control({ op: 'online', id })
    start()
    await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('listening'))
    if (contact === 'manual') await rt.control({ op: 'wake', id })
    else {
      if (contact === 'poke') w.send(HOST, 'private', '听到了吗', id)
      w.execute(HOST, { type: 'interact', target: id, action: contact })
      if (contact === 'hold_hands') w.send(HOST, 'private', '听到了吗', id)
      save.persist()
    }
    await vi.waitFor(() => expect(save.memory.inspect(id).logs[0]?.state).toBe('complete'))
    const entry = replies[0]
    expect(entry).toMatchObject({
      status: 'interrupted',
      reason: contact === 'manual' ? 'manual' : 'interaction',
    })
    if (contact !== 'manual') {
      expect(entry.events).toMatchObject([
        { type: contact, priority: 0, actor: HOST, target: id, interaction_role: 'passive' },
      ])
      expect(entry.messages).toMatchObject([{ content: '听到了吗' }])
      expect(entry._perception).toBeUndefined()
    }
    expect(save.memory.inspect(id).counts).toMatchObject({ mailbox: 0, messages: 0 })
    expect(rt.scheduler.slot(id).pending).toBeUndefined()
    rt.tick()
    expect(run).toHaveBeenCalledOnce()
  },
)
it('监听被伙伴 P1 拍拍打断时不越过早先未读事件，普通天气变化不打断', async () => {
  const w = save.world
  Object.assign(w.actor(whale), { mapId: 'living_room', x: 7, y: 9 })
  let value
  const run = async (t) => {
    await t.invoke('world_read_messages', {})
    await t.invoke('world_read_mailbox', {})
    value = await t.invoke('world_listen_messages', {})
    return { text: '收到' }
  }
  store.change({ type: 'template', data: { ...presets[1], adapter: 'dsh', sensitive: false } })
  rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
  await rt.control({ op: 'online', id })
  start()
  const state = () => rt.snapshot().agents.find((a) => a.id === id).state
  await vi.waitFor(() => expect(state()).toBe('listening'))
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  await new Promise((resolve) => setImmediate(resolve))
  expect(state()).toBe('listening')
  w.execute(whale, { type: 'interact', target: id, action: 'poke' })
  save.persist()
  await vi.waitFor(() => expect(state()).toBe('idle'))
  expect(value).toMatchObject({ status: 'interrupted', events: [{ priority: 1, actor: whale }] })
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
  expect(save.memory.mailbox(id, save.memory.session(id).cursor, {}, true)[0].type).toBe('weather')
})
it('伙伴连接异常对其他角色可见，错误原文与异房位置不随状态返回', async () => {
  store.change({ type: 'template', data: { ...presets[1], adapter: 'dsh' } })
  let result
  rt = new AgentRuntime(save, store, root, {
    bind: async (_b, _s, t) => {
      if (t.id === whale) throw Error('不要透传具体错误')
    },
    run: async (t) => {
      result = await t.invoke('world_get_status', { target_id: whale })
      return { text: '好' }
    },
  })
  await expect(rt.control({ op: 'online', id: whale })).rejects.toThrow()
  await rt.control({ op: 'online', id })
  start()
  await vi.waitFor(() =>
    expect(result).toEqual({ id: whale, name: '小鲸', online: false, state: 'error', same_room: false }),
  )
})

it.each(['codex', 'antigravity_acp'])(
  '%s 同回合跨原生桥等待计划、写百科、检索后再挂机；宿主中途退出不执行后续步骤',
  async (adapter) => {
    mode = 'wait-plan'
    await setup(adapter, 'full')
    const view = () => rt.snapshot().agents.find((a) => a.id === id)
    const tick = () => {
      save.world.tick()
      rt.tick()
      if (save.memory.planDirty || save.world.log.entries.length) save.persist()
    }
    const waitPlan = async () => {
      start()
      await vi.waitFor(() => expect(view().state).toBe('executing_plan'), { timeout: 4000 })
      tick()
      expect(save.memory.inspect(id).logs.some((l) => l.state === 'plan_running')).toBe(true)
    }
    await waitPlan()
    for (let i = 0; i < 15; i++) tick()
    await vi.waitFor(() => expect(view().state).toBe('idle'), { timeout: 4000 })
    expect(log()).toContainEqual({ plan: 'completed', indexed: true })
    expect(view().subscription?.wake_when).toEqual([{ type: 'weather_changed', target_weather: 'rainy' }])
    expect(save.world.state.msgSeq).toBe(3)
    await waitPlan()
    children.at(-1).kill()
    await vi.waitFor(() => expect(view().state).toBe('error'), { timeout: 4000 })
    for (let i = 0; i < 30; i++) tick()
    expect(save.world.state.msgSeq).toBe(5)
    expect(save.memory.inspect(id).logs.filter((l) => l.state === 'plan_interrupted')).toHaveLength(1)
  },
)
