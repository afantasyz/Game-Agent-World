import { builtinItems } from '../../assets/items'
import { unknownItem } from '../../shared/items'
import { rooms as base } from '../../assets/home'
import type { Catalog } from '../../shared/mods'
import { ARENA, arena, type DefenseArt } from '../../shared/defense'
import { GOMOKU, gomokuRoom } from '../../shared/gomoku'
import { applyBuiltinArt } from './builtinArt'

// Replaced only at the menu / save boundary, never during a render tick.
export let rooms = base
export let defenseArt: DefenseArt = {}
export let gomokuArt: NonNullable<Catalog['gomokuArt']> = {}
export const roomInfo = (id: string) => (id === ARENA ? arena : id === GOMOKU ? gomokuRoom : rooms[id])
export let zones = Object.keys(rooms)
export let skins: Catalog['skins'] = {}
export let items: Catalog['items'] = Object.fromEntries(builtinItems.map((v) => [v.id, v]))
export function itemInfo(id: string) {
  return Object.hasOwn(items, id) ? items[id] : unknownItem(id)
}
export function installCatalog(catalog: Catalog) {
  applyBuiltinArt(catalog)
  defenseArt = catalog.defenseArt ?? {}
  gomokuArt = catalog.gomokuArt ?? {}
  rooms = catalog.rooms
  zones = Object.keys(rooms)
  skins = catalog.skins
  items = catalog.items
}
