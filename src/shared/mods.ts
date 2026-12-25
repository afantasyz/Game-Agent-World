import { z } from 'zod'
import type { ItemDefinition } from './items'
import type { Room } from './model'
export const identifier = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s), '保留标识')
const label = z.string().trim().min(1).max(160)
const path = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (p) =>
      p
        .split('/')
        .every(
          (part) =>
            part &&
            part !== '.' &&
            part !== '..' &&
            !part.toLowerCase().endsWith('.asar') &&
            !/[<>:"\\|?*%#\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
        ),
    '路径须为安全的包内相对路径',
  )
export const relativePath = path
export const picture = path.refine((p) => /\.(png|jpe?g|webp)$/i.test(p), '请指定 PNG、WebP 或 JPEG')
const lists = z
  .array(path.refine((p) => p.endsWith('.json')))
  .max(256)
  .default([])
export const backdropPath = (mapId: string) => 'tiles/' + mapId + '_bg.png'
// The two southern lanterns have independent switches but share the art.
export function tileAlias(id: string) {
  if (id === 'obj_yard_lantern_sw') return 'obj_yard_lantern_w'
  if (id === 'obj_yard_lantern_se') return 'obj_yard_lantern_e'
}
export const renderMode = z.enum(['pixel', 'smooth'])
const credit = z.strictObject({
  author: label,
  source: z.string().max(2048).optional(),
  license: label,
  note: z.string().max(2000).optional(),
})
export const manifest = z.strictObject({
  id: identifier,
  name: label,
  version: label,
  author: label,
  license: label,
  sourceUrl: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional(),
  description: z.string().max(2000).optional(),
  renderMode: renderMode.optional(),
  maps: lists,
  mapPatches: lists,
  skins: lists,
  objects: lists,
  items: lists,
  credits: z
    .array(credit.extend({ target: label }))
    .max(1000)
    .default([]),
})
const slot = z.strictObject({
  sheet: picture,
  frameW: z.int().min(1).max(2048),
  frameH: z.int().min(1).max(2048),
  frames: z.int().min(1).max(512),
  fps: z.number().positive().max(120),
  facing: z.enum(['left', 'right']).optional(),
})
const fraction = z.number().min(0).max(1)
export const skin = z.strictObject({
  skinId: identifier,
  renderMode: renderMode.optional(),
  displayHeightTiles: z.number().min(0.5).max(5).default(1.75),
  anchor: z.strictObject({ x: fraction, y: fraction }).default({ x: 0.5, y: 0.94 }),
  portrait: picture.optional(),
  states: z.strictObject({
    idle: slot,
    walk_side: slot,
    walk_down: slot.optional(),
    walk_up: slot.optional(),
    sit: slot.optional(),
    read: slot.optional(),
    sleep: slot.optional(),
    jump: slot.optional(),
    happy: slot.optional(),
    thinking: slot.optional(),
    surprised: slot.optional(),
    hold_hand: slot.optional(),
  }),
  credits: credit.optional(),
})
export type Manifest = z.infer<typeof manifest>
export type Skin = z.infer<typeof skin>
export type Slot = keyof Skin['states']
export type Mode = z.infer<typeof renderMode>
export function resolveSkin(s: Skin, asset: (name: string) => string, mode: Mode = 'smooth') {
  for (const state of Object.values(s.states)) if (state) state.sheet = asset(state.sheet)
  if (s.portrait) s.portrait = asset(s.portrait)
  s.renderMode ??= mode
  return s
}
export function animation(s: Skin, state: Slot, left = false) {
  const frame = s.states[state] ?? s.states.idle
  return { frame, flip: state === 'walk_side' && left !== (frame.facing === 'left') }
}
export type ModInfo = {
  id: string
  enabled: boolean
  manifest?: Manifest
  warnings: string[]
  error?: string
}
export type Catalog = {
  gomokuArt?: Partial<Record<'inst_gomoku_bg' | 'obj_study_gomoku', string>>
  defenseArt?: import('./defense').DefenseArt
  rooms: Record<string, Room>
  skins: Record<string, Skin>
  items: Record<string, ItemDefinition>
}
export type ModAction =
  { op: 'folder' | 'zip' | 'open' | 'reload' } | { op: 'enable' | 'disable' | 'delete'; id: string }
