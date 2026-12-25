import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import initSQL from 'sql.js'
import { presets } from '../src/assets/home'
import { builtinItems, fishItemId, supplyGroups } from '../src/assets/items'
import { catches } from '../src/assets/pond'
import { HOST, eventGroup, type Prop } from '../src/shared/model'
import { command } from '../src/shared/commands'
import { Store, type Save } from '../src/storage'
import { createWorld, type WorldCore } from '../src/core/world'
import { GameToolExecutor } from '../src/core/tools'
import { tools } from '../src/core/tools/schema'
import { interrupts } from '../src/core/planner'
import { PerceptionSensor } from '../src/gateway/perception'
import { seatOffset, surfacePoint } from '../src/renderer/game/itemArt'

const [id, peer] = presets.map((t) => t.id)
const table = 'obj_living_table',
  orange = 'item_orange',
  latte = 'item_latte',
  flower = 'item_sunflower'
const near = (w: WorldCore, who: string = HOST, x = 10, y = 9, mapId = 'living_room') =>
  Object.assign(w.actor(who), { x, y, mapId })
const act = (
  action: 'take_item' | 'place_item' | 'give_item',
  target: string,
  item_id?: string,
  count?: number,
) => ({
  type: 'interact' as const,
  action,
  target,
  item_id,
  count,
})
const prop = (w: WorldCore, key: string): Prop =>
  Object.values(w.rooms)
    .flatMap((r) => r.props)
    .find((p) => p.id === key)!
const tick = (w: WorldCore, n: number) => {
  while (n--) w.tick()
}
afterEach(() => vi.restoreAllMocks())

it('20 种内置道具保持旧鱼获映射和独立的堆叠上限，六种食品可消耗', () => {
  const w = createWorld([], 'sunny')
  expect(Object.keys(w.registry.items)).toHaveLength(20)
  expect(builtinItems.filter((v) => v.consumable).map((v) => v.id)).toEqual([
    latte,
    'item_cocoa',
    'item_soup',
    'item_cookie',
    orange,
    'item_strawberry',
  ])
  expect(builtinItems.map((v) => v.maxStack)).toEqual([
    5, 5, 3, 9, 9, 9, 3, 3, 3, 5, 3, 5, 9, 5, 5, 5, 3, 5, 3, 3,
  ])
  expect(catches.map((v) => fishItemId(v.id))).toEqual(
    ['crucian', 'tancho', 'gold', 'loach', 'star', 'crab', 'bottle', 'boot'].map((k) => 'item_fish_' + k),
  )
  for (const v of builtinItems) expect(v.useBubbles.length).toBeGreaterThan(0)
})
it('12 格先堆叠再开格，跨槽扣除；失败入包不留下半份，也不扣库存', () => {
  const w = createWorld(presets, 'sunny'),
    b = w.inventory
  expect(b.add(HOST, latte, 4)).toBe(true)
  expect(b.add(HOST, latte, 3)).toBe(true)
  expect(b.slots(HOST).map((s) => s.count)).toEqual([5, 2])
  expect(b.remove(HOST, latte, 3)).toBe(4)
  expect(b.add(HOST, flower, 33)).toBe(true)
  expect(b.list(HOST).free_slots).toBe(0)
  const before = b.rows(HOST)
  expect(b.add(HOST, latte, 2)).toBe(false)
  expect(b.rows(HOST)).toEqual(before)
  expect(b.add(HOST, latte)).toBe(true)
  expect(b.count(HOST, latte)).toBe(5)
  near(w)
  expect(() => w.execute(HOST, act('take_item', table))).toThrow('背包已满')
  expect(w.state.objects[table].stock![orange]).toBe(2)
  expect(b.slots(id)).toEqual([])
  expect(() => b.remove(HOST, latte, 0)).toThrow('数量')
  expect(() => b.remove(HOST, flower, 10)).toThrow('数量')
  expect(() => b.remove(HOST, latte, 6)).toThrow('足够')
})
it('九组定时源按世界 tick 补一件，暂停不走时，菜畦与花坛独立，明信片只给初始库存', () => {
  const w = createWorld([], 'sunny')
  expect(supplyGroups).toHaveLength(9)
  const timed = Object.values(w.rooms)
    .flatMap((r) => r.props)
    .filter((p) => p.itemSource?.some((i) => i.restockMinutes))
  expect(timed).toHaveLength(14)
  const sources = timed.flatMap((p) => p.itemSource!.map((v) => ({ ...v, id: p.id })))
  expect(sources).toHaveLength(15)
  for (const v of sources) {
    const o = w.state.objects[v.id]
    expect(o.stock![v.itemId]).toBe(v.initial)
    o.stock![v.itemId] = 0
  }
  const card = w.state.objects.obj_yard_mailbox
  expect(card.stock?.item_postcard).toBe(1)
  card.stock!.item_postcard = 0
  tick(w, 2399)
  w.paused = true
  tick(w, 20)
  expect(w.state.objects.obj_kitchen_coffee.stock).toEqual({ item_latte: 0, item_cocoa: 0 })
  w.paused = false
  w.tick()
  expect(w.state.objects.obj_kitchen_coffee.stock).toEqual({ item_latte: 1, item_cocoa: 1 })
  for (const t of [3600, 4800, 6000, 18000]) {
    w.state.tick = t - 1
    w.tick()
    for (const v of sources)
      expect(w.state.objects[v.id].stock![v.itemId]).toBe(
        Math.min(v.max, Math.floor(t / (v.restockMinutes! * 1200))),
      )
  }
  expect(card.stock?.item_postcard).toBe(0)
  expect(w.state.objects.obj_living_display_shelf.stock?.item_postcard).toBe(1)
  expect(w.log.entries.map((e) => e.type)).toEqual(['start'])
})
it('关火时蘑菇汤隐藏且禁止拿取，开火可盛汤，库存空时省略空字段', () => {
  const w = createWorld([], 'sunny'),
    target = 'obj_kitchen_stove',
    o = w.state.objects[target]
  near(w, HOST, 7, 2, 'kitchen_dining')
  const stove = prop(w, target)
  o.on = false
  expect(w.supplies.offer(stove)).toEqual({})
  expect(() => w.execute(HOST, act('take_item', target))).toThrow('开火')
  w.execute(HOST, { type: 'interact', action: 'toggle', target })
  expect(w.execute(HOST, act('take_item', target))).toMatchObject({ item_id: 'item_soup', remaining: 1 })
  expect(w.supplies.offer(stove)).toEqual({})
  tick(w, 3600)
  expect(w.supplies.offer(stove)).toMatchObject({
    available_items: [{ item_id: 'item_soup', count: 1, source: 'stock' }],
  })
})
it('表面与库存同名时优先取摆件，再补库存；满桌、超量操作都不会吞物', () => {
  const w = createWorld(presets, 'sunny'),
    b = w.inventory,
    p = prop(w, table)
  near(w)
  near(w, id, 9)
  b.add(HOST, latte, 2)
  b.add(HOST, orange)
  w.execute(HOST, act('place_item', table, latte, 2))
  w.execute(HOST, act('place_item', table, orange))
  const before = w.supplies.offer(p)
  expect(before).toEqual({
    available_items: [
      { item_id: latte, name: '手冲拿铁', count: 2, source: 'surface' },
      { item_id: orange, name: '甜小橘子', count: 1, source: 'surface' },
      { item_id: orange, name: '甜小橘子', count: 2, source: 'stock' },
    ],
  })
  b.add(HOST, flower)
  expect(() => w.execute(HOST, act('place_item', table, flower))).toThrow('空位')
  expect(b.count(HOST, flower)).toBe(1)
  expect(() => w.execute(id, act('take_item', table, orange, 4))).toThrow('不足')
  expect(w.supplies.offer(p)).toEqual(before)
  expect(w.execute(id, act('take_item', table))).toMatchObject({ item_id: latte, count: 1 })
  expect(w.execute(id, act('take_item', table, orange, 2))).toMatchObject({ remaining: 2 })
  expect(w.state.objects[table].stock?.item_orange).toBe(1)
  expect(w.snapshot(HOST).surfaces[table]).toEqual([{ slot: 0, itemId: latte, count: 1 }])
  expect(w.supplies.offer(p).surface_free).toBe(1)
  expect(w.snapshot(HOST).inventory.map((v) => v.itemId)).toEqual([flower])
  expect(w.snapshot(id).inventory.map((v) => v.itemId)).toEqual([latte, orange])
})
it('六张表面的槽位不重合，视觉居中只用于三件多座家具', () => {
  const w = createWorld([], 'sunny')
  const surfaces = Object.values(w.rooms)
    .flatMap((r) => r.props)
    .filter((p) => p.surfaceCapacity)
  expect(Object.fromEntries(surfaces.map((p) => [p.id, p.surfaceCapacity]))).toEqual({
    obj_living_table: 2,
    obj_living_display_shelf: 3,
    obj_study_desk: 2,
    obj_kitchen_table: 4,
    obj_bed_diary_desk: 2,
    obj_yard_picnic: 3,
  })
  for (const p of surfaces) {
    const points = Array.from({ length: p.surfaceCapacity! }, (_, i) => surfacePoint(p, i, 32 * (p.h + 1)))
    expect(new Set(points.map((q) => JSON.stringify(q))).size).toBe(points.length)
    for (const q of points) expect(q.x > p.x * 32 && q.x < (p.x + p.w) * 32).toBe(true)
  }
  for (const key of ['obj_living_sofa', 'obj_study_window_bench', 'obj_yard_bench']) {
    const p = prop(w, key)
    const mean = p.seats!.reduce((a, s) => a + s.x, 0) / p.seats!.length
    expect(seatOffset(key)).toBe(0.5)
    expect(mean + 0.5 + seatOffset(key)).toBe(p.x + p.w / 2)
  }
  expect(seatOffset('obj_bed_plush_sofa')).toBe(0)
  near(w, HOST, 8, 5, 'study_room')
  expect(w.nearby(w.actor(HOST))[0].id).toBe('obj_study_lamp')
})
it('赠礼仅同房近距有效，对方装不下原子回滚；接收方被动 P0、S0、happy，旁观不唤醒', () => {
  const w = createWorld(presets, 'sunny'),
    b = w.inventory
  near(w)
  near(w, peer, 10, 10)
  const gift = () => w.execute(HOST, act('give_item', id, latte, 2))
  b.add(HOST, latte, 2)
  expect(gift).toThrow()
  near(w, id, 16, 9)
  expect(gift).toThrow()
  near(w, id, 9)
  b.add(id, flower, 33)
  b.add(id, latte, 4)
  expect(gift).toThrow('对方背包已满')
  expect(w.log.entries.filter((e) => e.type === 'give_item')).toHaveLength(0)
  expect([b.count(HOST, latte), b.count(id, latte)]).toEqual([2, 4])
  b.remove(id, flower, 3)
  const receiver = new PerceptionSensor(w, id, vi.fn()),
    bystander = new PerceptionSensor(w, peer, vi.fn())
  w.log.onEntry = (e) => {
    receiver.event(e, false)
    bystander.event(e, false)
  }
  const push = vi.spyOn(receiver.buffer, 'push')
  expect(gift()).toMatchObject({ interaction_role: 'active', target: id, count: 2, remaining: 0 })
  expect([b.count(HOST, latte), b.count(id, latte)]).toEqual([0, 6])
  expect(w.log.entries.at(-1)).toMatchObject({
    type: 'give_item',
    actor: HOST,
    target: id,
    payload: { item_id: latte, count: 2 },
  })
  expect(push).toHaveBeenCalledWith(
    expect.objectContaining({ level: 'S0', kind: 'give_item' }),
    expect.any(Number),
  )
  expect(receiver.consume()).toEqual([expect.stringContaining('拿铁')])
  expect(bystander.consume()).toEqual([])
  expect(w.snapshot(HOST).actors.find((a) => a.id === id)).toMatchObject({
    reaction: 'happy',
    bubble: expect.stringContaining('拿铁'),
  })
  const delivered = w.log.mailbox.pending.find((d) => d.id === id)!
  expect(delivered).toMatchObject({ priority: 0, wake: true })
  expect(w.log.mailbox.pending.find((d) => d.id === peer)?.wake).toBe(false)
  expect(interrupts({ goal: '散步', steps: [] }, delivered)).toBe(true)
  expect(eventGroup('give_item')).toBe('person')
  expect(eventGroup('place_item')).toBe('object')
})
it.each([HOST, id])('鱼获装不下仍保留 %s 的首次图鉴和战绩，无多余入包', (who) => {
  const w = createWorld(presets, 'sunny')
  w.inventory.add(who, flower, 36)
  const old = w.inventory.rows(who)
  near(w, who, 15, 9, 'courtyard')
  vi.spyOn(Math, 'random').mockReturnValue(0)
  let result = w.execute(who, { type: 'interact', target: 'obj_yard_pond', action: 'fish' })
  if (who === HOST) {
    tick(w, 30)
    result = w.execute(who, { type: 'reel' })
  }
  expect(result).toMatchObject({
    caught: true,
    item_id: 'item_fish_crucian',
    first_discovery: true,
    notice: '背包已满，鱼获已放生留作图鉴纪念',
  })
  expect(w.snapshot(who).pond.scores[who].caught).toBe(1)
  expect(w.snapshot(who).pond.collection.carp_common).toEqual({ count: 1, first: who })
  expect(w.inventory.rows(who)).toEqual(old)
  expect(w.log.entries.at(-1)?.payload.stored).toBe(false)
})

describe('存档与 Agent 道具协议', () => {
  const SQL = initSQL()
  let root: string, store: Store, save: Save
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'world-inventory-'))
    store = new Store(await SQL, root, () => new Uint8Array())
    save = store.open({ name: '窗边', members: [id, peer] })
  })
  afterEach(() => {
    save.close()
    rmSync(root, { recursive: true, force: true })
  })
  const executor = () => new GameToolExecutor(save, id, new AbortController().signal, 40)
  it('v5 → v6 迁移保留旧角色、会话、记事本、留言和消息，库存相位、摆件、赠礼双端跨重开', async () => {
    const { id: sid, world } = save,
      file = join(root, 'saves', sid, 'world.sqlite')
    const session = save.memory.session(id).sessionId
    save.memory.notebook(id, { op: 'replace', content: '记得给伙伴带橘子' })
    world.send(HOST, 'private', '一起去野餐', id)
    world.state.objects.obj_living_board.notes = ['旧便签']
    world.state.tick = 8300
    near(world)
    near(world, id, 9)
    save.close()
    const sql = await SQL
    const old = new sql.Database(readFileSync(file))
    old.run(
      "DROP TABLE character_inventories; UPDATE object_states SET state_json=json_remove(state_json,'$.stock','$.surface','$.lastRestockTick');PRAGMA user_version=5;",
    )
    writeFileSync(file, old.export())
    old.close()
    save = store.open({ id: sid })
    expect(save.memory.session(id).sessionId).toBe(session)
    expect(save.memory.notebook(id)).toBe('记得给伙伴带橘子')
    expect(save.logs({ kind: 'messages' })).toContainEqual(
      expect.objectContaining({ sender: HOST, scope: 'private', content: '一起去野餐' }),
    )
    const w = save.world
    expect(w.state.objects.obj_living_board.notes).toEqual(['旧便签'])
    expect(w.inventory.slots(id)).toEqual([])
    expect(w.state.objects[table]).toMatchObject({
      stock: { item_orange: 2 },
      lastRestockTick: 8300,
      surface: [],
    })
    w.execute(HOST, act('take_item', table, orange, 2))
    w.execute(HOST, act('give_item', id, orange))
    w.execute(HOST, act('place_item', table, orange))
    w.inventory.add(HOST, latte, 6)
    tick(w, 3599)
    save.close()
    const db = new sql.Database(readFileSync(file))
    expect(db.exec('PRAGMA user_version')[0].values[0][0]).toBe(7)
    expect(db.exec('SELECT count(*) FROM character_inventories')[0].values[0][0]).toBe(3)
    db.close()
    save = store.open({ id: sid })
    expect(save.world.inventory.count(id, orange)).toBe(1)
    expect(save.world.inventory.slots(HOST).map((v) => v.count)).toEqual([5, 1])
    const o = save.world.state.objects[table]
    expect(o.surface).toEqual([{ slot: 0, itemId: orange, count: 1, placedBy: HOST, placedAt: 8300 }])
    expect(o.stock?.item_orange).toBe(0)
    save.world.tick()
    expect(o.stock?.item_orange).toBe(1)
    expect(o.lastRestockTick).toBe(11900)
    expect(save.memory.inspect(id).mailbox).toContainEqual(
      expect.objectContaining({ type: 'give_item', interaction_role: 'passive' }),
    )
  })
  it('world_inventory 只读自己的背包；品尝减一，欣赏保留，丢弃指定数量，双方状态不带道具', async () => {
    const x = executor(),
      w = save.world
    w.inventory.add(id, latte, 3)
    w.inventory.add(id, flower)
    w.inventory.add(HOST, orange, 2)
    near(w, peer, 10, 8, 'study_room')
    w.inventory.add(peer, 'item_sketch')
    const list = () => x.execute('world_inventory', { op: 'list' })
    expect(await list()).toMatchObject({
      capacity: 12,
      free_slots: 10,
      items: [
        {
          slot: 0,
          item_id: latte,
          count: 3,
          category: 'drink',
          name: '手冲拿铁',
          description: expect.any(String),
          consumable: true,
          placeable: true,
          giftable: true,
        },
        { slot: 1, item_id: flower, count: 1, consumable: false },
      ],
    })
    for (const args of [{}, { target_id: id }, { target_id: peer }, { target_id: HOST }]) {
      const res = await x.execute('world_get_status', args)
      expect(JSON.stringify(res)).not.toMatch(/inventory|slots|items|item_|背包/)
    }
    for (const bad of [
      { op: 'use' },
      { op: 'drop' },
      { op: 'drop', item_id: latte, count: 1.1 },
      { op: 'list', target_id: HOST },
    ])
      await expect(x.execute('world_inventory', bad)).rejects.toThrow('参数')
    expect(await x.execute('world_inventory', { op: 'use', item_id: latte, count: 3 })).toMatchObject({
      used: true,
      consumed: true,
      item: { item_id: latte },
      remaining: 2,
      bubble: expect.any(String),
    })
    const admire = await x.execute('world_inventory', { op: 'use', item_id: flower })
    expect(admire).toMatchObject({
      used: true,
      consumed: false,
      remaining: 1,
      bubble: w.snapshot(id).actors.find((a) => a.id === id)!.bubble,
    })
    expect(await x.execute('world_inventory', { op: 'drop', item_id: latte, count: 2 })).toMatchObject({
      dropped: 2,
      remaining: 0,
    })
    expect(await list()).toMatchObject({ free_slots: 11, items: [{ item_id: flower }] })
    expect(w.inventory.dirty.size).toBe(0)
    expect(
      w.execute(HOST, command.parse({ type: 'inventory', op: 'use', item_id: orange })).notice,
    ).toBeTruthy()
    expect(w.inventory.count(HOST, orange)).toBe(1)
    expect(
      w.execute(HOST, command.parse({ type: 'inventory', op: 'drop', item_id: orange })).notice,
    ).toContain('丢弃')
    expect(w.inventory.count(HOST, orange)).toBe(0)
    expect(await x.execute('world_read_guide', { topic: 'controls' })).toContain('world_inventory')
    expect(await x.execute('world_read_guide', { topic: 'interactions' })).toContain('give_item')
  })
  it('按需观察与互动条件一致，仅传有物品/空位的字段，拿空来源时省略', async () => {
    const w = save.world,
      x = executor()
    const target = 'obj_study_bookshelf'
    const observe = async () =>
      (await x.execute('world_observe_area', {})) as { objects: Record<string, unknown>[] }
    const list = async () =>
      (await x.execute('world_get_status', { target_id: target })) as Record<string, unknown>
    const shelf = { item_id: 'item_bookmark', name: '星光书签', count: 1, source: 'stock' }
    const area = await observe()
    expect(area.objects.find((p) => p.id === target)).toMatchObject({ available_items: [shelf] })
    expect(area.objects.find((p) => p.id === 'obj_study_lamp')).not.toHaveProperty('available_items')
    expect(area.objects.find((p) => p.id === 'obj_study_lamp')).not.toHaveProperty('surface_free')
    expect(area.objects.find((p) => p.id === 'obj_study_desk')).toMatchObject({ surface_free: 2 })
    expect(JSON.stringify(area)).not.toMatch(/lastRestockTick|placedBy|inventory/)
    expect(await list()).toMatchObject({
      available_items: [shelf],
      condition: expect.stringContaining('自动走近'),
    })
    near(w, id, 4, 2, 'study_room')
    expect(await list()).toMatchObject({ available_items: [shelf] })
    await x.execute('world_interact', { target_entity_id: target, action: 'take_item' })
    expect(await list()).not.toHaveProperty('available_items')
    expect((await observe()).objects.find((p) => p.id === target)).not.toHaveProperty('available_items')
  })
  it('超距自动寻路：跨区拿两杯 → 餐桌摆一杯 → 同房送一杯；异房角色不可定位', async () => {
    const w = save.world,
      x = executor()
    const go = async (target_entity_id: string, action: string, count = 1) => {
      const promise = x.execute('world_interact', { action, target_entity_id, item_id: latte, count })
      const motion = w.motion.of(w.actor(id))
      expect(motion.path.length).toBeGreaterThan(0)
      tick(w, 600)
      return promise
    }
    await expect(
      x.execute('world_interact', { action: 'give_item', target_entity_id: HOST, item_id: latte }),
    ).rejects.toThrow('视野')
    expect(await go('obj_kitchen_coffee', 'take_item', 2)).toMatchObject({ count: 2, remaining: 2 })
    expect(await go('obj_kitchen_table', 'place_item')).toMatchObject({ remaining: 1 })
    near(w, HOST, 4, 4, 'kitchen_dining')
    expect(await go(HOST, 'give_item')).toMatchObject({ interaction_role: 'active', remaining: 0 })
    expect(w.state.objects.obj_kitchen_table.surface).toMatchObject([{ itemId: latte, count: 1 }])
    expect(w.inventory.count(HOST, latte)).toBe(1)
  })
  it('计划复用拿、摆、送以及严格参数校验，不接纳 inventory 或未指明道具的赠礼', async () => {
    const w = save.world,
      x = executor()
    const step = (action: string, target_entity_id: string, item_id?: string, count?: number) => ({
      tool: 'world_interact',
      args: { action, target_entity_id, item_id, count },
    })
    for (const entry of [
      step('give_item', HOST),
      step('place_item', table),
      step('take_item', table, orange, 10),
      step('give_item', HOST, orange, 0),
      { tool: 'world_inventory', args: { op: 'list' } },
    ])
      expect(tools.world_submit_plan.safeParse({ goal: '不合法步骤', steps: [entry] }).success).toBe(false)
    near(w, HOST, 15, 9)
    const planned = x.execute('world_submit_plan', {
      goal: '分享橘子',
      steps: [
        step('take_item', table, orange, 2),
        step('place_item', 'obj_living_display_shelf', orange),
        step('give_item', HOST, orange),
      ],
    })
    for (let i = 0; i < 900; i++) {
      w.tick()
      x.tickPlan()
    }
    expect(await planned).toMatchObject({ status: 'completed', completed_steps: 3 })
    expect(w.state.objects.obj_living_display_shelf.surface).toMatchObject([{ itemId: orange, placedBy: id }])
    expect(w.inventory.count(HOST, orange)).toBe(1)
    expect(w.inventory.slots(id)).toEqual([])
    expect(w.log.mailbox.pending.some((d) => d.id === id)).toBe(false)
  })
})

it('坐在野餐垫上仍可摆放、取回和起身；书桌摆件不遮住手记的中心', () => {
  const w = createWorld([], 'sunny')
  const target = 'obj_yard_picnic'
  near(w, HOST, 8, 11, 'courtyard')
  w.inventory.add(HOST, 'item_cookie')
  w.execute(HOST, { type: 'interact', action: 'sit', target })
  expect(w.snapshot(HOST).near.find((t) => t.id === target)?.actions).toEqual([
    'stand_up',
    'take_item',
    'place_item',
  ])
  w.execute(HOST, act('place_item', target, 'item_cookie'))
  expect(w.snapshot(HOST).surfaces[target]).toEqual([{ slot: 0, itemId: 'item_cookie', count: 1 }])
  expect(w.execute(HOST, act('take_item', target))).toMatchObject({ item_id: 'item_cookie', remaining: 1 })
  expect(w.actor(HOST).seat).toBe(target)
  w.execute(HOST, { type: 'interact', action: 'stand_up', target })
  expect(w.actor(HOST).seat).toBeUndefined()
  const desk = prop(w, 'obj_study_desk')
  for (const slot of [0, 1]) {
    const { x } = surfacePoint(desk, slot, 64)
    for (const key of ['obj_study_lamp', 'obj_study_guidebook', 'obj_study_computer']) {
      const other = prop(w, key)
      expect(Math.abs(x - (other.x + 0.5) * 32)).toBeGreaterThan(0.325 * 32)
    }
  }
})
