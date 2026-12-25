import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { Store, type Save } from '../src/storage'
import { HOST } from '../src/shared/model'
import { presets } from '../src/assets/home'
import { AgentRuntime } from '../src/gateway/runtime'
import type { Turn } from '../src/gateway'
import { GameToolExecutor } from '../src/core/tools'
import { tools, toolSpecs } from '../src/core/tools/schema'

const SQL = initSQL()
const [id, peer, other] = presets.map((p) => p.id)
let root: string, store: Store, save: Save, rt: AgentRuntime, now: number
let turns: Turn[], requests: { ok: (text?: string) => void; fail: () => void }[]
const view = () => rt.snapshot().agents.find((a) => a.id === id)!
const logs = () => save.memory.inspect(id, true).logs
const counts = () => save.memory.inspect(id, true).counts
const advance = (ms: number) => {
  now += ms
  rt.tick()
}
const enter = () => rt.control({ op: 'enterFocus', id, reason: '协作' })
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const finish = async (text = '') => {
  requests.at(-1)!.ok(text)
  await flush()
}
const tool = (name: string, input: unknown = {}) => turns.at(-1)!.invoke('world_' + name, input)
function send(text: string, from = HOST) {
  save.world.send(from, 'private', text, id)
  save.persist()
}
async function start(chat = false) {
  if (chat)
    store.change({
      type: 'template',
      data: { ...presets[0], adapter: 'external_api', provider: 'deepseek', budget: 1 },
    })
  const adapter = {
    bind: async () => {},
    run: (turn: Turn) =>
      new Promise<{ text: string }>((resolve, reject) => {
        turns.push(turn)
        requests.push({ ok: (text = '') => resolve({ text }), fail: () => reject(Error('断链')) })
        turn.signal.addEventListener('abort', () => reject(turn.signal.reason), { once: true })
      }),
  }
  rt = new AgentRuntime(save, store, root, adapter, undefined, adapter)
  await rt.control({ op: 'online', id })
}
beforeEach(async () => {
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  root = mkdtempSync(join(tmpdir(), 'world-focus-'))
  store = new Store(await SQL, root, () => new Uint8Array())
  store.change({ type: 'template', data: { ...presets[0], budget: 1 } })
  save = store.open({ name: '协作', members: [id, peer, other] })
  turns = []
  requests = []
})
afterEach(() => {
  rt?.dispose()
  save.close()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})
it('22 工具固定顺序，专注参数与非专注互斥', async () => {
  expect(toolSpecs.map((s) => s.name)).toEqual(
    'observe_area observe_image get_status move_to perform_action interact read_mailbox listen_messages read_messages send_message manage_notebook manage_diary read_guide enter_idle submit_plan get_map_graph enter_focus focus_wait exit_focus inventory manage_encyclopedia recall'
      .split(' ')
      .map((k) => 'world_' + k),
  )
  const x = new GameToolExecutor(save, id, new AbortController().signal, 3)
  for (const name of ['world_exit_focus', 'world_focus_wait'])
    await expect(x.execute(name, {})).rejects.toThrow('专注')
  expect(await x.execute('world_read_guide', { topic: 'focus_mode' })).toContain('world_exit_focus')
  for (const data of [
    { reason: ' ' },
    { reason: 'x', interval_seconds: 1 },
    { reason: 'x', max_minutes: 61 },
    { reason: 'x', heartbeat_seconds: 14 },
  ])
    expect(tools.world_enter_focus.safeParse(data).success).toBe(false)
})
it('执行计划与专注互斥，禁互聊期间不能向其他角色发言', async () => {
  await start()
  await rt.control({ op: 'wake', id })
  const planned = tool('submit_plan', {
    goal: '走动',
    steps: [{ tool: 'world_move_to', args: { map_id: 'courtyard', x: 11, y: 9 } }],
  })
  expect(view().state).toBe('executing_plan')
  await expect(enter()).rejects.toThrow('正在处理')
  await rt.control({ op: 'wake', id })
  expect(await planned).toMatchObject({ status: 'interrupted' })
  await idle()
  await finish()
  await enter()
  expect(view().state).toBe('focus')
  await rt.control({ op: 'playerOnly', value: true })
  await expect(tool('send_message', { scope: 'private', target_id: peer, content: '你好' })).rejects.toThrow(
    '禁互聊',
  )
  await tool('send_message', { scope: 'private', target_id: HOST, content: '你好' })
  await finish('结束')
  expect(rt.scheduler.slot(id).streak).toBe(0)
})

const idle = () => tool('enter_idle', { activity: 'stand', summary: '已休息' })
it('普通预算 +1 进入后同一回合行动、静默去重、事件与心跳，退出后仍要主动挂机', async () => {
  await start()
  send('出发')
  rt.tick()
  await tool('read_messages')
  expect(
    await tool('enter_focus', {
      reason: '协作',
      observe_format: 'ascii',
      interval_seconds: 2,
      heartbeat_seconds: 15,
    }),
  ).toMatchObject({
    accepted: true,
    baseline: { room: { ascii: expect.stringContaining('@') }, messages: [] },
  })
  expect(turns[0].phase?.()).toBe('focus')
  for (const name of ['enter_idle', 'submit_plan', 'listen_messages', 'enter_focus'])
    await expect(tool(name)).rejects.toThrow('world_focus_wait')
  await tool('perform_action', { action: 'face', direction: 'up' })
  const wait = tool('focus_wait')
  advance(2000)
  advance(2000)
  expect(view().focus).toMatchObject({ frame: 1, waiting: true })
  await expect(tool('get_status')).rejects.toThrow('串行')
  save.world.actor(id).x++
  advance(1999)
  expect(view().focus?.waiting).toBe(true)
  advance(1)
  expect(await wait).toMatchObject({ status: 'diff', self: { to: { facing: 'up' } } })
  const next = tool('focus_wait')
  send('看这里')
  expect(await next).toMatchObject({ status: 'event', messages: [{ content: '看这里' }] })
  const heartbeat = tool('focus_wait', { timeout_seconds: 300 })
  advance(15000)
  expect(await heartbeat).toEqual({
    status: 'heartbeat',
    unchanged_seconds: 15,
    elapsed_seconds: 21,
    remaining_seconds: 879,
  })
  expect(await tool('exit_focus', { summary: '散步结束' })).toMatchObject({ exited: true })
  expect(view().focus).toBeUndefined()
  expect(turns[0].phase?.()).toBe('post_focus_grace')
  expect(logs()).toHaveLength(0)
  await tool('manage_notebook', { op: 'replace', content: '去过书房' })
  await idle()
  await expect(tool('get_status')).rejects.toThrow('收尾')
  await finish()
  expect(logs()[0].report?.summary).toBe('已休息')
  expect(view().state).toBe('idle')
  expect(turns).toHaveLength(1)
})
it('预武装直达，基准隔离；思考期外部变化保留，同步交互和转向不回声，过门重新给全量', async () => {
  await start()
  const a = save.world.actor(id)
  Object.assign(a, { mapId: 'living_room', x: 10, y: 2 })
  await enter()
  expect(turns[0].prompt).toContain('"baseline"')
  expect(turns[0].prompt).toContain('协作')
  expect(turns[0].prompt).not.toContain(other)
  save.world.actor(peer).x++
  await tool('interact', { target_entity_id: 'obj_living_fireplace', action: 'toggle' })
  await tool('perform_action', { action: 'face', direction: 'left' })
  expect(await tool('focus_wait')).toEqual({
    status: 'diff',
    actors_diff: { changed: [{ id: peer, name: '星辉', x: save.world.actor(peer).x }] },
  })
  const walk = tool('move_to', { map_id: 'living_room', x: 10, y: 4 })
  for (let i = 0; i < 40; i++) save.world.tick()
  expect(await walk).toMatchObject({ status: 'arrived' })
  const quiet = tool('focus_wait', { timeout_seconds: 1 })
  advance(5000)
  expect(await quiet).toMatchObject({ status: 'heartbeat', unchanged_seconds: 5 })
  a.mapId = 'study_room'
  expect(await tool('focus_wait')).toMatchObject({
    status: 'diff',
    map_changed: true,
    room: { map_id: 'study_room', actors: [], objects: expect.any(Array) },
  })
  await finish('直接结束')
  expect(view().state).toBe('idle')
  expect(view().focus).toBeUndefined()
  expect(logs()[0].report?.fallback).toBe(true)
})
it('检查点：只投递最新 15 条、不追旧信，断链仅重放未确认消息', async () => {
  await start()
  send('第一批')
  await enter()
  expect(counts().messages).toBe(1)
  await tool('get_status')
  expect(counts().messages).toBe(0)
  save.world.send(peer, 'private', '秘密', other)
  for (let i = 0; i < 18; i++) {
    save.world.send(HOST, 'private', '对白' + i, id)
    save.world.execute(HOST, { type: 'weather', weather: i % 2 ? 'sunny' : 'rainy' })
  }
  save.persist()
  const first = await tool('focus_wait')
  expect(JSON.stringify(first)).not.toContain('秘密')
  expect(first).toMatchObject({
    status: 'event',
    messages: Array.from({ length: 15 }, (_, i) => ({ content: '对白' + (i + 3) })),
  })
  expect(first).not.toHaveProperty('events')
  expect(counts()).toEqual({ mailbox: 18, messages: 18 })
  const pending = tool('focus_wait')
  advance(5000)
  expect(view().focus?.waiting).toBe(true)
  expect(counts()).toEqual({ mailbox: 18, messages: 0 })
  send('最后一条')
  expect(await pending).toMatchObject({ messages: [{ content: '最后一条' }] })
  requests[0].fail()
  await flush()
  expect(logs()[0].state).toBe('failed')
  expect(counts()).toEqual({ mailbox: 18, messages: 1 })
  await rt.control({ op: 'online', id })
  await enter()
  expect(turns[1].prompt).toContain('最后一条')
  expect(turns[1].prompt).not.toContain('对白17')
  const quiet = tool('focus_wait', { timeout_seconds: 5 })
  advance(5000)
  expect(await quiet).toMatchObject({ status: 'heartbeat' })
})
it.each(['exitFocus', 'timeout', 'thinking'])('软退出 %s 留在本轮等待主动挂机', async (op) => {
  await start()
  await enter()
  const pending = op === 'thinking' ? undefined : tool('focus_wait')
  if (op === 'timeout') advance(900000)
  else await rt.control({ op: 'exitFocus', id })
  expect(await (pending ?? tool('focus_wait'))).toMatchObject({
    status: 'focus_exited',
    exit_reason: op === 'timeout' ? 'focus_timeout' : 'user_exit',
  })
  expect(turns[0].signal.aborted).toBe(false)
  expect(view().state).not.toBe('idle')
  await idle()
  await finish()
  expect(view().state).toBe('idle')
})
it('收尾 90 秒超时硬停止', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await start()
    await enter()
    await rt.control({ op: 'exitFocus', id })
    vi.advanceTimersByTime(89999)
    expect(turns[0].signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(turns[0].signal.aborted).toBe(true)
    expect(view().state).toBe('idle')
  } finally {
    vi.useRealTimers()
  }
})
it.each(['stop', 'offline', 'pause', 'rebuild', 'rebind', 'dispose'] as const)(
  '硬急停 %s 立即中断空等，迟到结果无效',
  async (op) => {
    await start()
    await enter()
    const stopped = expect(tool('focus_wait')).rejects.toThrow()
    if (op === 'dispose') rt.dispose()
    else if (op === 'pause') await rt.control({ op: 'pause', value: true })
    else if (op === 'rebind') await rt.control({ op: 'rebind', id, templateId: peer })
    else await rt.control({ op, id })
    await stopped
    expect(turns[0].signal.aborted).toBe(true)
    await finish('迟到')
    expect(view().focus).toBeUndefined()
    expect(turns).toHaveLength(1)
  },
)
it('Provider 版本和正文分别触发，紧急沿中断一次，shouldExit 软退出', async () => {
  await start()
  let version = 1,
    body = '状态甲',
    urgent = false,
    done = false
  rt.focus.registerContextProvider({
    id: 'demo',
    buildFrameContext: () => ({
      sectionTitle: '扩展',
      body,
      version,
      urgent,
      shouldExit: done ? { reason: 'end', summary: '结束' } : undefined,
    }),
  })
  await enter()
  expect(turns[0].prompt).toContain(body)
  const first = tool('focus_wait')
  advance(5000)
  expect(view().focus?.waiting).toBe(true)
  version++
  advance(5000)
  expect(await first).toMatchObject({ status: 'diff', providers_diff: [{ version: 2 }] })
  body = '状态乙'
  expect(await tool('focus_wait')).toMatchObject({ providers_diff: [{ body }] })
  const wait = tool('focus_wait')
  urgent = true
  advance(50)
  expect(await wait).toMatchObject({ status: 'event', providers_diff: [{ id: 'demo' }] })
  const stop = tool('focus_wait')
  advance(50)
  expect(view().focus?.waiting).toBe(true)
  done = true
  advance(50)
  expect(await stop).toMatchObject({ status: 'focus_exited', exit_reason: 'end' })
  const planned = tool('submit_plan', {
    goal: '跳跃',
    steps: [{ tool: 'world_perform_action', args: { action: 'jump' } }],
  })
  expect(view().state).toBe('executing_plan')
  advance(50)
  expect(await planned).toMatchObject({ status: 'completed' })
  expect(view().state).toBe('thinking')
  await idle()
  await finish()
  expect(view().state).toBe('idle')
})
it('普通回合运行中点击进入会提示，不中断原任务', async () => {
  await start()
  await rt.control({ op: 'wake', id })
  await expect(enter()).rejects.toThrow('正在处理')
  expect(turns[0].signal.aborted).toBe(false)
  await finish('继续')
})

it('天气不直断等待，定时返回差量，角色进出与物品状态只回传改动', async () => {
  await start()
  const actor = save.world.actor(id)
  actor.mapId = 'living_room'
  await enter()
  const event = tool('focus_wait')
  save.world.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  advance(4999)
  expect(view().focus?.waiting).toBe(true)
  advance(1)
  expect(await event).toEqual({ status: 'diff', weather: { from: 'sunny', to: 'rainy' } })
  save.world.actor(other).mapId = 'living_room'
  save.world.actor(peer).mapId = 'study_room'
  const fire = save.world.state.objects.obj_living_fireplace
  fire.on = !fire.on
  const change = await tool('focus_wait')
  expect(change).toMatchObject({
    status: 'diff',
    actors_diff: { entered: [{ id: other }], left: [peer] },
    objects_diff: { changed: [{ id: 'obj_living_fireplace', on: fire.on }] },
  })
  expect(change).not.toHaveProperty('room')
  expect(change).not.toHaveProperty('weather')
})
function settlePeer() {
  const w = save.world
  w.online.add(peer)
  for (let i = 0; i < 720 && !w.actor(peer).seat; i++) {
    w.tick()
    w.idle.tick(peer, 'sit_rest')
  }
  expect(w.actor(peer).seat).toBe('obj_living_sofa')
}
it('托管落座和起身均不单独结束等待，真实消息同时补齐托管期间的座位变化', async () => {
  await start()
  const w = save.world
  Object.assign(w.actor(id), { mapId: 'living_room', x: 3, y: 5 })
  Object.assign(w.actor(peer), { x: 9, y: 7 })
  await enter()
  const quiet = tool('focus_wait', { timeout_seconds: 10 })
  settlePeer()
  advance(5000)
  expect(view().focus?.waiting).toBe(true)
  advance(5000)
  expect(await quiet).toMatchObject({ status: 'heartbeat' })
  const next = tool('focus_wait')
  send('茶泡好了')
  expect(await next).toMatchObject({
    status: 'event',
    messages: [{ content: '茶泡好了' }],
    actors_diff: { changed: [{ id: peer, seat: 'obj_living_sofa' }] },
    objects_diff: { changed: [{ id: 'obj_living_sofa', seats: { [peer]: '9,6' } }] },
  })
  const leaving = tool('focus_wait')
  w.idle.cancel(peer)
  expect(w.actor(peer).seat).toBeUndefined()
  advance(5000)
  expect(view().focus?.waiting).toBe(true)
  w.actor(HOST).x++
  advance(5000)
  expect(await leaving).toMatchObject({
    status: 'diff',
    actors_diff: { changed: expect.arrayContaining([expect.objectContaining({ id: HOST, x: 12 })]) },
    objects_diff: { changed: [{ id: 'obj_living_sofa', seats: {} }] },
  })
  await rt.control({ op: 'exitFocus', id })
  expect(w.idle.onChange).toBeUndefined()
})
it('同一角色在托管开始前尚未投递的真实位移仍触发定时差量', async () => {
  await start()
  const w = save.world
  Object.assign(w.actor(id), { mapId: 'living_room', x: 3, y: 5 })
  Object.assign(w.actor(peer), { x: 8, y: 7 })
  await enter()
  const next = tool('focus_wait')
  w.actor(peer).x++
  settlePeer()
  advance(5000)
  expect(view().focus?.waiting).toBe(false)
  expect(await next).toMatchObject({
    status: 'diff',
    actors_diff: { changed: [{ id: peer, x: 9, seat: 'obj_living_sofa' }] },
  })
})
it('专注调用护栏独立于收尾六次额度，超过上限拦截', async () => {
  await start()
  await enter()
  for (let i = 0; i < 199; i++) await tool('perform_action', { action: 'face', direction: 'up' })
  await tool('exit_focus', { summary: '结束' })
  for (let i = 0; i < 6; i++) await tool('get_status')
  await expect(tool('get_status')).rejects.toThrow('预算')
  await finish('已完成')
  expect(logs()[0].calls).toBe(206)
})
it('全局冷却覆盖角色旧配置，普通消息唤醒沿用全局值', async () => {
  store.change({ type: 'settings', data: { ...store.settings(), cooldown: 24 } })
  await start()
  await rt.control({ op: 'wake', id })
  await finish('休息')
  send('聊聊', peer)
  advance(23999)
  expect(turns).toHaveLength(1)
  advance(1)
  expect(turns).toHaveLength(2)
})

it.each([true, false])('focusContacts=%s：旁观不打断，被拍按开关决定', async (enabled) => {
  store.change({ type: 'settings', data: { ...store.settings(), focusContacts: enabled } })
  await start()
  Object.assign(save.world.actor(id), { mapId: 'living_room', x: 11, y: 9 })
  Object.assign(save.world.actor(peer), { x: 10, y: 10 })
  await enter()
  const pending = tool('focus_wait', { timeout_seconds: 5 })
  save.world.execute(HOST, { type: 'interact', target: peer, action: 'poke' })
  save.persist()
  await flush()
  expect(view().focus?.waiting).toBe(true)
  save.world.execute(HOST, { type: 'interact', target: id, action: 'poke' })
  save.persist()
  await flush()
  expect(view().focus?.waiting).toBe(!enabled)
  if (!enabled) advance(5000)
  expect(await pending).toMatchObject(
    enabled
      ? { status: 'event', events: [{ type: 'poke', category: 'person', interaction_role: 'passive' }] }
      : { status: 'heartbeat' },
  )
})
it('Provider.interruptsWait 可选中天气即时投递，注销后恢复定时比对', async () => {
  await start()
  const off = rt.focus.registerContextProvider({
    id: 'scene',
    buildFrameContext: () => null,
    interruptsWait: (owner, e, category) => owner === id && category === 'weather' && e.type === 'weather',
  })
  await enter()
  const pending = tool('focus_wait')
  save.world.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  expect(await pending).toMatchObject({ status: 'event', events: [{ type: 'weather' }] })
  off()
  const next = tool('focus_wait')
  save.world.execute(HOST, { type: 'weather', weather: 'sunny' })
  save.persist()
  await flush()
  expect(view().focus?.waiting).toBe(true)
  advance(5000)
  expect(await next).toMatchObject({ status: 'diff' })
})

it('专注中自动走近与开灯不会自我回声，路上旁人的变化仍正常投递', async () => {
  await start()
  const w = save.world
  Object.assign(w.actor(peer), { mapId: 'study_room', x: 14, y: 9 })
  await enter()
  const pending = tool('interact', { target_entity_id: 'obj_study_lamp', action: 'toggle' })
  w.actor(peer).x++
  for (let i = 0; i < 100; i++) w.tick()
  await pending
  expect(await tool('focus_wait')).toEqual({
    status: 'diff',
    actors_diff: { changed: [{ id: peer, name: '星辉', x: 15 }] },
  })
  await tool('exit_focus', { summary: '结束' })
  await idle()
  await finish()
})

it('对话打断计划：计划状态和唤醒原因都不复制完整发言', async () => {
  await start()
  await rt.control({ op: 'wake', id })
  const planned = tool('submit_plan', {
    goal: '到门边散步',
    steps: [{ tool: 'world_move_to', args: { map_id: 'courtyard', x: 10, y: 5 } }],
  })
  expect(view().state).toBe('executing_plan')
  send('可以了，自己随便转转吧')
  const receipt = await planned
  expect(receipt).toMatchObject({
    status: 'interrupted',
    interrupted_by: '收到私聊',
    interrupt_messages: [{ content: '可以了，自己随便转转吧' }],
  })
  expect(JSON.stringify(receipt).split('可以了，自己随便转转吧')).toHaveLength(2)
  expect(counts().messages).toBe(1)
  await idle()
  await finish()
  advance(50000)
  expect(counts().messages).toBe(0)
  expect(turns).toHaveLength(1)
  expect(JSON.stringify(logs())).not.toContain('可以了，自己随便转转吧')
})
it('专注中拿空库存、摆满桌面没有自我回声；他人取空返回明确的字段清除增量', async () => {
  await start()
  const w = save.world
  Object.assign(w.actor(id), { x: 5, y: 2 })
  Object.assign(w.actor(HOST), { mapId: 'study_room', x: 4, y: 2 })
  const source = 'obj_study_bookshelf',
    desk = 'obj_study_desk'
  await enter()
  await tool('interact', { target_entity_id: source, action: 'take_item' })
  w.inventory.add(id, 'item_cookie')
  const first = tool('interact', { target_entity_id: desk, item_id: 'item_bookmark', action: 'place_item' })
  for (let i = 0; i < 180; i++) w.tick()
  await first
  await tool('interact', { target_entity_id: desk, item_id: 'item_cookie', action: 'place_item' })
  const own = tool('focus_wait', { timeout_seconds: 5 })
  await flush()
  expect(view().focus?.waiting).toBe(true)
  advance(5000)
  expect(await own).toMatchObject({ status: 'heartbeat' })
  const waiting = tool('focus_wait')
  Object.assign(w.actor(HOST), { x: 9, y: 5 })
  w.execute(HOST, { type: 'interact', action: 'take_item', target: desk })
  w.execute(HOST, { type: 'interact', action: 'take_item', target: desk })
  save.persist()
  await flush()
  expect(view().focus?.waiting).toBe(true)
  advance(5000)
  const diff = await waiting
  expect(diff).toMatchObject({
    status: 'diff',
    objects_diff: { changed: [{ id: desk, available_items: null, surface_free: 2 }] },
  })
  expect(diff).not.toHaveProperty('_perception')
})
it('冰箱共享增量：自己存入不唤回；他人取空后清除 storage_items 并恢复 16 个空格', async () => {
  await start()
  const w = save.world,
    target = 'obj_kitchen_fridge'
  Object.assign(w.actor(id), { mapId: 'kitchen_dining', x: 14, y: 2 })
  Object.assign(w.actor(HOST), { mapId: 'kitchen_dining', x: 15, y: 2 })
  w.inventory.add(id, 'item_cookie')
  await enter()
  await tool('interact', { action: 'place_item', target_entity_id: target, item_id: 'item_cookie' })
  const own = tool('focus_wait', { timeout_seconds: 5 })
  await flush()
  advance(5000)
  expect(await own).toMatchObject({ status: 'heartbeat' })
  const waiting = tool('focus_wait')
  w.execute(HOST, { type: 'interact', action: 'take_item', target })
  save.persist()
  await flush()
  advance(5000)
  expect(await waiting).toMatchObject({
    status: 'diff',
    objects_diff: { changed: [{ id: target, storage_items: null, storage_free: 16 }] },
  })
})

it.each([true, false])('赠礼遵守 focusContacts=%s，接收方才是被动互动', async (enabled) => {
  store.change({ type: 'settings', data: { ...store.settings(), focusContacts: enabled } })
  await start()
  const w = save.world
  Object.assign(w.actor(id), { mapId: 'living_room', x: 11, y: 9 })
  w.inventory.add(HOST, 'item_hydrangea')
  await enter()
  const pending = tool('focus_wait', { timeout_seconds: 5 })
  w.execute(HOST, { type: 'interact', action: 'give_item', target: id, item_id: 'item_hydrangea' })
  save.persist()
  await flush()
  expect(view().focus?.waiting).toBe(!enabled)
  if (!enabled) advance(5000)
  const result = await pending
  expect(result).toMatchObject(
    enabled
      ? { status: 'event', events: [{ type: 'give_item', category: 'person', interaction_role: 'passive' }] }
      : { status: 'heartbeat' },
  )
  if (enabled) expect(result).not.toHaveProperty('_perception')
})

it('禁互聊时伙伴礼物照常入包并留记录，不打断收礼方的专注等待', async () => {
  store.change({ type: 'settings', data: { ...store.settings(), focusContacts: true } })
  await start()
  const w = save.world
  Object.assign(w.actor(id), { mapId: 'living_room', x: 11, y: 9 })
  Object.assign(w.actor(peer), { x: 10, y: 10 })
  w.inventory.add(peer, 'item_bookmark')
  await enter()
  await rt.control({ op: 'playerOnly', value: true })
  const pending = tool('focus_wait', { timeout_seconds: 5 })
  w.execute(peer, { type: 'interact', target: id, action: 'give_item', item_id: 'item_bookmark' })
  save.persist()
  await flush()
  expect(view().focus?.waiting).toBe(true)
  advance(5000)
  expect(await pending).toMatchObject({ status: 'heartbeat' })
  expect(w.inventory.count(id, 'item_bookmark')).toBe(1)
  expect(save.memory.inspect(id).mailbox[0].type).toBe('give_item')
})

const play = (text: string, target_entity_id = 'obj_game_console') =>
  tool('interact', { action: 'minigame', target_entity_id, text })
async function enroll(focused = false) {
  await start()
  for (const a of save.world.state.actors) Object.assign(a, { mapId: 'bedroom', x: 8, y: 3 })
  if (focused) await enter()
  else await rt.control({ op: 'wake', id })
  return play('archer', 'obj_bed_console')
}

it.each([false, true])(
  '从卧室游戏机在同轮自动切入事件驱动战术专注（已专注 %s），差量只发战况，主世界游标不动',
  async (focused) => {
    const baseline = await enroll(focused)
    expect(baseline).toMatchObject({
      role: 'archer',
      map_id: 'inst_star_defense',
      accepted: true,
      focus: { interval_seconds: 3 },
      baseline: {
        room: { map_id: 'inst_star_defense', exits: [] },
        providers: [
          {
            id: 'star_defense',
            skill: expect.stringContaining('attack'),
            body: expect.stringContaining('"archer"'),
          },
        ],
      },
    })
    expect(turns).toHaveLength(1)
    expect(view().focus?.interval_seconds).toBe(3)
    expect(rt.scheduler.slot(id).alarm).toBeUndefined()
    expect(save.world.motion.of(save.world.actor(id)).path).toHaveLength(0)
    const old = save.memory.session(id).cursor
    await play('start')
    const result = await tool('focus_wait')
    expect(result).toMatchObject({
      status: 'event',
      events: [{ kind: 'wave' }, { kind: 'turn' }],
      providers_diff: [{ id: 'star_defense', body: expect.stringContaining('"turn":1') }],
    })
    expect(result).not.toHaveProperty('actors_diff')
    expect(JSON.stringify(result)).not.toContain('attack 敌人')
    save.world.execute(HOST, {
      type: 'interact',
      action: 'minigame',
      target: 'obj_bed_console',
      text: 'producer',
    })
    const incoming = tool('focus_wait')
    save.world.send(HOST, 'area', 'TEAM-LOCAL-ONLY')
    advance(1)
    expect(await incoming).toMatchObject({ status: 'event', messages: [{ content: 'TEAM-LOCAL-ONLY' }] })
    const battle = save.world.defense!
    const urgent = tool('focus_wait')
    save.world.execute(HOST, {
      type: 'interact',
      target: 'obj_game_console',
      action: 'minigame',
      text: 'charge archer',
    })
    advance(1)
    expect(await urgent).toMatchObject({
      status: 'event',
      events: [{ kind: 'charge', target: id }],
      _perception: [expect.stringContaining('充能')],
    })
    expect(await tool('read_messages')).toEqual([])
    const closest = battle.battle.enemies.find((e) => e.x >= 15 && e.y >= 12)!
    expect(await play('ult ' + closest.alias)).toMatchObject({ hits: [{ killed: true }] })
    expect(save.memory.session(id).cursor).toEqual(old)
    expect(await play('exit')).toMatchObject({ map_id: 'bedroom' })
    expect(turns[0].phase?.()).toBe('post_focus_grace')
    expect(view().focus).toBeUndefined()
    expect(battle.timeline.tempPerception.has(id)).toBe(false)
    await tool('enter_idle', { activity: 'stand', summary: 'TEAM-LOCAL-ONLY' })
    await finish('TEAM-LOCAL-ONLY')
    expect(logs()).toEqual([])
    expect(save.logs({ kind: 'messages' })).toEqual([])
    expect(turns).toHaveLength(1)
  },
)

it('必中断清单逐项即时返回；他人回血、充能和普通击杀不打断，不重复投递', async () => {
  await enroll()
  const log = save.world.defense!.timeline
  const first = tool('focus_wait')
  log.log('charge', '给他人充能', peer)
  log.log('heal', '他人恢复', peer)
  log.log('kill', '普通击杀')
  advance(5)
  expect(view().focus?.waiting).toBe(true)
  log.log('heal', '我恢复', id)
  advance(1)
  expect(await first).toMatchObject({ status: 'event', events: [{ kind: 'heal', target: id }] })
  for (const kind of [
    'charge',
    'turn',
    'warning',
    'wave',
    'boss',
    'producer_hit',
    'low_hp',
    'down',
    'victory',
    'defeat',
    'cancel',
    'exit',
  ] as const) {
    const pending = tool('focus_wait')
    expect(view().focus?.waiting).toBe(true)
    log.log(kind, kind, kind === 'charge' ? id : other)
    advance(1)
    expect(await pending).toMatchObject({ status: 'event', events: [{ kind }] })
  }
  const last = tool('focus_wait')
  save.world.leaveDefense(id)
  advance(1)
  expect(await last).toMatchObject({ status: 'focus_exited', exit_reason: 'instance_exit' })
  await idle()
  await finish()
})

it('副本参战中停机或适配器断链，自动释放角色、专注和临时状态，不写战斗摘要', async () => {
  await enroll()
  const pending = tool('focus_wait')
  const rejected = expect(pending).rejects.toThrow()
  await rt.control({ op: 'offline', id })
  await rejected
  await flush()
  expect(save.world.actor(id).mapId).toBe('bedroom')
  expect(save.world.defense).toBeUndefined()
  expect(rt.focus.has(id)).toBe(false)
  expect(logs()).toHaveLength(0)
  await rt.control({ op: 'online', id })
  await rt.control({ op: 'wake', id })
  await play('tank', 'obj_bed_console')
  requests.at(-1)!.fail()
  await flush()
  expect(view().state).toBe('error')
  expect(save.world.actor(id).mapId).toBe('bedroom')
  expect(logs()).toHaveLength(0)
})

it('战棋即时专注：同轮行动与动画不按 3 秒打断，每轮开始无需等待采样且完整投递行动点', async () => {
  await enroll()
  const w = save.world
  await play('start')
  expect(await tool('focus_wait')).toMatchObject({ status: 'event' })
  await play('move 13 8')
  const thinking = tool('focus_wait')
  advance(3500)
  expect(view().focus?.waiting).toBe(true)
  w.defense!.timeline.log('charge', '充能', id)
  advance(1)
  expect(await thinking).toMatchObject({
    status: 'event',
    providers_diff: [{ body: expect.stringContaining('"can_move":false') }],
  })
  await play('pass')
  const tick = () => {
    w.tick()
    advance(50)
  }
  const next = tool('focus_wait')
  for (let i = 0; i < 29; i++) tick()
  expect(view().focus?.waiting).toBe(true)
  tick()
  const reply = (await next) as { providers_diff: { body: string }[] }
  expect(reply).toMatchObject({ status: 'event', events: [{ kind: 'turn' }] })
  expect(JSON.parse(reply.providers_diff[0].body)).toMatchObject({
    phase: 'player_turn',
    turn: 2,
    team: [{ role: 'archer', can_move: true, can_act: true, acted: false, move_range: 4 }],
    enemies: expect.any(Array),
  })
  await play('end')
  for (let i = 0; i < 30; i++) tick()
  await tool('read_mailbox')
  expect(await tool('focus_wait')).toMatchObject({
    providers_diff: [{ body: expect.stringContaining('"turn":3') }],
  })
  await play('exit')
  await idle()
  await finish()
})

it('Boss 预警和新回合合并成一次棋盘交付，等待期间不重复中断，取消立即返回', async () => {
  await enroll()
  await play('start')
  const w = save.world
  await tool('focus_wait')
  const b = w.defense!.battle
  b.enemies.splice(1)
  const a = w.actor(id)
  Object.assign(b.enemies[0], { kind: 'boss', id: 'e_boss', x: a.x + 3, y: a.y, hp: 480 })
  b.turn = 3
  await play('pass')
  const warning = tool('focus_wait')
  for (let i = 0; i < 30; i++) w.tick()
  advance(1)
  expect(await warning).toMatchObject({
    status: 'event',
    events: [{ kind: 'warning' }, { kind: 'turn' }],
    providers_diff: [{ body: expect.stringContaining('"shock_turn":4') }],
    _perception: expect.arrayContaining([expect.stringContaining('Boss 预警')]),
  })
  const waiting = tool('focus_wait')
  for (let i = 0; i < 80; i++) w.tick()
  advance(4000)
  expect(view().focus?.waiting).toBe(true)
  b.cancel()
  advance(1)
  expect(await waiting).toMatchObject({ events: [{ kind: 'cancel' }] })
  await play('exit')
  await idle()
  await finish()
})

it('队内发言只投递最新 15 条，合并后不重复中断；关掉互聊保留玩家入口', async () => {
  await enroll()
  const w = save.world
  for (const who of [HOST, peer])
    w.execute(who, { type: 'interact', target: 'obj_bed_console', action: 'minigame', text: 'spectator' })
  for (let n = 1; n <= 20; n++) w.send(peer, 'area', '配合 ' + n)
  const frame = (await tool('focus_wait')) as { messages: { content: string }[] }
  expect(frame.messages.map((m) => m.content)).toEqual(
    Array.from({ length: 15 }, (_, i) => '配合 ' + (i + 6)),
  )
  await rt.control({ op: 'playerOnly', value: true })
  await expect(tool('send_message', { content: '给全队' })).rejects.toThrow('禁互聊')
  await tool('send_message', { scope: 'private', target_id: HOST, content: '收到' })
  const pending = tool('focus_wait')
  advance(50)
  expect(view().focus?.waiting).toBe(true)
  w.send(HOST, 'private', '撤回卧室', id)
  advance(50)
  expect(await pending).toMatchObject({ messages: [{ content: '撤回卧室' }] })
  await play('exit')
  await idle()
  await finish()
})

it('多位观战者可静默留场，不跑巡检或托管；可手动唤醒退出或由观测器单独退场', async () => {
  await start()
  const w = save.world
  for (const a of w.state.actors) Object.assign(a, { mapId: 'bedroom', x: 8, y: 3 })
  const watch = async () => {
    await rt.control({ op: 'wake', id })
    await play('spectator', 'obj_bed_console')
    expect(
      await tool('enter_idle', { activity: 'sleep', summary: 'TEMP-观战', wake_after_seconds: 30 }),
    ).toMatchObject({ watching: true })
    await finish()
  }
  await watch()
  w.execute(HOST, { type: 'interact', target: 'obj_bed_console', action: 'minigame', text: 'spectator' })
  expect(w.defense?.ids).toEqual([id, HOST])
  expect(view()).toMatchObject({ state: 'idle', activity: '正在观战' })
  expect(view().focus).toBeUndefined()
  expect(rt.scheduler.slot(id).alarm).toBeUndefined()
  await expect(enter()).rejects.toThrow('观战')
  w.send(HOST, 'area', '留在观众席')
  advance(60000)
  expect(turns).toHaveLength(1)
  expect(w.idle.effect(id)).toBeUndefined()
  await rt.control({ op: 'wake', id })
  expect(await play('exit')).toMatchObject({ map_id: 'bedroom' })
  await idle()
  await finish()
  expect(w.defense?.ids).toEqual([HOST])
  await watch()
  await rt.control({ op: 'stop', id })
  expect(w.actor(id).mapId).toBe('bedroom')
  expect(logs()).toHaveLength(0)
  w.leaveDefense(HOST)
  expect(w.defense).toBeUndefined()
  expect(save.logs({ kind: 'messages' })).toHaveLength(0)
})
