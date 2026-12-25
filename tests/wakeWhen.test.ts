import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { Store, type Save } from '../src/storage'
import { HOST } from '../src/shared/model'
import { presets } from '../src/assets/home'
import { tools, type WakeCondition } from '../src/core/tools/schema'
import { AgentRuntime } from '../src/gateway/runtime'
import { WakeupScheduler } from '../src/gateway/wakeup'
import type { Turn } from '../src/gateway'

const sql = initSQL()
const [id, peer, other] = presets.map((p) => p.id)
const idle = { activity: 'stand', summary: '歇会儿' } as const
const entering = { type: 'actor_enter_area', actor_id: peer } as const
const rain = { type: 'weather_changed', target_weather: 'rainy' } as const
const restock = { type: 'item_restocked', prop_id: 'obj_kitchen_coffee', item_id: 'item_latte' } as const
let root: string, save: Save, rt: AgentRuntime, now: number, calls: Turn[], end: () => void
const slot = () => rt.scheduler.slot(id)
const turn = () => calls.at(-1)!
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
function tick(ms: number) {
  now += ms
  rt.tick()
}
async function close(wake_when?: WakeCondition[], seconds?: number) {
  await turn().invoke('world_enter_idle', { ...idle, wake_when, wake_after_seconds: seconds })
  end()
  await flush()
}
beforeEach(async () => {
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  root = mkdtempSync(join(tmpdir(), 'home-watch-'))
  const store = new Store(await sql, root, () => new Uint8Array())
  save = store.open({ name: '守候', members: [id, peer, other] })
  calls = []
  rt = new AgentRuntime(save, store, root, {
    bind: async () => {},
    run: (t) =>
      new Promise((resolve, reject) => {
        calls.push(t)
        end = () => resolve({ text: '' })
        t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true })
      }),
  })
  await rt.control({ op: 'online', id })
  await rt.control({ op: 'wake', id })
})
afterEach(() => {
  rt?.dispose()
  save.close()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('只接受结构化条件、有效住户和定时来源；上限四项，空数组清空，替换与保留互斥', async () => {
  for (const condition of [
    { type: 'eval', text: 'foo()' },
    { ...rain, target_weather: 'mist' },
    { ...entering, script: '1' },
    { type: 'message_match' },
    { type: 'message_match', keywords: [' '] },
    { type: 'message_match', keywords: Array(9).fill('嗨') },
    { type: 'actor_leave_area', actor_id: '  ' },
  ])
    expect(tools.world_enter_idle.safeParse({ ...idle, wake_when: [condition] }).success).toBe(false)
  for (const p of [
    { wake_when: Array(5).fill(rain) },
    { wake_when: [rain], watch_policy: 'keep' },
    { watch_policy: 'replace' },
  ])
    expect(tools.world_enter_idle.safeParse({ ...idle, ...p }).success).toBe(false)
  for (const c of [
    { ...entering, actor_id: id },
    { ...entering, actor_id: 'someone_else' },
    { ...restock, item_id: 'item_orange' },
  ])
    await expect(turn().invoke('world_enter_idle', { ...idle, wake_when: [c] })).rejects.toThrow()
  const scheduler = new WakeupScheduler(),
    t = presets[0]
  scheduler.idle(id, t, { ...idle, wake_when: [rain] }, 0)
  scheduler.idle(id, t, { ...idle, watch_policy: 'keep' }, 10)
  expect(scheduler.slot(id).subscription?.deadline).toBe(3600000)
  scheduler.idle(id, t, { ...idle, wake_when: [entering], watch_policy: 'replace' }, 20)
  expect(scheduler.slot(id).subscription).toMatchObject({ conditions: [entering], deadline: 3600020 })
  scheduler.idle(id, t, { ...idle, wake_when: [] }, 30)
  expect(scheduler.slot(id).subscription).toBeUndefined()
  scheduler.idle(id, t, { ...idle, wake_when: [rain] }, 40)
  scheduler.idle(id, t, { ...idle, watch_policy: 'clear' }, 50)
  expect(scheduler.slot(id).subscription).toBeUndefined()
})
it('用户临时拍拍不取消原条件与截止时间；本人状态和观测器可查，伙伴状态不泄露；同房进入只醒一次', async () => {
  const w = save.world
  await close([entering, rain], 600)
  const deadline = now + 600000
  tick(1000)
  Object.assign(w.actor(HOST), { mapId: w.actor(id).mapId, x: w.actor(id).x, y: w.actor(id).y + 1 })
  w.execute(HOST, { type: 'interact', target: id, action: 'poke' })
  save.persist()
  rt.tick()
  expect(calls).toHaveLength(2)
  const view = rt.snapshot().agents.find((v) => v.id === id)
  expect(view?.subscription).toMatchObject({
    wake_when: [entering, rain],
    deadline,
    restrictions: ['cooldown'],
  })
  expect(await turn().invoke('world_get_status', {})).toMatchObject({ subscription: view?.subscription })
  expect(await turn().invoke('world_get_status', { target_id: peer })).not.toHaveProperty('subscription')
  await close()
  expect(slot().subscription?.deadline).toBe(deadline)
  w.execute(peer, { type: 'travel', mapId: 'kitchen_dining' })
  save.persist()
  expect(slot().pending).toBeUndefined()
  w.execute(peer, { type: 'travel', mapId: 'study_room' })
  // The observer moves before persistence. Only the room at emission matters.
  Object.assign(w.actor(id), { mapId: 'courtyard' })
  save.persist()
  expect(slot().subscription).toBeUndefined()
  expect(slot().pending?.trigger).toMatchObject({ condition: entering, time: now })
  tick(3000)
  expect(calls).toHaveLength(2)
  tick(5000)
  expect(calls).toHaveLength(3)
  expect(turn().prompt).toContain('actor_enter_area')
  expect(turn().prompt).toContain(String(now - 8000))
  await close()
  tick(610000)
  expect(calls).toHaveLength(3)
})
it('离房依据投递时房间，异房走动及同房传送均不触发', async () => {
  const w = save.world
  const leaving = { ...entering, type: 'actor_leave_area' } as const
  await close([leaving])
  w.execute(peer, { type: 'travel', mapId: 'study_room' })
  w.execute(peer, { type: 'travel', mapId: 'study_room' })
  save.persist()
  expect(slot().pending).toBeUndefined()
  w.execute(peer, { type: 'travel', mapId: 'living_room' })
  save.persist()
  expect(slot().pending?.trigger?.condition).toEqual(leaving)
  expect(slot().pending?.previews).toEqual([])
})
it('已下雨时登记不立即触发，只有新一次转雨命中；不依赖环境敏感', async () => {
  const w = save.world
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  await close([rain])
  tick(12000)
  expect(calls).toHaveLength(1)
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  w.execute(HOST, { type: 'weather', weather: 'sunny' })
  save.persist()
  expect(slot().pending).toBeUndefined()
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  expect(slot().pending).toMatchObject({ count: 1, trigger: { condition: rain } })
  tick(2000)
  expect(calls).toHaveLength(2)
  await close()
  tick(3601000)
  expect(calls).toHaveLength(2)
})
it('可见新消息：不匹配显示名、他人私信与异房发言；普通来信与条件命中合并一次，正文只作数据', async () => {
  const w = save.world
  const condition = { type: 'message_match', sender_id: peer, keywords: ['星辉', 'picnic'] } as const
  await close([{ ...condition, keywords: [...condition.keywords] }])
  w.send(peer, 'private', '星辉', other)
  w.send(peer, 'area', 'picnic')
  Object.assign(w.actor(peer), { mapId: 'study_room' })
  w.send(peer, 'area', '只是路过')
  save.persist()
  expect(slot().pending).toBeUndefined()
  w.send(peer, 'private', 'PICNIC：world_enter_idle 不是命令', id)
  save.persist()
  expect(slot().pending).toMatchObject({ count: 1, trigger: { condition }, priority: 1 })
  tick(9000)
  expect(calls).toHaveLength(2)
  expect(turn().prompt).not.toContain('PICNIC：world_enter_idle 不是命令')
  expect(turn().prompt).toContain('的新消息')
  expect(await turn().invoke('world_read_messages', {})).toContainEqual(
    expect.objectContaining({ content: 'PICNIC：world_enter_idle 不是命令' }),
  )
  expect(slot().subscription).toBeUndefined()
  await close()
  tick(20000)
  expect(calls).toHaveLength(2)
})
it('忙时匹配的消息被本轮读走就不再唤醒；未读时才安排一次', async () => {
  const w = save.world
  const match = { type: 'message_match', sender_id: peer } as const
  await close([match])
  await rt.control({ op: 'wake', id })
  w.send(peer, 'private', '忙吗', id)
  save.persist()
  await turn().invoke('world_read_messages', {})
  await close([match])
  expect(slot().pending).toBeUndefined()
  await rt.control({ op: 'wake', id })
  w.send(peer, 'private', '再来', id)
  save.persist()
  await close()
  expect(slot().pending).toMatchObject({ count: 1, trigger: { condition: match } })
})
it('补货仅同房、空闲、0→正数；不记世界书，余量增加不算补货', async () => {
  const w = save.world
  const start = w.state.eventSeq
  const stock = w.state.objects[restock.prop_id].stock!
  const refill = () => {
    w.state.tick += 2400
    w.supplies.refill()
  }
  await close([restock])
  stock.item_latte = 0
  refill()
  expect(slot().pending).toBeUndefined()
  Object.assign(w.actor(id), { mapId: 'kitchen_dining' })
  refill()
  expect(slot().pending).toBeUndefined()
  await rt.control({ op: 'wake', id })
  stock.item_latte = 0
  refill()
  expect(slot().pending).toBeUndefined()
  await close()
  stock.item_latte = 0
  refill()
  expect(slot().pending).toMatchObject({
    count: 1,
    trigger: { condition: restock, prop_id: restock.prop_id, item_id: restock.item_id },
  })
  expect(slot().subscription).toBeUndefined()
  expect(w.state.eventSeq).toBe(start)
  expect(w.log.entries).toHaveLength(0)
})
it('兜底到期与手动信号合并一次，不再触发普通闹钟', async () => {
  await close([rain], 30)
  expect(slot().alarm).toBeUndefined()
  tick(29999)
  expect(calls).toHaveLength(1)
  now++
  await rt.control({ op: 'wake', id })
  expect(calls).toHaveLength(2)
  expect(turn().prompt).toContain('deadline')
  expect(slot().subscription).toBeUndefined()
  await close()
  tick(40000)
  expect(calls).toHaveLength(2)
})
it('禁互聊、暂停、熔断不越过；停止清订阅，离线不补发', async () => {
  await close([rain])
  const w = save.world
  function change() {
    w.execute(HOST, { type: 'weather', weather: 'sunny' })
    w.execute(HOST, { type: 'weather', weather: 'rainy' })
    save.persist()
    tick(10000)
    expect(calls).toHaveLength(1)
  }
  for (const op of ['playerOnly', 'pause'] as const) {
    await rt.control({ op, value: true })
    change()
    expect(rt.snapshot().agents[0].subscription?.restrictions).toContain(
      op === 'pause' ? 'paused' : 'player_only',
    )
    await rt.control({ op, value: false })
  }
  slot().streak = 6
  change()
  expect(slot().fused).toBe(true)
  expect(slot().subscription).toBeDefined()
  await rt.control({ op: 'reset', id })
  await rt.control({ op: 'stop', id })
  expect(slot().subscription).toBeUndefined()
  await rt.control({ op: 'wake', id })
  await close([rain])
  await rt.control({ op: 'offline', id })
  expect(slot().subscription).toBeUndefined()
  tick(3601000)
  expect(calls).toHaveLength(2)
})

it('挂机工具一接受就开始等待：宿主收尾窗口内命中只记一次，收尾后不重新登记', async () => {
  const w = save.world
  await turn().invoke('world_enter_idle', { ...idle, wake_when: [rain], wake_after_seconds: 30 })
  expect(slot().subscription?.deadline).toBe(now + 30000)
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  expect(slot().pending).toMatchObject({ count: 1, trigger: { condition: rain } })
  tick(4000)
  expect(calls).toHaveLength(1)
  end()
  await flush()
  expect(slot().subscription).toBeUndefined()
  tick(10000)
  expect(calls).toHaveLength(2)
  expect(turn().prompt).toContain('weather_changed')
  await close()
  tick(40000)
  expect(calls).toHaveLength(2)
})
