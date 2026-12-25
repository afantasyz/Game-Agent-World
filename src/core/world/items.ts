import { z } from 'zod'
import { builtinItems } from '../../assets/items'
import { unknownItem, type ItemDefinition } from '../../shared/items'
import { identifier, picture, renderMode, type Mode } from '../../shared/mods'
import type { Pack } from './registry'

const definition = z.strictObject({
  id: identifier,
  name: z.string().trim().min(1).max(64),
  category: identifier,
  stackable: z.boolean().default(true),
  maxStack: z.int().min(1).max(999).default(1),
  consumable: z.boolean().default(false),
  placeable: z.boolean().default(true),
  giftable: z.boolean().default(true),
  description: z.string().trim().max(500).default(''),
  useBubbles: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
  icon: picture.optional(),
  renderMode: renderMode.optional(),
})

export class ItemRegistry {
  readonly definitions: Record<string, ItemDefinition>
  // A tiles-only pack can sort before the pack which introduces the item.
  // Only resolved URLs, never the resolver functions, reach the renderer.
  private overlays: { find: Pack['optional']; mode: Mode }[] = []
  constructor(previous?: ItemRegistry) {
    if (previous) this.overlays = previous.overlays.slice()
    this.definitions = structuredClone(
      previous?.definitions ?? Object.fromEntries(builtinItems.map((v) => [v.id, v])),
    )
  }
  has(id: string) {
    return Object.hasOwn(this.definitions, id)
  }
  get(id: string) {
    return this.has(id) ? this.definitions[id] : unknownItem(id)
  }
  apply(pack: Pack) {
    const mode = pack.manifest.renderMode ?? 'smooth'
    for (const def of Object.values(this.definitions)) {
      const image = pack.optional('tiles/' + def.id + '.png')
      if (image) {
        def.icon = image
        def.renderMode = mode
      }
    }
    for (const file of pack.manifest.items) {
      if (!file.startsWith('items/')) throw Error('道具定义应位于 items/ 目录：' + file)
      const raw = pack.read(file)
      const parsed = z
        .array(definition)
        .min(1)
        .max(256)
        .safeParse(Array.isArray(raw) ? raw : [raw])
      if (!parsed.success) throw Error(file + '：道具定义无效 ' + parsed.error.issues[0].path.join('.'))
      for (const def of parsed.data) {
        if (this.has(def.id)) throw Error('道具 ID 冲突：' + def.id)
        if (!def.stackable) def.maxStack = 1
        const filename = 'tiles/' + def.id + '.png'
        def.icon = pack.optional(filename) ?? (def.icon && pack.optional(def.icon))
        def.renderMode ??= mode
        if (!def.icon) {
          for (const layer of this.overlays) {
            const image = layer.find(filename)
            if (!image) continue
            def.icon = image
            def.renderMode = layer.mode
            break
          }
        }
        this.definitions[def.id] = def
      }
    }
    this.overlays.unshift({ find: pack.optional, mode })
  }
}
