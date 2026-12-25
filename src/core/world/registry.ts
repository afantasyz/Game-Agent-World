import { ItemRegistry } from './items'
import { z } from 'zod'
import { rooms as builtin } from '../../assets/home'
import {
  backdropPath,
  identifier as id,
  picture,
  renderMode,
  resolveSkin,
  skin,
  tileAlias,
  type Manifest,
  type Skin,
  type Catalog,
} from '../../shared/mods'
import type { Point, Prop } from '../../shared/model'
import { edge, floor } from './path'
import { pond } from '../minigames/fishing'
import { defenseSlots, GAME_CONSOLE, type DefenseArt } from '../../shared/defense'
import { GOMOKU_BOARD, GOMOKU_TABLE } from '../../shared/gomoku'

const coord = z.int().min(0).max(255)
const xy = { x: coord, y: coord }
const title = z.string().trim().min(1).max(80)
const facing = z.enum(['down', 'up', 'left', 'right'])
const texts = z.array(z.string().trim().min(1).max(2000)).min(1).max(100)
const supply = z
  .strictObject({
    itemId: id,
    initial: z.int().min(0).max(999),
    max: z.int().min(1).max(999),
    restockMinutes: z.int().min(1).max(1440),
    requireOn: z.boolean().optional(),
  })
  .refine((v) => v.initial <= v.max, '初始库存超过上限')
const behavior = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('item_source'), items: z.array(supply).min(1).max(32) }),
  z.strictObject({ type: z.literal('surface'), capacity: z.int().min(1).max(6) }),
  z.strictObject({
    type: z.literal('sit'),
    seats: z
      .array(z.strictObject({ dx: coord, dy: coord, facing: facing.optional() }))
      .min(1)
      .max(33),
  }),
  z.strictObject({ type: z.literal('read'), title: title.optional(), texts }),
  z.strictObject({
    type: z.literal('write_note'),
    maxNotes: z.int().positive().max(500).default(50),
    promptPlaceholder: title.optional(),
  }),
  z.strictObject({
    type: z.literal('toggle'),
    onTexture: picture.optional(),
    offTexture: picture.optional(),
    lightRadius: z.number().min(0).max(20).default(0),
    lightColor: z
      .string()
      .regex(/^#[\da-f]{6}$/i)
      .default('#ffd166'),
  }),
  z.strictObject({
    type: z.literal('inspect_fx'),
    actionLabel: title.optional(),
    bubbles: texts,
    recordEvent: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal('portal'),
    targetMapId: id,
    targetX: coord,
    targetY: coord,
    facing: facing.default('down'),
  }),
  z.strictObject({ type: z.literal('minigame'), gameId: z.literal(pond.id), actionLabel: title.optional() }),
])
const size = z.int().min(1).max(64).default(1)
const template = z.strictObject({
  id,
  name: title,
  w: size,
  h: size,
  texture: picture.optional(),
  renderMode: renderMode.optional(),
  behaviors: z.array(behavior).max(9).default([]),
})
const placement = z.union([template.extend(xy), z.strictObject({ id, templateId: id, ...xy })])
const gate = z.strictObject({
  ...xy,
  to: z.strictObject({ mapId: id, ...xy }),
  face: facing,
  label: title.optional(),
})
const additions = {
  props: z.array(placement).max(256).default([]),
  exits: z.array(gate).max(100).default([]),
  groundTexture: picture.optional(),
  renderMode: renderMode.optional(),
}
const dimension = z.int().min(4).max(100)
const map = z.strictObject({
  id,
  name: title,
  summary: z.string().max(500),
  indoor: z.boolean(),
  entry: z.strictObject(xy),
  width: dimension,
  height: dimension,
  ...additions,
})
const patch = z.strictObject({ mapId: id, ...additions })
type Template = z.infer<typeof template>
export type Pack = {
  manifest: Manifest
  read: (file: string) => unknown
  asset: (file: string) => string
  optional: (file: string) => string | undefined
}
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
function prop(t: Template, p: Point, pack: Pack, items: ItemRegistry) {
  const o: Prop = {
    id: t.id,
    name: t.name,
    x: p.x,
    y: p.y,
    w: t.w,
    h: t.h,
    kind: 'custom',
    actions: [],
    labels: {},
    texture: t.texture && pack.asset(t.texture),
    renderMode: t.renderMode ?? pack.manifest.renderMode ?? 'smooth',
  }
  const capabilities = new Set(t.behaviors.map((b) => b.type))
  if (capabilities.size !== t.behaviors.length) throw Error('物品能力重复：' + o.id)
  for (const b of t.behaviors) {
    if (b.type === 'item_source') {
      if (new Set(b.items.map((i) => i.itemId)).size !== b.items.length) throw Error('重复道具来源：' + o.id)
      for (const item of b.items) {
        if (!items.has(item.itemId)) throw Error('未知道具：' + item.itemId)
        if (item.requireOn && !capabilities.has('toggle')) throw Error('开关补货源缺少 toggle：' + o.id)
      }
      o.itemSource = b.items
      continue
    }
    if (b.type === 'surface') {
      o.surfaceCapacity = b.capacity
      continue
    }
    o.actions.push(b.type)
    switch (b.type) {
      case 'sit':
        o.seats = b.seats.map(({ dx, dy, facing }) => ({ x: p.x + dx, y: p.y + dy, facing }))
        if (o.seats.some((q, i, seats) => edge(q, o) > 0 || seats.slice(0, i).some((s) => same(q, s))))
          throw Error('座位越界或重复：' + o.id)
        break
      case 'read':
        o.title = b.title
        o.text = b.texts
        break
      case 'write_note':
        o.maxNotes = b.maxNotes
        o.placeholder = b.promptPlaceholder
        break
      case 'toggle':
        if (b.onTexture) o.texture = pack.asset(b.onTexture)
        if (b.offTexture) o.offTexture = pack.asset(b.offTexture)
        o.lightRadius = b.lightRadius
        o.lightColor = b.lightColor
        break
      case 'inspect_fx':
        o.bubbles = b.bubbles
        o.recordEvent = b.recordEvent
        break
      case 'portal':
        o.portal = { mapId: b.targetMapId, x: b.targetX, y: b.targetY, facing: b.facing }
        break
      case 'minigame':
        o.gameId = b.gameId
        break
    }
    if ('actionLabel' in b && b.actionLabel) o.labels![b.type] = b.actionLabel
  }
  if (o.itemSource || o.surfaceCapacity) o.actions.push('take_item')
  if (o.surfaceCapacity) o.actions.push('place_item')
  return o
}
const err = (e: unknown) =>
  e instanceof z.ZodError
    ? e.issues
        .slice(0, 3)
        .map((v) => v.path.join('.') + ' ' + v.message)
        .join('；')
    : e instanceof Error
      ? e.message
      : '格式有误'
function parse<T>(pack: Pack, file: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(pack.read(file))
  } catch (e) {
    throw Error(file + '：' + err(e))
  }
}

export class WorldRegistry implements Catalog {
  defenseArt: DefenseArt = {}
  gomokuArt: NonNullable<Catalog['gomokuArt']> = {}
  rooms = structuredClone(builtin)
  skins: Record<string, Skin> = {}
  itemRegistry = new ItemRegistry()
  get items() {
    return this.itemRegistry.definitions
  }
  hasRoom(id: string) {
    return Object.hasOwn(this.rooms, id)
  }
  require(id: string) {
    if (!this.hasRoom(id)) throw Error('区域不存在或资源包未启用：' + id)
    return this.rooms[id]
  }
  catalog(): Catalog {
    return {
      rooms: this.rooms,
      skins: this.skins,
      items: this.items,
      defenseArt: this.defenseArt,
      gomokuArt: this.gomokuArt,
    }
  }
  graph(current: string) {
    const edges: { from: string; to: string; gate_label: string }[] = []
    const rooms = Object.entries(this.rooms).map(([map_id, r]) => {
      const add = (to: string, gate_label: string) => {
        if (!edges.some((e) => e.from === map_id && e.to === to && e.gate_label === gate_label))
          edges.push({ from: map_id, to, gate_label })
      }
      for (const g of r.exits)
        add(
          g.to.mapId,
          g.label ?? (g.x === 0 ? '西门' : g.y === 0 ? '北门' : g.x === r.width - 1 ? '东门' : '南门'),
        )
      for (const p of r.props) if (p.portal) add(p.portal.mapId, p.name)
      return { map_id, name: r.name, indoor: r.indoor, summary: r.summary }
    })
    return { current_map: current, rooms, edges }
  }
  private check() {
    const ids = new Set<string>([GAME_CONSOLE, GOMOKU_BOARD])
    for (const [k, r] of Object.entries(this.rooms)) {
      const free = (pt: Point) => floor(k, pt, this.rooms)
      if (!free(r.entry)) throw Error(k + ' 出生点越界或被占用')
      for (const [i, p] of r.props.entries()) {
        if (ids.has(p.id)) throw Error('物品 ID 冲突：' + p.id)
        ids.add(p.id)
        if (p.kind === 'custom') {
          if (p.x < 1 || p.y < 1 || p.x + p.w >= r.width || p.y + p.h >= r.height)
            throw Error('物品越界：' + p.id)
          if (
            r.props
              .slice(0, i)
              .some((q) => p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y)
          )
            throw Error('物品重叠：' + p.id)
          if (p.portal && (!this.hasRoom(p.portal.mapId) || !floor(p.portal.mapId, p.portal, this.rooms)))
            throw Error('传送目标不可用：' + p.id)
        }
      }
      for (const [i, g] of r.exits.entries()) {
        const x = g.x === 0 ? 1 : g.x === r.width - 1 ? r.width - 2 : g.x
        const y = g.y === 0 ? 1 : g.y === r.height - 1 ? r.height - 2 : g.y
        if (
          (x !== g.x) === (y !== g.y) ||
          !free({ x, y }) ||
          r.exits.slice(0, i).some((other) => same(g, other))
        )
          throw Error(k + ' 门洞重复、被阻挡或不在边界')
        if (!this.hasRoom(g.to.mapId) || !floor(g.to.mapId, g.to, this.rooms))
          throw Error(k + ' 门洞目标无效：' + g.to.mapId)
      }
    }
  }
  // Merge on a fresh copy. A broken pack never leaves half of its maps live.
  apply(pack: Pack) {
    const previous = this.catalog(),
      oldItems = this.itemRegistry
    this.itemRegistry = new ItemRegistry(oldItems)
    this.rooms = structuredClone(previous.rooms)
    this.skins = { ...previous.skins }
    this.defenseArt = { ...previous.defenseArt }
    this.gomokuArt = { ...previous.gomokuArt }
    try {
      return this.merge(pack)
    } catch (e) {
      this.itemRegistry = oldItems
      this.rooms = previous.rooms
      this.skins = previous.skins
      this.defenseArt = previous.defenseArt ?? {}
      this.gomokuArt = previous.gomokuArt ?? {}
      throw Error(err(e))
    }
  }
  private merge(pack: Pack) {
    const { manifest: m } = pack,
      warnings: string[] = []
    this.itemRegistry.apply(pack)
    const templates = new Map<string, Template>()
    for (const file of m.objects) {
      const t = parse(pack, file, template)
      if (templates.has(t.id)) throw Error('重复物品模板：' + t.id)
      prop(t, { x: 0, y: 0 }, pack, this.itemRegistry)
      templates.set(t.id, t)
    }
    const make = (p: z.infer<typeof placement>) => {
      const t = 'templateId' in p ? templates.get(p.templateId) : p
      if (!t) throw Error('未知物品模板：' + p.id)
      return prop({ ...t, id: p.id }, p, pack, this.itemRegistry)
    }
    for (const file of m.skins) {
      const s = parse(pack, file, skin)
      if (Object.hasOwn(this.skins, s.skinId)) throw Error('皮肤 ID 冲突：' + s.skinId)
      const base = file.slice(0, file.lastIndexOf('/') + 1)
      this.skins[s.skinId] = resolveSkin(s, (name) => pack.asset(base + name), m.renderMode)
    }
    for (const file of m.maps) {
      const r = parse(pack, file, map)
      if (r.id.startsWith('inst_')) throw Error('临时副本保留区域 ID：' + r.id)
      if (this.hasRoom(r.id)) throw Error('区域 ID 冲突：' + r.id)
      this.rooms[r.id] = {
        ...r,
        props: r.props.map(make),
        groundTexture: r.groundTexture && pack.asset(r.groundTexture),
        renderMode: r.renderMode ?? m.renderMode ?? 'smooth',
      }
    }
    this.check()
    for (const file of m.mapPatches) {
      let restore: (() => void) | undefined
      try {
        const data = parse(pack, file, patch)
        const old = this.hasRoom(data.mapId) ? this.rooms[data.mapId] : undefined
        if (!old) throw Error('目标区域不存在：' + data.mapId)
        restore = () => {
          this.rooms[data.mapId] = old
        }
        this.rooms[data.mapId] = {
          ...old,
          props: [...old.props, ...data.props.map(make)],
          exits: [...old.exits, ...data.exits],
          ...(data.groundTexture
            ? {
                groundTexture: pack.asset(data.groundTexture),
                renderMode: data.renderMode ?? m.renderMode ?? 'smooth',
              }
            : {}),
        }
        this.check()
      } catch (e) {
        restore?.()
        warnings.push(file + ' 已跳过：' + err(e))
      }
    }
    for (const [id, r] of Object.entries(this.rooms)) {
      const backdrop = pack.optional(backdropPath(id))
      if (backdrop) r.backdropTexture = backdrop
      const ground = pack.optional('tiles/' + id + '.png')
      if (ground) {
        r.groundTexture = ground
        r.renderMode = m.renderMode ?? 'smooth'
      }
      for (const o of r.props) {
        const alias = tileAlias(o.id)
        const texture =
          pack.optional('tiles/' + o.id + '.png') ?? (alias && pack.optional('tiles/' + alias + '.png'))
        if (texture) {
          o.texture = texture
          o.offTexture =
            pack.optional('tiles/' + o.id + '_off.png') ??
            (alias && pack.optional('tiles/' + alias + '_off.png'))
          o.renderMode = m.renderMode ?? 'smooth'
        }
      }
    }
    for (const slot of defenseSlots) {
      const asset = pack.optional('tiles/' + slot + '.png')
      if (asset) this.defenseArt[slot] = asset
    }
    for (const slot of [GOMOKU_TABLE, 'inst_gomoku_bg'] as const) {
      const asset = pack.optional('tiles/' + slot + '.png')
      if (asset) this.gomokuArt[slot] = asset
    }
    return warnings
  }
}
