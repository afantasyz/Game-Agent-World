import type { Mode } from './mods'

export const bagSize = 12
export type ItemDefinition = {
  id: string
  name: string
  category: string
  stackable: boolean
  maxStack: number
  consumable: boolean
  placeable: boolean
  giftable: boolean
  description: string
  useBubbles: string[]
  icon?: string
  renderMode?: Mode
  missing?: boolean
}
export type ItemSource = {
  itemId: string
  initial: number
  max: number
  restockMinutes?: number
  requireOn?: boolean
}
export type ItemSlot = { slot: number; itemId: string; count: number }
export type SurfaceSlot = ItemSlot & { placedBy: string; placedAt: number }
export type Availability = {
  available_items?: { item_id: string; name: string; count: number; source: 'surface' | 'stock' }[]
  surface_free?: number
  storage_items?: { slot: number; item_id: string; name: string; count: number }[]
  storage_free?: number
}
export function unknownItem(id: string): ItemDefinition {
  return {
    id,
    name: '未知纪念品',
    category: 'misc',
    // Do not merge souvenirs while their original stack limits are unknown.
    stackable: false,
    maxStack: 1,
    missing: true,
    consumable: false,
    placeable: false,
    giftable: false,
    description: '原资源包未启用。重新启用后可恢复，也可以丢弃。',
    useBubbles: [],
  }
}
