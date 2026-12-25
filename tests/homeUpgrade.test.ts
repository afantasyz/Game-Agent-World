import { expect, it } from 'vitest'
import { presets, rooms } from '../src/assets/home'
import { guideTopics } from '../src/assets/guide'
import { createWorld, WorldCore } from '../src/core/world'
import { edge, floor, propReach, route } from '../src/core/world/path'
import { WorldRegistry } from '../src/core/world/registry'
import { observe } from '../src/core/tools/area'
import { surfacePoint } from '../src/renderer/game/itemArt'
import anchors from '../art-work/v2-chibi/source/items/anchors.json'
import { HOST } from '../src/shared/model'
import { COMPUTER, EASEL, FRIDGE } from '../src/shared/furniture'
import { manifest } from '../src/shared/mods'

const yard = rooms.courtyard
const [friend, other] = presets.map((p) => p.id)

it('24×16 庭院的 22 件物品、北门、石板路与出生点逐格对齐，均能从门口走近', () => {
  expect(yard).toMatchObject({ width: 24, height: 16, path: [11, 0, 2, 13], entry: { x: 11, y: 7 } })
  expect(yard.exits.map((e) => [e.x, e.y, e.to.mapId])).toEqual([
    [11, 0, 'living_room'],
    [12, 0, 'living_room'],
  ])
  for (const x of [11, 12]) for (let y = 1; y <= 12; y++) expect(floor('courtyard', { x, y })).toBe(true)
  for (let x = 1; x < 23; x++) expect(floor('courtyard', { x, y: 6 })).toBe(true)
  expect(createWorld(presets, 'sunny').actor('ai_codex')).toMatchObject({ mapId: 'courtyard', x: 12, y: 9 })
  expect(yard.props).toHaveLength(22)
  expect(Object.fromEntries(yard.props.map((p) => [p.id, [p.x, p.y, p.w, p.h]]))).toEqual({
    obj_yard_lantern_w: [10, 3, 1, 1],
    obj_yard_lantern_e: [13, 3, 1, 1],
    obj_yard_lantern_sw: [10, 8, 1, 1],
    obj_yard_lantern_se: [13, 8, 1, 1],
    obj_yard_garden_bed: [1, 2, 2, 1],
    obj_yard_veg_2: [4, 2, 2, 1],
    obj_yard_veg_3: [7, 2, 2, 1],
    obj_yard_veg_4: [1, 4, 2, 1],
    obj_yard_veg_5: [4, 4, 2, 1],
    obj_yard_veg_6: [7, 4, 2, 1],
    obj_yard_flowers_w: [15, 2, 2, 1],
    obj_yard_flowers_2: [18, 2, 2, 1],
    obj_yard_flowers_e: [21, 2, 2, 1],
    obj_yard_flowers_4: [15, 4, 2, 1],
    obj_yard_flowers_5: [18, 4, 2, 1],
    obj_yard_flowers_6: [21, 4, 2, 1],
    obj_yard_tree: [3, 7, 3, 2],
    obj_yard_bench: [17, 7, 3, 1],
    obj_yard_swing: [1, 11, 2, 1],
    obj_yard_picnic: [6, 12, 3, 2],
    obj_yard_pond: [16, 10, 5, 4],
    obj_yard_mailbox: [14, 1, 1, 1],
  })
  const start = { mapId: 'courtyard', x: 11, y: 1 }
  for (const p of yard.props) {
    const path = route(start, { mapId: 'courtyard', x: p.x, y: p.y }, rooms, p)
    expect(
      path.every((q) => floor(q.mapId, q)),
      p.id,
    ).toBe(true)
    expect(edge(path.at(-1) ?? start, p), p.id).toBeLessThanOrEqual(propReach)
  }
})

it('两对灯笼共享北侧开关贴图但各有状态；仅蓝图指定的 7 块田可采收', () => {
  const r = new WorldRegistry()
  r.apply({
    manifest: manifest.parse({ id: 'garden', name: '灯笼', version: '1', author: 'test', license: 'test' }),
    read: () => undefined,
    asset: (f) => f,
    optional: (f) => (/^tiles\/obj_yard_lantern_[we](_off)?\.png$/.test(f) ? f : undefined),
  })
  const w = createWorld([], 'night_clear', r)
  const props = r.rooms.courtyard.props
  for (const side of ['w', 'e']) {
    const north = 'obj_yard_lantern_' + side,
      south = 'obj_yard_lantern_s' + side
    const p = props.find((p) => p.id === south)!
    expect(p).toMatchObject({
      texture: 'tiles/' + north + '.png',
      offTexture: 'tiles/' + north + '_off.png',
      actions: ['toggle'],
    })
    Object.assign(w.actor(HOST), { mapId: 'courtyard', x: p.x, y: p.y - 1 })
    w.execute(HOST, { type: 'interact', action: 'toggle', target: south })
    expect(w.state.objects[south].on).toBe(false)
    expect(w.state.objects[north].on).toBe(true)
  }
  const plots = props.filter((p) => ['garden_bed', 'flowers'].includes(p.kind))
  expect(plots).toHaveLength(12)
  const harvest: Record<string, string> = {
    obj_yard_garden_bed: 'item_strawberry',
    obj_yard_veg_2: 'item_strawberry',
    obj_yard_veg_5: 'item_strawberry',
    obj_yard_flowers_w: 'item_hydrangea',
    obj_yard_flowers_2: 'item_hydrangea',
    obj_yard_flowers_e: 'item_sunflower',
    obj_yard_flowers_6: 'item_sunflower',
  }
  for (const p of plots) {
    const item = harvest[p.id]
    expect(p.actions).toEqual(item ? ['inspect_fx', 'take_item'] : ['inspect_fx'])
    if (!item) {
      expect(w.supplies.offer(p)).toEqual({})
      continue
    }
    const berry = item === 'item_strawberry'
    expect(p.itemSource).toMatchObject([
      { itemId: item, initial: berry ? 2 : 1, max: berry ? 3 : 2, restockMinutes: berry ? 4 : 5 },
    ])
    Object.assign(w.actor(HOST), { mapId: 'courtyard', x: p.x, y: p.y + 1 })
    expect(w.execute(HOST, { type: 'interact', action: 'take_item', target: p.id })).toMatchObject({
      item_id: item,
    })
  }
  expect(w.inventory.count(HOST, 'item_strawberry')).toBe(3)
  expect(w.inventory.count(HOST, 'item_sunflower')).toBe(2)
  expect(w.inventory.count(HOST, 'item_hydrangea')).toBe(2)
})

it('旧档避让菜畦与花坛、失效旧座位就近恢复；旧灯、库存、摆件保留，废弃物件不回到视野', () => {
  const old = createWorld(presets, 'sunny')
  Object.assign(old.actor(HOST), { mapId: 'courtyard', x: 4, y: 2 })
  Object.assign(old.actor(friend), { mapId: 'courtyard', x: 18, y: 4 })
  Object.assign(old.actor(other), { mapId: 'courtyard', x: 4, y: 7, seat: 'obj_yard_bench' })
  const o = old.state.objects
  o.obj_yard_telescope = { on: true }
  o.obj_yard_windchime = { on: false }
  o.obj_yard_lantern_w.on = false
  o.obj_yard_garden_bed.stock!.item_strawberry = 0
  o.obj_yard_picnic.surface = [{ slot: 2, itemId: 'item_cookie', count: 1, placedBy: friend, placedAt: 0 }]
  delete o.obj_yard_lantern_sw
  delete o.obj_yard_veg_5
  const w = new WorldCore(structuredClone(old.state))
  for (const id of [HOST, friend, other]) {
    const a = w.actor(id)
    expect(a.mapId).toBe('courtyard')
    expect(a.seat).toBeUndefined()
    expect(floor(a.mapId, a)).toBe(true)
    expect(Math.hypot(a.x - old.actor(id).x, a.y - old.actor(id).y)).toBe(1)
  }
  expect(w.state.objects.obj_yard_bench.seats).toEqual({})
  expect(w.state.objects.obj_yard_lantern_w.on).toBe(false)
  expect(w.state.objects.obj_yard_lantern_sw.on).toBe(true)
  expect(w.state.objects.obj_yard_garden_bed.stock!.item_strawberry).toBe(0)
  expect(w.state.objects.obj_yard_veg_5.stock!.item_strawberry).toBe(2)
  expect(w.snapshot(HOST).surfaces.obj_yard_picnic).toMatchObject([{ slot: 2, itemId: 'item_cookie' }])
  expect(JSON.stringify(observe(w, w.actor(HOST), {}))).not.toMatch(/windchime|telescope/)
})

it('6 件家具的 16 个摆件落点按整张贴图计算，书桌像素兜底与 Mod 通用布局独立', () => {
  const desks = Object.values(rooms)
    .flatMap((r) => r.props)
    .filter((p) => p.surfaceCapacity)
  expect(desks.map((p) => p.id).sort()).toEqual(Object.keys(anchors).sort())
  expect(desks).toHaveLength(6)
  let count = 0
  for (const p of desks) {
    const points = anchors[p.id as keyof typeof anchors]
    expect(points).toHaveLength(p.surfaceCapacity!)
    const h = p.h * 47 + 19
    points.forEach(([u, v], i) => {
      const q = surfacePoint(p, i, h)
      expect(q.x).toBeCloseTo((p.x + u * p.w) * 32)
      expect(q.y).toBeCloseTo((p.y + p.h) * 32 - h + v * h)
      count++
    })
  }
  expect(count).toBe(16)
  const desk = desks.find((p) => p.kind === 'desk')!
  expect(surfacePoint(desk, 0, 64, false).y).toBeGreaterThan(surfacePoint(desk, 0, 64, true).y)
  const mod = { ...desk, id: 'mod_table', surfaceCapacity: 6 }
  expect(surfacePoint(mod, 3, 64).y).toBeGreaterThan(surfacePoint(mod, 0, 64).y)
  const w = createWorld([], 'sunny')
  w.inventory.add(HOST, 'item_fish_boot')
  expect(w.useItem(HOST, 'item_fish_boot').bubble).toContain('靴口')
  expect(guideTopics.world_rules + guideTopics.interactions).not.toMatch(/望远镜|风铃/)
  for (const token of [FRIDGE, EASEL, COMPUTER, 'storage_items', 'image_path', 'notes.txt', '+plan.md'])
    expect(guideTopics.interactions).toContain(token)
})

const latte = 'item_latte'
function kitchen() {
  const w = createWorld(presets, 'sunny')
  for (const id of [HOST, friend])
    Object.assign(w.actor(id), { mapId: 'kitchen_dining', x: id === HOST ? 14 : 15, y: 2 })
  const move = (
    action: 'place_item' | 'take_item',
    item_id?: string,
    count?: number,
    slot?: number,
    id = HOST as string,
  ) => w.execute(id, { type: 'interact', target: FRIDGE, action, item_id, count, slot })
  return {
    w,
    move,
    box: w.state.objects[FRIDGE],
    bag: w.inventory,
    offer: () => w.supplies.offer(w.rooms.kitchen_dining.props.find((p) => p.id === FRIDGE)!),
  }
}

it('共享冰箱按格存取、同类叠堆、空格复用，其他住户可按首项取出；不占桌面', () => {
  const { w, move, box, bag, offer } = kitchen()
  expect(offer()).toEqual({ storage_free: 16 })
  expect(w.execute(HOST, { type: 'interact', action: 'read', target: FRIDGE }).text).toBeTruthy()
  bag.add(HOST, latte, 8)
  move('place_item', latte, 3, 0)
  expect(bag.slots(HOST).map((s) => s.count)).toEqual([2, 3])
  move('place_item', latte, 5)
  expect(offer()).toEqual({
    storage_free: 14,
    storage_items: [
      { slot: 0, item_id: latte, name: '手冲拿铁', count: 5 },
      { slot: 1, item_id: latte, name: '手冲拿铁', count: 3 },
    ],
  })
  move('take_item', latte, 5, 0)
  expect(() => move('take_item', latte, 1, 0)).toThrow('变化')
  expect(move('take_item', undefined, 2, undefined, friend)).toMatchObject({ item_id: latte, remaining: 2 })
  expect(box.storage).toEqual([{ slot: 1, itemId: latte, count: 1 }])
  bag.add(HOST, 'lost_mod', 2)
  move('place_item', 'lost_mod', 2)
  expect(offer().storage_items?.map((v) => v.name)).toEqual(['未知纪念品', '手冲拿铁', '未知纪念品'])
  expect(move('take_item', undefined, 1, undefined, friend)).toMatchObject({ item_id: 'lost_mod' })
  expect(w.snapshot(HOST).surfaces).not.toHaveProperty(FRIDGE)
  expect(() => move('take_item', latte, 0)).toThrow('数量')
  expect(() => move('place_item', latte, 10)).toThrow('数量')
})

it('16 格满仍可填余堆；任一侧不足时两边都不变，不吞掉部分道具', () => {
  const { move, box, bag, offer } = kitchen()
  box.storage = Array.from({ length: 16 }, (_, slot) => ({ slot, itemId: latte, count: slot === 1 ? 4 : 5 }))
  bag.add(HOST, latte, 2)
  expect(offer()).not.toHaveProperty('storage_free')
  expect(() => move('place_item', latte, 2)).toThrow('空间不足')
  expect(box.storage[1].count).toBe(4)
  expect(bag.count(HOST, latte)).toBe(2)
  move('place_item', latte)
  expect(box.storage[1].count).toBe(5)
  bag.add(HOST, latte, 58)
  const before = structuredClone(box.storage)
  expect(() => move('take_item', latte, 2)).toThrow('背包已满')
  expect(box.storage).toEqual(before)
  expect(bag.count(HOST, latte)).toBe(59)
  move('take_item', latte)
  expect(bag.count(HOST, latte)).toBe(60)
  expect(box.storage.at(-1)?.count).toBe(4)
  const friendBag = bag.rows(friend)
  expect(() => move('place_item', latte, 1, undefined, friend)).toThrow('足够')
  expect(bag.rows(friend)).toEqual(friendBag)
  expect(box.storage.at(-1)?.count).toBe(4)
})
