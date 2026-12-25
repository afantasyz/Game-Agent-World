import { defenseSlots, type DefenseArt } from '../../shared/defense'
import { backdropPath, resolveSkin, skin, tileAlias, type Catalog } from '../../shared/mods'

// Build-time input only: Vite emits URL references, not decoded pixels. No
// runtime directory scan, Mod registration or second copy in the user's saves.
const root = '/art-work/v2-chibi/packs/chibi-star-cabin/'
const images = import.meta.glob<string>(
  [
    '/art-work/v2-chibi/packs/chibi-star-cabin/tiles/*.png',
    '/art-work/v2-chibi/packs/chibi-star-cabin/skins/*/*.png',
  ],
  { eager: true, query: '?url', import: 'default' },
)
const descriptors = import.meta.glob('/art-work/v2-chibi/packs/chibi-star-cabin/skins/*/skin.json', {
  eager: true,
  import: 'default',
})
const residents: Catalog['skins'] = {}
for (const [path, raw] of Object.entries(descriptors)) {
  const result = skin.safeParse(raw)
  if (!result.success) continue
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  residents[result.data.skinId] = resolveSkin(result.data, (name) => images[folder + name])
}
const tile = (name: string) => images[root + 'tiles/' + name + '.png']

// Each IPC catalog is a fresh renderer-owned copy. Explicit add-on art
// takes precedence, including a ground-only replacement for a painted room.
export function applyBuiltinArt(catalog: Catalog) {
  for (const [id, room] of Object.entries(catalog.rooms)) {
    if (!room.groundTexture && !room.backdropTexture) room.backdropTexture = images[root + backdropPath(id)]
    for (const prop of room.props) {
      if (prop.texture) continue
      const alias = tileAlias(prop.id)
      const texture = tile(prop.id) ?? (alias && tile(alias))
      if (!texture) continue
      prop.texture = texture
      prop.offTexture ??= tile(prop.id + '_off') ?? (alias && tile(alias + '_off'))
      prop.renderMode = 'smooth'
    }
  }
  for (const item of Object.values(catalog.items)) {
    if (item.icon || !tile(item.id)) continue
    item.icon = tile(item.id)
    item.renderMode = 'smooth'
  }
  catalog.skins = { ...residents, ...catalog.skins }
  const defense: DefenseArt = (catalog.defenseArt ??= {})
  for (const slot of defenseSlots) defense[slot] ??= tile(slot)
}
