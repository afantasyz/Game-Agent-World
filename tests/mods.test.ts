import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import initSQL from 'sql.js'
import { AgentRuntime } from '../src/gateway/runtime'
import { Store } from '../src/storage'
import { presets } from '../src/assets/home'
import { HOST, type Action } from '../src/shared/model'
import { skin, animation, manifest } from '../src/shared/mods'
import { GameToolExecutor } from '../src/core/tools'
import { route } from '../src/core/world/path'

const meta = { id: 'Garden', name: '花园', author: '小鹿', version: '1', license: 'CC0' }
const frame = { sheet: 'idle.png', frameW: 160, frameH: 160, frames: 4, fps: 6 }
const costume = { skinId: 'test', states: { idle: frame, walk_side: { ...frame, sheet: 'walk.png' } } }
let root: string, src: string, store: Store
const SQL = initSQL()
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'world-mod-'))
  src = join(root, 'pack')
  mkdirSync(src)
  store = new Store(await SQL, root, () => new Uint8Array())
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const data = (path: string, value: unknown) => writeFileSync(join(src, path), JSON.stringify(value))

it('清单拒绝保留名、跨目录与脚本；精灵表必填双状态并按方向和渲染方式回退', () => {
  for (const change of [
    { id: '../bad' },
    { id: 'constructor' },
    { license: '' },
    { skins: ['../skin.json'] },
    { maps: ['x.js'] },
    { script: 'x.js' },
  ])
    expect(manifest.safeParse({ ...meta, ...change }).success).toBe(false)
  for (const states of [{ idle: frame }, { walk_side: frame }])
    expect(skin.safeParse({ ...costume, states }).success).toBe(false)
  for (const renderMode of ['pixel', 'smooth']) {
    const s = skin.parse({ ...costume, renderMode })
    expect(s).toMatchObject({ renderMode, displayHeightTiles: 1.75, anchor: { x: 0.5, y: 0.94 } })
    for (const state of [
      'walk_up',
      'walk_down',
      'sit',
      'read',
      'sleep',
      'jump',
      'happy',
      'thinking',
      'surprised',
      'hold_hand',
    ] as const)
      expect(animation(s, state).frame).toBe(s.states.idle)
    expect(animation(s, 'walk_side', true).flip).toBe(true)
    s.states.walk_side.facing = 'left'
    expect(animation(s, 'walk_side', false).flip).toBe(true)
  }
})
it('导入、协议白名单与真实路径校验、热重载、持久开关及删除', async () => {
  data('mod.json', { ...meta, skins: ['hero/skin.json'] })
  mkdirSync(join(src, 'hero'))
  data('hero/skin.json', costume)
  for (const f of ['idle', 'walk']) writeFileSync(join(src, 'hero', f + '.png'), 'bytes')
  const m = store.mods
  const id = await m.install(src)
  const file = m.registry.skins.test.states.idle.sheet
  expect(m.registry.skins.test.renderMode).toBe('smooth')
  expect(m.serve(file).data.toString()).toBe('bytes')
  expect(m.serve('aw-mod://garden/mod.json').mime).toBe('application/json')
  const dir = join(m.root, id)
  writeFileSync(join(m.root, 'private.json'), '{}')
  symlinkSync(src, join(dir, 'link'), 'junction')
  for (const script of ['x.js', 'x.mjs', 'x.cjs']) {
    writeFileSync(join(dir, script), 'bad')
    expect(() => m.serve('aw-mod://garden/' + script)).toThrow()
  }
  for (const bad of [
    '../private.json',
    '%2e%2e/private.json',
    '..%5cprivate.json',
    'C:/private.json',
    'link/mod.json',
  ])
    expect(() => m.serve('aw-mod://garden/' + bad)).toThrow()
  m.reload()
  expect(m.registry.skins.test.states.idle.sheet).not.toBe(file)
  m.change(id, 'disable')
  expect(() => m.serve(file)).toThrow()
  const again = new Store(await SQL, root, () => new Uint8Array()).mods
  expect(again.registry.skins).toEqual({})
  again.change(id, 'enable')
  expect(again.registry.skins.test).toBeDefined()
  again.change(id, 'delete')
  expect(existsSync(dir)).toBe(false)
  expect(existsSync(join(src, 'mod.json'))).toBe(true)
  expect(again.info).toEqual([])
})

// Single stored file, no compression: local header, central directory, EOCD.
function zip(name: string) {
  const path = Buffer.from(name),
    body = Buffer.from(JSON.stringify(meta))
  const local = Buffer.alloc(30),
    central = Buffer.alloc(46),
    end = Buffer.alloc(22)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(crc32(body), 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(body.length, 22)
  local.writeUInt16LE(path.length, 26)
  central.writeUInt32LE(0x02014b50)
  local.copy(central, 6, 4)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(46 + path.length, 12)
  end.writeUInt32LE(30 + path.length + body.length, 16)
  const file = join(src, 'pack.zip')
  writeFileSync(file, Buffer.concat([local, path, body, central, path, end]))
  return file
}
it('ZIP 允许一层外目录，拒绝穿越和脚本且失败不留半包', async () => {
  const m = store.mods
  for (const path of ['../mod.json', 'script.js']) await expect(m.install(zip(path), true)).rejects.toThrow()
  expect(existsSync(join(m.root, 'mod.json'))).toBe(false)
  expect(await m.install(zip('demo/mod.json'), true)).toBe(meta.id)
  m.change(meta.id, 'disable')
  await m.install(zip('demo/mod.json'), { zip: true, replace: true })
  expect(m.info[0]).toMatchObject({ id: meta.id, enabled: false })
})

async function garden() {
  data('mod.json', {
    ...meta,
    maps: ['garden.json'],
    mapPatches: ['gate.json', 'gate.json', 'bad.json'],
    objects: ['device.json'],
  })
  data('device.json', {
    id: 'device',
    name: '留言灯',
    behaviors: [
      { type: 'toggle' },
      { type: 'inspect_fx', actionLabel: '听风', bubbles: ['沙沙'] },
      { type: 'read', texts: ['你好'] },
      { type: 'write_note' },
      { type: 'portal', targetMapId: 'living_room', targetX: 11, targetY: 10 },
    ],
  })
  data('garden.json', {
    id: 'garden',
    name: '花园',
    indoor: false,
    summary: '有一盏灯',
    width: 10,
    height: 10,
    entry: { x: 1, y: 5 },
    props: [
      { id: 'lamp', templateId: 'device', x: 3, y: 5 },
      {
        id: 'seat',
        name: '秋千',
        x: 3,
        y: 6,
        w: 2,
        behaviors: [
          {
            type: 'sit',
            seats: [
              { dx: 0, dy: 0 },
              { dx: 1, dy: 0 },
            ],
          },
        ],
      },
    ],
    exits: [{ x: 0, y: 5, to: { mapId: 'courtyard', x: 22, y: 8 }, face: 'left' }],
  })
  data('gate.json', {
    mapId: 'courtyard',
    exits: [{ x: 23, y: 8, to: { mapId: 'garden', x: 1, y: 5 }, face: 'right', label: '花园入口' }],
  })
  data('bad.json', { mapId: 'garden', props: [{ id: 'other', name: '挡路', x: 3, y: 5 }] })
  await store.mods.install(src)
  return store.open({ name: '园子', members: presets.map((p) => p.id) })
}
it('增量加门、回滚冲突补丁、四区行走，静态图不含其他房间住户', async () => {
  const save = await garden()
  try {
    const w = save.world,
      a = w.actor(presets[0].id)
    expect(store.mods.info[0].warnings.filter((x) => x.includes('跳过'))).toHaveLength(2)
    const to = { mapId: 'garden', x: 2, y: 5 }
    expect([...new Set(route(a, to, w.rooms).map((p) => p.mapId))]).toEqual([
      'study_room',
      'living_room',
      'courtyard',
      'garden',
    ])
    const tools = new GameToolExecutor(save, a.id, new AbortController().signal, 50)
    const graph = await tools.execute('world_get_map_graph', {})
    expect(graph).toMatchObject({
      current_map: 'study_room',
      rooms: expect.arrayContaining([{ map_id: 'garden', name: '花园', indoor: false, summary: '有一盏灯' }]),
      edges: expect.arrayContaining([{ from: 'courtyard', to: 'garden', gate_label: '花园入口' }]),
    })
    for (const actor of w.state.actors) expect(JSON.stringify(graph)).not.toContain(actor.id)
    await expect(tools.execute('world_get_map_graph', { x: 2 })).rejects.toThrow()
    w.execute(a.id, { type: 'goto', ...to })
    for (let i = 0; i < 600; i++) w.tick()
    expect(a).toMatchObject(to)
    const use = (action: string, text?: string) =>
      tools.execute('world_interact', { target_entity_id: 'lamp', action, text })
    expect(await use('inspect_fx')).toMatchObject({ text: '沙沙' })
    await use('toggle')
    expect(w.state.objects.lamp.on).toBe(false)
    await use('write_note', '明天见')
    expect(await use('read')).toMatchObject({ text: expect.stringContaining('明天见') })
    await use('portal')
    expect(a.mapId).toBe('living_room')
  } finally {
    save.close()
  }
})

it('多人牵手顺序存档，座位不足原样保留，松开一人再全员同坐，停用后回客厅', async () => {
  const save = await garden(),
    id = save.id
  const [one, two] = presets.map((p) => p.id)
  const act = (action: Action, target: string) =>
    save.world.execute(HOST, { type: 'interact', action, target })
  for (const [i, member] of [HOST, one, two].entries())
    Object.assign(save.world.actor(member), { mapId: 'courtyard', x: 22, y: [8, 7, 9][i] })
  act('hold_hands', two)
  act('hold_hands', one)
  save.world.execute(HOST, { type: 'goto', mapId: 'garden', x: 2, y: 6 })
  for (let i = 0; i < 100; i++) save.world.tick()
  for (const member of [HOST, one, two]) expect(save.world.actor(member).mapId).toBe('garden')
  save.close()
  const again = store.open({ id }),
    w = again.world
  try {
    expect(w.actor(HOST).partners).toEqual([two, one])
    const sit = () => w.execute(HOST, { type: 'interact', action: 'sit', target: 'seat' })
    expect(sit).toThrow(/松手/)
    expect(w.actor(HOST).partners).toEqual([two, one])
    expect(w.state.objects.seat.seats).toEqual({})
    w.execute(HOST, { type: 'interact', action: 'release_hands', target: two })
    sit()
    expect(w.actor(two).seat).toBeUndefined()
    expect(w.actor(one).following).toBeUndefined()
    expect(new Set(Object.values(w.state.objects.seat.seats!)).size).toBe(2)
  } finally {
    again.close()
  }
  store.mods.change(meta.id, 'disable')
  const fallback = store.open({ id })
  try {
    expect(fallback.world.actor(HOST)).toMatchObject({ mapId: 'living_room' })
    expect(fallback.world.snapshot(HOST).banner).toContain('客厅')
    expect(fallback.world.actor(one).seat).toBeUndefined()
  } finally {
    fallback.close()
  }
})

it('整房背景和地砖独立识别，热重载移除背景后保留地砖；停用后回退内置绘制', async () => {
  data('mod.json', meta)
  mkdirSync(join(src, 'tiles'))
  for (const name of ['living_room', 'living_room_bg', 'bedroom_bg'])
    writeFileSync(join(src, 'tiles', name + '.png'), name)
  const m = store.mods
  const id = await m.install(src)
  const { living_room, bedroom, kitchen_dining } = m.registry.rooms
  expect(m.serve(living_room.backdropTexture!).data.toString()).toBe('living_room_bg')
  expect(m.serve(living_room.groundTexture!).data.toString()).toBe('living_room')
  expect(m.serve(bedroom.backdropTexture!).data.toString()).toBe('bedroom_bg')
  expect(bedroom.groundTexture).toBeUndefined()
  expect(kitchen_dining.backdropTexture).toBeUndefined()
  rmSync(join(m.root, id, 'tiles', 'living_room_bg.png'))
  m.reload()
  expect(m.registry.rooms.living_room.backdropTexture).toBeUndefined()
  expect(m.registry.rooms.living_room.groundTexture).toBeDefined()
  m.change(id, 'disable')
  expect(m.registry.rooms.living_room.groundTexture).toBeUndefined()
  expect(m.registry.rooms.bedroom.backdropTexture).toBeUndefined()
  expect(() => m.serve(bedroom.backdropTexture!)).toThrow()
})

function qwenPack(version: string) {
  data('mod.json', { ...meta, version, skins: ['skin.json'] })
  data('skin.json', { ...costume, skinId: 'ai_qwen' })
  for (const name of ['walk', 'idle']) writeFileSync(join(src, name + '.png'), version)
}

it('同 ID 替换不与旧皮肤冲突，取消不变，更新保留启用或停用状态', async () => {
  const m = store.mods
  qwenPack('1')
  const id = await m.install(src)
  const version = () => m.serve(m.registry.skins.ai_qwen.states.idle.sheet).data.toString()
  const url = m.registry.skins.ai_qwen.states.idle.sheet
  qwenPack('2')
  await expect(m.install(src)).rejects.toThrow('同名')
  const cancel = vi.fn(async () => false)
  await m.install(src, { confirmReplace: cancel })
  expect(cancel).toHaveBeenCalledWith(id, meta.name)
  expect(version()).toBe('1')
  await m.install(src, { replace: true })
  expect(m.registry.skins.ai_qwen.states.idle.sheet).not.toBe(url)
  expect(version()).toBe('2')
  expect(m.info[0].enabled).toBe(true)
  m.change(id, 'disable')
  qwenPack('3')
  await m.install(src, { confirmReplace: async () => true })
  const reopened = new Store(await SQL, root, () => new Uint8Array()).mods
  expect(reopened.info[0]).toMatchObject({ enabled: false, manifest: { version: '3' } })
  expect(reopened.registry.skins.ai_qwen).toBeUndefined()
  reopened.change(id, 'enable')
  expect(reopened.serve(reopened.registry.skins.ai_qwen.states.idle.sheet).data.toString()).toBe('3')
})

it('同名包在校验或替换后重载失败均可继续使用旧版', async () => {
  const m = store.mods
  qwenPack('1')
  await m.install(src)
  qwenPack('2')
  rmSync(join(src, 'idle.png'))
  await expect(m.install(src, { replace: true })).rejects.toThrow()
  expect(m.serve(m.registry.skins.ai_qwen.states.idle.sheet).data.toString()).toBe('1')
  qwenPack('2')
  const reload = vi.spyOn(m, 'reload').mockImplementationOnce(() => {
    throw Error('重载中断')
  })
  await expect(m.install(src, { replace: true })).rejects.toThrow('重载中断')
  reload.mockRestore()
  expect(m.info[0]).toMatchObject({ enabled: true, manifest: { version: '1' } })
  expect(m.serve(m.registry.skins.ai_qwen.states.idle.sheet).data.toString()).toBe('1')
  expect(new Store(await SQL, root, () => new Uint8Array()).mods.info[0].manifest?.version).toBe('1')
})

it('自建千问旧档可在线换肤及同步模板配色，保留记忆和会话，重绑可选择保留外观', async () => {
  const id = 'custom_qwen',
    qwen = presets[3]
  expect(store.templates().map((t) => t.id)).toEqual(presets.map((t) => t.id))
  store.change({ type: 'deleteTemplate', id: qwen.id })
  const custom = { ...qwen, id, name: '我家的千问', skinId: 'guest', hair: '#456789' }
  store.change({ type: 'template', data: custom })
  const old = store.open({ name: '旧存档', members: [id] })
  const session = old.memory.session(id)
  old.memory.notebook(id, { op: 'replace', content: '明天泡茶' })
  old.memory.diary(id, { op: 'add', title: '心情', content: '晴天', tags: [] }, 1)
  old.close()

  const db = new Store(await SQL, root, () => new Uint8Array())
  expect(db.templates().filter((t) => t.provider === 'qwen')).toEqual([expect.objectContaining(custom)])
  qwenPack('1')
  await db.mods.install(src)
  db.change({ type: 'template', data: { ...qwen, id } })
  const save = db.open({ id: old.id })
  const actor = save.world.actor(id)
  expect(actor).toMatchObject({ skinId: 'guest', name: custom.name })
  const mock = { bind: async () => {}, run: async () => ({ text: 'ok' }) }
  const rt = new AgentRuntime(save, db, root, mock, undefined, mock)
  try {
    await rt.control({ op: 'online', id })
    await expect(rt.control({ op: 'skin', id, skinId: 'not_installed' })).rejects.toThrow()
    await rt.control({ op: 'skin', id, skinId: 'ai_qwen' })
    expect(actor).toMatchObject({ skinId: 'ai_qwen', hair: custom.hair })
    expect(save.world.snapshot(HOST).roster.find((a) => a.id === id)?.skinId).toBe('ai_qwen')
    expect(db.library().saves[0].members[0].skinId).toBe('ai_qwen')
    await rt.control({ op: 'skin', id, skinId: 'guest' })
    await rt.control({ op: 'syncAppearance', id })
    expect(actor).toMatchObject({
      name: custom.name,
      skinId: 'ai_qwen',
      hair: qwen.hair,
      clothes: qwen.clothes,
      accent: qwen.accent,
    })
    expect(rt.snapshot().agents[0].online).toBe(true)
    expect(save.memory.session(id).sessionId).toBe(session.sessionId)
  } finally {
    rt.dispose()
    save.close()
  }
  const reopened = db.open({ id: old.id })
  const next = new AgentRuntime(reopened, db, root, mock, undefined, mock)
  try {
    expect(reopened.world.actor(id)).toMatchObject({ skinId: 'ai_qwen', hair: qwen.hair })
    expect(reopened.memory.session(id).sessionId).toBe(session.sessionId)
    expect(reopened.memory.notebook(id)).toBe('明天泡茶')
    expect(reopened.memory.diary(id, { op: 'list' })[0].title).toBe('心情')
    await next.control({ op: 'rebind', id, templateId: presets[0].id, syncAppearance: false })
    expect(reopened.world.actor(id)).toMatchObject({ skinId: 'ai_qwen', hair: qwen.hair })
    expect(reopened.memory.session(id).templateId).toBe(presets[0].id)
  } finally {
    next.dispose()
    reopened.close()
  }
})

it('Mod 道具定义、同名图标、复合来源与表面；停用保留背包和桌面纪念品，启用恢复', async () => {
  const item = 'item_wind_chime'
  for (const dir of ['items', 'objects', 'tiles']) mkdirSync(join(src, dir))
  data('mod.json', {
    ...meta,
    renderMode: 'smooth',
    items: ['items/garden.json'],
    objects: ['objects/stand.json'],
    mapPatches: ['stand.json'],
  })
  data('items/garden.json', [
    {
      id: item,
      name: '玻璃风铃',
      category: 'gift',
      maxStack: 6,
      stackable: false,
      renderMode: 'pixel',
      useBubbles: ['叮咚～'],
    },
    { id: 'item_seed', name: '花籽', category: 'misc', maxStack: 2, placeable: false, giftable: false },
  ])
  for (const name of [item, 'item_latte']) writeFileSync(join(src, 'tiles', name + '.png'), name)
  data('objects/stand.json', {
    id: 'kiosk',
    name: '小摊',
    behaviors: [
      { type: 'surface', capacity: 2 },
      {
        type: 'item_source',
        items: [
          { itemId: item, initial: 3, max: 3, restockMinutes: 1 },
          { itemId: 'item_seed', initial: 1, max: 2, restockMinutes: 2 },
        ],
      },
    ],
  })
  data('stand.json', {
    mapId: 'living_room',
    props: [{ id: 'obj_stand', templateId: 'kiosk', x: 12, y: 10 }],
  })
  const m = store.mods
  await m.install(src)
  expect(m.registry.items[item]).toMatchObject({ name: '玻璃风铃', maxStack: 1, renderMode: 'pixel' })
  expect(m.registry.catalog().items.item_latte.renderMode).toBe('smooth')
  for (const name of [item, 'item_latte'])
    expect(m.serve(m.registry.items[name].icon!).data.toString()).toBe(name)
  const save = store.open({ name: '风铃', members: [presets[0].id] })
  const w = save.world
  const target = 'obj_stand'
  const take = { type: 'interact', target, action: 'take_item', item_id: item } as const
  const place = { type: 'interact', target, action: 'place_item', item_id: item } as const
  expect(w.nearby(w.actor(HOST)).find((v) => v.id === target)).toMatchObject({
    actions: ['take_item', 'place_item'],
    surface_free: 2,
    available_items: [
      { item_id: item, count: 3 },
      { item_id: 'item_seed', count: 1 },
    ],
  })
  w.execute(HOST, { ...take, count: 3 })
  expect(w.inventory.slots(HOST)).toHaveLength(3)
  w.execute(HOST, place)
  w.execute(HOST, { ...take, item_id: 'item_seed' })
  expect(() => w.execute(HOST, { ...place, item_id: 'item_seed' })).toThrow('摆放')
  expect(() => w.inventory.give(HOST, presets[0].id, 'item_seed')).toThrow('赠送')
  w.state.tick = 1200
  w.supplies.refill()
  expect(w.state.objects[target].stock).toEqual({ [item]: 1, item_seed: 0 })
  w.state.tick = 2400
  w.supplies.refill()
  expect(w.state.objects[target].stock).toEqual({ [item]: 2, item_seed: 1 })
  Object.assign(w.actor(HOST), { x: 10, y: 9 })
  w.execute(HOST, { ...place, target: 'obj_living_table' })
  save.close()
  m.change(meta.id, 'disable')
  expect(m.registry.items.item_latte.icon).toBeUndefined()
  const off = store.open({ id: save.id })
  const list = off.world.inventory.list(HOST)
  expect(list.items[0]).toMatchObject({
    name: '未知纪念品',
    item_id: item,
    missing: true,
    consumable: false,
    placeable: false,
    giftable: false,
  })
  const offer = off.world.snapshot(HOST).near.find((v) => v.id === 'obj_living_table')!.available_items!
  expect(offer[0]).toEqual({ item_id: item, name: '未知纪念品', source: 'surface', count: 1 })
  expect(() => off.world.useItem(HOST, item)).toThrow('未启用')
  off.world.execute(HOST, { ...take, target: 'obj_living_table' })
  expect(
    off.world.inventory
      .slots(HOST)
      .filter((s) => s.itemId === item)
      .map((s) => s.count),
  ).toEqual([1, 1])
  off.world.execute(HOST, { type: 'inventory', op: 'drop', item_id: item })
  off.close()
  m.change(meta.id, 'enable')
  const on = store.open({ id: save.id })
  expect(on.world.useItem(HOST, item)).toMatchObject({ remaining: 1, bubble: '叮咚～', consumed: false })
  expect(on.world.state.objects[target].surface).toMatchObject([{ itemId: item, count: 1 }])
  on.close()
})
it('仅放 tiles/<item_id>.png 也可换肤，冲突或越界道具声明不污染注册表', async () => {
  const m = store.mods
  mkdirSync(join(src, 'tiles'))
  writeFileSync(join(src, 'tiles', 'item_cookie.png'), 'cookie')
  data('mod.json', { ...meta, renderMode: 'pixel' })
  await m.install(src)
  expect(m.registry.items.item_cookie.icon).toContain('tiles/item_cookie.png')
  expect(m.registry.items.item_cookie.renderMode).toBe('pixel')
  mkdirSync(join(src, 'items'))
  data('mod.json', { ...meta, id: 'Broken', items: ['items/new.json'] })
  const good = { id: 'item_mercury', category: 'misc', name: '银色徽章' }
  for (const invalid of [
    { ...good, icon: '../tiles/1.png' },
    { ...good, id: 'item_latte' },
    { ...good, maxStack: 0 },
    { ...good, script: 'script.js' },
    [good, { ...good, id: 'item_cookie' }],
  ]) {
    data('items/new.json', invalid)
    await expect(m.install(src)).rejects.toThrow('道具')
    expect(m.registry.items.item_mercury).toBeUndefined()
  }
  data('items/new.json', good)
  data('mod.json', { ...meta, id: 'Broken', items: ['items/new.json'], objects: ['bad.json'] })
  for (const behavior of [
    { type: 'surface', capacity: 7 },
    { type: 'item_source', items: [{ itemId: 'unknown', initial: 1, max: 1, restockMinutes: 2 }] },
    { type: 'item_source', items: [{ itemId: good.id, initial: 2, max: 1, restockMinutes: 2 }] },
    {
      type: 'item_source',
      items: [{ itemId: good.id, initial: 1, max: 1, restockMinutes: 2, requireOn: true }],
    },
  ]) {
    data('bad.json', { id: 'stall', name: '物品架', behaviors: [behavior] })
    await expect(m.install(src)).rejects.toThrow()
    expect(m.registry.items.item_mercury).toBeUndefined()
  }
})

it('道具包晚于纯贴图包加载时仍解析图标，热重载更新 URL，停用只移除覆盖', async () => {
  const m = store.mods
  mkdirSync(join(src, 'tiles'))
  writeFileSync(join(src, 'tiles', 'item_peach.png'), 'peach')
  data('mod.json', { ...meta, id: 'A_Art', renderMode: 'pixel' })
  await m.install(src)
  const pack = join(root, 'fruit')
  mkdirSync(join(pack, 'items'), { recursive: true })
  writeFileSync(
    join(pack, 'mod.json'),
    JSON.stringify({ ...meta, id: 'B_Fruit', items: ['items/peach.json'] }),
  )
  writeFileSync(
    join(pack, 'items', 'peach.json'),
    JSON.stringify({ id: 'item_peach', name: '桃子', category: 'food', consumable: true }),
  )
  await m.install(pack)
  const item = m.registry.items.item_peach
  expect(item.renderMode).toBe('pixel')
  expect(m.serve(item.icon!).data.toString()).toBe('peach')
  m.reload()
  expect(m.registry.items.item_peach.icon).not.toBe(item.icon)
  m.change('A_Art', 'disable')
  expect(m.registry.items.item_peach.name).toBe('桃子')
  expect(m.registry.items.item_peach.icon).toBeUndefined()
})

it('守卫战复用 0.5.0 卧室入口和五个 0.6.0 可选贴图槽，卸载或缺图按槽回退，副本不注册到连通图', async () => {
  const slots = [
    'inst_star_defense_bg',
    'obj_game_console',
    'enemy_mob',
    'enemy_elite',
    'enemy_boss',
  ] as const
  const m = store.mods
  data('mod.json', meta)
  mkdirSync(join(src, 'tiles'))
  for (const k of ['obj_bed_console', ...slots]) writeFileSync(join(src, 'tiles', k + '.png'), k)
  const id = await m.install(src)
  const consoleTexture = () => m.registry.rooms.bedroom.props.find((p) => p.id === 'obj_bed_console')!.texture
  expect(consoleTexture()).toContain('tiles/obj_bed_console.png')
  expect(m.registry.graph('bedroom').rooms.map((r) => r.map_id)).not.toContain('inst_star_defense')
  for (const k of slots) {
    const file = m.registry.catalog().defenseArt?.[k]
    expect(file).toContain('tiles/' + k + '.png')
    expect(m.serve(file!).data.toString()).toBe(k)
  }
  rmSync(join(m.root, id, 'tiles', 'enemy_elite.png'))
  m.reload()
  expect(m.registry.defenseArt.enemy_elite).toBeUndefined()
  expect(m.registry.defenseArt.enemy_boss).toContain('tiles/enemy_boss.png')
  m.change(id, 'disable')
  expect(m.registry.defenseArt).toEqual({})
  expect(consoleTexture()).toBeUndefined()
})
