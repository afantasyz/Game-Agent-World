import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { Store, type Save } from '../src/storage'
import { HOST, type Settings } from '../src/shared/model'
import { presets } from '../src/assets/home'
import { tools, toolSpecsFor, toolSpecs } from '../src/core/tools/schema'
import { AgentRuntime } from '../src/gateway/runtime'
import type { Turn } from '../src/gateway'
import type { InvokeMeta } from '../src/gateway/adapters/bridge'
const sql = initSQL()
const [id, peer, other] = presets.map((t) => t.id)
let root: string, store: Store, save: Save, rt: AgentRuntime, now: number
let turns: Turn[], complete: (v: { text: string }) => void, lease: number
const view = () => rt.snapshot().agents.find((a) => a.id === id)!
const slot = () => rt.scheduler.slot(id)
const call = (tool: string, args: unknown = {}, meta?: InvokeMeta) =>
  turns.at(-1)!.invoke('world_' + tool, args, meta)
const say = (content: string, after?: 'continue' | 'wait' | 'auto', meta?: InvokeMeta) =>
  call('send_message', { scope: 'private', target_id: HOST, content, after }, meta)
const send = (text: string, from = HOST) => {
  save.world.send(from, 'private', text, id)
  save.persist()
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const tick = (ms: number) => {
  now += ms
  rt.tick()
}
const wake = () => rt.control({ op: 'wake', id })
const finish = async (text = '完成') => {
  complete({ text })
  await flush()
}
const set = (changes: Partial<Settings>) =>
  store.change({ type: 'settings', data: { ...store.settings(), ...changes } })
const idle = { activity: 'stand', summary: '回家休息' }
const rain = { type: 'weather_changed', target_weather: 'rainy' }
const coffee = { type: 'item_restocked', prop_id: 'obj_kitchen_coffee', item_id: 'item_latte' }
beforeEach(async () => {
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  root = mkdtempSync(join(tmpdir(), 'await-home-'))
  store = new Store(await sql, root, () => new Uint8Array())
  save = store.open({ name: '续等', members: [id, peer, other] })
  turns = []
  lease = 310000
  rt = new AgentRuntime(save, store, root, {
    bind: async () => {},
    autoWaitMs: () => lease,
    run: (t) =>
      new Promise((resolve, reject) => {
        turns.push(t)
        complete = resolve
        t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true })
      }),
  })
  await rt.control({ op: 'online', id })
})
afterEach(() => {
  rt.dispose()
  save.close()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('A01/02：仅上线不请求；人工、消息、订阅和到期唤醒读取本轮开关，不改旧订阅期限', async () => {
  expect(turns).toHaveLength(0)
  await wake()
  expect(turns[0].autoWait).toBe(true)
  expect(turns[0].rules).toContain('自动等待已启用')
  await call('enter_idle', { ...idle, wake_when: [rain], wake_after_seconds: 60 })
  await finish('')
  const deadline = slot().subscription?.deadline
  set({ autoWait: false })
  send('来了')
  tick(1)
  expect(turns[1].autoWait).toBe(false)
  expect(turns[1].rules).toContain('持续对话发言后')
  await call('read_messages')
  set({ autoWait: true })
  expect(await say('本轮仍不等', 'wait')).not.toHaveProperty('_wait')
  await call('enter_idle', idle)
  await finish('')
  expect(slot().subscription?.deadline).toBe(deadline)
  tick(60000)
  expect(turns[2].autoWait).toBe(true)
  expect(turns[2].prompt).toContain('deadline')
  await call('enter_idle', { ...idle, wake_when: [rain] })
  await finish('')
  save.world.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  tick(9000)
  expect(turns[3].autoWait).toBe(true)
  expect(turns[3].prompt).toContain('weather_changed')
})

it('A03/09：发言事实先提交，连续两次回复无需显式等，超时交回决策，次数耗尽仍可行动', async () => {
  await wake()
  const q = say('出发吗？')
  await flush()
  expect(view().autoWait).toMatchObject({ count: 1, battle: false, remaining_seconds: 20 })
  expect(save.logs({ kind: 'messages' })).toMatchObject([{ content: '出发吗？' }])
  send('好呀')
  const first = await q
  expect(first).toMatchObject({
    msg_seq: 1,
    resolved_scope: 'private',
    recipients: [HOST],
    _wait: { status: 'event', causes: ['message'], messages: [{ msg_seq: 2, content: '好呀' }] },
  })
  expect(first).not.toHaveProperty('_perception')
  expect(save.memory.session(id).cursor.messages).toBe(0)
  const again = say('一起走', 'auto')
  await flush()
  expect(save.memory.session(id).cursor.messages).toBe(2)
  expect(view().autoWait?.count).toBe(2)
  send('稍等')
  expect(await again).toMatchObject({ _wait: { messages: [{ msg_seq: 4 }] } })
  const last = say('好')
  await flush()
  tick(19999)
  expect(view().autoWait?.remaining_seconds).toBe(1)
  tick(1)
  expect(await last).toMatchObject({ _wait: { status: 'timeout', remaining_waits: 0 } })
  expect(view().autoWait).toBeUndefined()
  expect(await say('临时决定留在这里', 'wait')).toMatchObject({ _wait: { status: 'limit' } })
  await finish('临时决定留在这里')
  expect(turns).toHaveLength(1)
  expect(save.memory.session(id).remind).toBe(false)
  expect(slot().pending).toBeUndefined()
  expect(view().state).toBe('idle')
})

it('A04：只有五项顶层支持三态，计划内部严格拒绝，回忆原有数字 after 不受影响', () => {
  const names = [
    'world_move_to',
    'world_perform_action',
    'world_interact',
    'world_send_message',
    'world_submit_plan',
  ]
  const affected = toolSpecs
    .filter((s) => {
      const a = s.inputSchema.properties?.after
      return typeof a === 'object' && a.enum
    })
    .map((s) => s.name)
  expect(affected).toEqual(names)
  expect(toolSpecsFor(false).map((s) => s.name)).toEqual(toolSpecs.map((s) => s.name))
  expect(toolSpecsFor(false).find((s) => s.name === 'world_recall')!.inputSchema.properties).toHaveProperty(
    'after',
  )
  for (const kind of ['auto', 'continue', 'wait']) {
    const step = { tool: 'world_send_message', args: { content: '一' } }
    expect(tools.world_submit_plan.safeParse({ goal: '走', after: kind, steps: [step] }).success).toBe(true)
    for (const [tool, args] of [
      ['world_move_to', { map_id: 'living_room', x: 5, y: 5 }],
      ['world_perform_action', { action: 'jump' }],
      ['world_interact', { target_entity_id: HOST, action: 'poke' }],
      ['world_send_message', step.args],
    ] as const)
      expect(
        tools.world_submit_plan.safeParse({ goal: '走', steps: [{ tool, args: { ...args, after: kind } }] })
          .success,
      ).toBe(false)
  }
  expect(tools.world_send_message.safeParse({ content: 'x', after: true }).success).toBe(false)
})

it('A04/05：查询和继续立即返回；强制等可覆盖准备动作，仍服从 wait:false、失败与批次门禁', async () => {
  await wake()
  expect(await say('我去看看', 'continue')).not.toHaveProperty('_wait')
  expect(await call('get_status')).not.toHaveProperty('_wait')
  expect(await call('read_mailbox', { mode: 'tasks' })).not.toHaveProperty('_wait')
  const face = { action: 'face', direction: 'down' }
  expect(await call('perform_action', face)).not.toHaveProperty('_wait')
  const a = save.world.actor(id)
  expect(
    await call('move_to', { map_id: a.mapId, x: a.x, y: a.y, wait: false, after: 'wait' }),
  ).not.toHaveProperty('_wait')
  await expect(
    call('interact', { target_entity_id: 'obj_missing', action: 'read', after: 'wait' }),
  ).rejects.toThrow()
  expect(await say('批次中间', 'wait', { batchTail: false })).not.toHaveProperty('_wait')
  expect(await say('批次出错', 'wait', { batchSucceeded: false })).not.toHaveProperty('_wait')
  const pending = call('perform_action', { ...face, after: 'wait' })
  await flush()
  expect(view().autoWait?.count).toBe(1)
  await wake()
  expect(await pending).toMatchObject({ _wait: { status: 'event', causes: ['manual'] } })
})

it('A06/07：思考期和提交瞬间来信、手动或条件与拍拍同批只交付一次', async () => {
  await wake()
  await call('enter_idle', {
    ...idle,
    wake_when: [{ type: 'message_match', sender_id: HOST, keywords: ['咖啡'] }],
  })
  await finish('')
  await wake()
  send('来杯咖啡吧')
  const q = say('收到')
  send('不加糖')
  const a = save.world.actor(id)
  Object.assign(save.world.actor(HOST), { x: a.x + 1, y: a.y, mapId: a.mapId })
  save.world.execute(HOST, { type: 'interact', action: 'poke', target: id })
  save.persist()
  const value = await q
  expect(value).toMatchObject({
    _wait: {
      status: 'event',
      causes: expect.arrayContaining(['contact', 'message', 'condition']),
      messages: [{ content: '来杯咖啡吧' }, { content: '不加糖' }],
      events: [{ type: 'poke' }],
      trigger: { condition: { type: 'message_match' } },
    },
  })
  expect(value).not.toHaveProperty('_perception')
  expect(slot().subscription).toBeUndefined()
  expect(await call('read_messages')).toEqual([])
  await finish()
  expect(slot().pending).toBeUndefined()
  tick(30000)
  expect(turns).toHaveLength(2)
})

it('A08：未读空档只投引用；他人私聊不触发，本人多人私聊只投递一条，回忆与任务不确认', async () => {
  send('早先未读')
  tick(1)
  const q = say('出门')
  await flush()
  save.world.send(HOST, 'private', '不含自己', [peer, other])
  save.persist()
  await flush()
  expect(view().autoWait).toBeDefined()
  send('新消息')
  const data = await q
  expect(data).toMatchObject({
    _wait: { messages: [], message_refs: [{ msg_seq: 4, record_id: 'msg:4' }], more_unread: true },
  })
  expect(JSON.stringify(data)).not.toContain('不含自己')
  expect(await call('read_messages')).toMatchObject([{ content: '早先未读' }, { content: '新消息' }])
  const pending = say('多人')
  await flush()
  save.world.send(HOST, 'private', '三人会话', [peer, id])
  save.persist()
  expect(await pending).toMatchObject({
    _wait: { messages: [{ content: '三人会话', recipients: expect.arrayContaining([peer, id]) }] },
  })
  const mark = () => save.memory.session(id).cursor.messages
  const old = mark()
  await call('read_mailbox', { mode: 'tasks' })
  await call('recall', { op: 'search', query: '会话' })
  await expect(call('get_status', { unknown: true })).rejects.toThrow()
  expect(mark()).toBe(old)
  await call('get_status')
  expect(mark()).toBe(6)
})

it('A09：按工具时限扣余量，普通短等与 #8 共用次数，预算不足不挂起', async () => {
  set({ listenLimit: 2 })
  await wake()
  expect(await say('桥不足一秒', 'wait', { timeoutMs: 5999 })).not.toHaveProperty('_wait')
  expect(await say('批次不足', 'wait', { remainingBatches: 2 })).toMatchObject({ _wait: { status: 'limit' } })
  const explicit = call('listen_messages', { timeout_seconds: 1 })
  await wake()
  expect(await explicit).toMatchObject({ status: 'interrupted', reason: 'manual' })
  const action = say('原地等', 'wait', { timeoutMs: 7100 })
  await flush()
  expect(view().autoWait?.remaining_seconds).toBe(3)
  send('打断')
  await action
  expect(await say('次数耗尽', 'wait')).toMatchObject({ _wait: { status: 'limit' } })
  await expect(call('listen_messages')).rejects.toThrow('上限')
})
it('A09：剩余工具不足或离阶段截止只差30秒，成功动作不变成失败', async () => {
  await wake()
  for (let i = 0; i < 10; i++) await call('get_status')
  expect(await say('余量不足', 'wait')).toMatchObject({ msg_seq: 1, _wait: { status: 'limit' } })
  await finish()
  await wake()
  tick(570001)
  expect(await say('还有30秒', 'wait')).not.toHaveProperty('_wait')
})

it('A10：同轮伙伴触发受冷却和熔断，禁互聊及时撤下，玩家仍能打断', async () => {
  await wake()
  const a = say('有人吗')
  await flush()
  send('一', peer)
  await a
  expect(slot().streak).toBe(1)
  const b = say('还有吗')
  await flush()
  send('二', peer)
  tick(7999)
  expect(view().autoWait).toBeDefined()
  tick(1)
  expect(await b).toMatchObject({ _wait: { messages: [{ content: '二' }] } })
  expect(slot().streak).toBe(2)
  slot().streak = store.settings().limit
  const c = say('第三次')
  await flush()
  send('三', peer)
  await flush()
  expect(slot().fused).toBe(true)
  expect(view().autoWait).toBeDefined()
  await rt.control({ op: 'playerOnly', value: true })
  send('四', peer)
  await flush()
  expect(view().autoWait).toBeDefined()
  send('用户优先')
  expect(await c).toMatchObject({ _wait: { status: 'event', message_refs: expect.any(Array) } })
  expect(slot().fused).toBe(false)
  expect(slot().streak).toBe(0)
})

it('A10：同批用户解熔不重放被拦的伙伴来信，消息仍可按未读顺序读取', async () => {
  await wake()
  slot().streak = store.settings().limit
  const q = say('等你')
  await flush()
  save.world.send(peer, 'private', '熔断中', id)
  save.world.send(HOST, 'private', '我来了', id)
  save.persist()
  expect(await q).toMatchObject({ _wait: { messages: [], message_refs: [{ msg_seq: 3 }] } })
  expect(slot().fused).toBe(false)
  expect(await call('read_messages')).toMatchObject([{ content: '熔断中' }, { content: '我来了' }])
  await finish()
  expect(slot().pending).toBeUndefined()
})

it('A11：计划按真结果交棒，截断未执行步骤；送礼后打断不重复赠送', async () => {
  await wake()
  const w = save.world,
    a = w.actor(id)
  Object.assign(w.actor(HOST), { x: a.x + 1, y: a.y, mapId: a.mapId })
  w.inventory.add(id, 'item_latte')
  const gift = {
    tool: 'world_interact',
    args: { action: 'give_item', target_entity_id: HOST, item_id: 'item_latte' },
  }
  const plan = { goal: '送咖啡', steps: [gift], after: 'wait' }
  const interrupted = call('submit_plan', plan)
  send('先等等')
  expect(await interrupted).toMatchObject({ status: 'interrupted', remaining_steps: 1 })
  expect(w.inventory.count(id, 'item_latte')).toBe(1)
  const ok = call('submit_plan', plan)
  tick(50)
  await flush()
  expect(view().autoWait?.source).toBe('计划')
  expect(w.inventory.count(HOST, 'item_latte')).toBe(1)
  send('谢谢')
  expect(await ok).toMatchObject({
    status: 'completed',
    completed_steps: 1,
    remaining_steps: 0,
    _wait: { messages: [{ content: '谢谢' }] },
  })
  expect(w.inventory.count(HOST, 'item_latte')).toBe(1)
  const failed = call('submit_plan', plan)
  tick(50)
  const receipt = await failed
  expect(receipt).toMatchObject({ status: 'interrupted' })
  expect(receipt).not.toHaveProperty('_wait')
})

it('A14：已提交等待支持并列 yield，停止回合立即取消挂起，收到但未确认的消息不丢', async () => {
  await wake()
  const q = say('第一条')
  await flush()
  const next = call('get_status')
  expect(await q).toMatchObject({ _wait: { status: 'yield' } })
  await next
  const second = say('第二条')
  const stopped = expect(second).rejects.toThrow()
  await flush()
  await rt.control({ op: 'stop', id })
  await stopped
  expect(view().autoWait).toBeUndefined()
  expect(save.logs({ kind: 'messages' })).toHaveLength(2)
  await wake()
  const last = say('第三条')
  await flush()
  send('未确认')
  await last
  await rt.control({ op: 'stop', id })
  expect(save.memory.inspect(id).counts.messages).toBe(1)
})

it('A15：未提供能力与短租约降级，旧提示和旧收尾不变', async () => {
  lease = 0
  await wake()
  expect(turns[0].autoWait).toBe(false)
  expect(turns[0].rules).not.toContain('自动等待已启用')
  expect(await say('旧宿主', 'wait')).not.toHaveProperty('_wait')
  await finish()
  expect(save.memory.session(id).remind).toBe(true)
})

it('#8：监听关键事件但不推地图；指定类别只看新投递并保留之前未读', async () => {
  await wake()
  send('已有的未读')
  const task = call('listen_messages', { events: ['weather', 'give_item'] })
  save.world.send(HOST, 'private', '不是条件', id)
  save.persist()
  await flush()
  expect(view().state).toBe('listening')
  save.world.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  const reply = await task
  expect(reply).toMatchObject({ status: 'interrupted', events: [{ type: 'weather' }], messages: [] })
  expect(JSON.stringify(reply)).not.toMatch(
    /actors_diff|objects_diff|providers_diff|map_changed|room|不是条件/,
  )
  expect(await call('read_messages')).toMatchObject([{ content: '已有的未读' }, { content: '不是条件' }])
})

it('#8：指定发言人关键词/天气任一命中，不消费无关长期订阅，也不触发后续重复唤醒', async () => {
  await wake()
  await call('enter_idle', { ...idle, wake_when: [coffee] })
  await finish('')
  const before = slot().subscription
  await wake()
  const msg = { type: 'message_match', sender_id: peer, keywords: ['桂花'] }
  const q = call('listen_messages', { wake_when: [msg, rain] })
  save.world.send(other, 'private', '桂花', peer)
  save.persist()
  await flush()
  expect(view().state).toBe('listening')
  tick(8001)
  send('桂花开了', peer)
  expect(await q).toMatchObject({
    status: 'interrupted',
    reason: 'condition',
    trigger: { condition: msg },
    messages: [{ content: '桂花开了' }],
  })
  expect(slot().subscription).toEqual(before)
  await finish()
  expect(slot().pending).toBeUndefined()
  expect(slot().subscription).toEqual(before)
})

it('#8：临时补货条件只监听本人同房 0→正数，空条件、脚本和虚假目标无效', async () => {
  await wake()
  for (const input of [
    { events: [] },
    { wake_when: [] },
    { events: ['eval'] },
    { wake_when: [{ ...rain, script: 'x' }] },
    { wake_when: Array(5).fill(rain) },
  ])
    expect(tools.world_listen_messages.safeParse(input).success).toBe(false)
  await expect(
    call('listen_messages', { wake_when: [{ type: 'actor_enter_area', actor_id: 'ghost' }] }),
  ).rejects.toThrow('住户')
  const w = save.world
  const refill = () => {
    w.state.objects[coffee.prop_id].stock!.item_latte = 0
    w.state.tick += 2400
    w.supplies.refill()
  }
  const q = call('listen_messages', { wake_when: [coffee] })
  refill()
  await flush()
  expect(view().state).toBe('listening')
  w.actor(id).mapId = 'kitchen_dining'
  const seq = w.state.eventSeq
  refill()
  expect(await q).toMatchObject({
    status: 'interrupted',
    trigger: { condition: coffee, prop_id: coffee.prop_id, item_id: coffee.item_id },
  })
  expect(w.state.eventSeq).toBe(seq)
  expect(slot().subscription).toBeUndefined()
})
