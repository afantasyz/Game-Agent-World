import { ActionError } from '../actionError'
import type { Availability, ItemSource, ItemSlot, SurfaceSlot } from '../../shared/items'
import type { ObjectState, Prop, Room, State } from '../../shared/model'
import { InventoryStore, quantity, stacked, withdraw } from './inventory'
import type { ItemRegistry } from './items'

const minute = 20 * 60
type Timer = { state: ObjectState; sources: ItemSource[]; period: number; mapId: string; propId: string }
export type Restock = { mapId: string; propId: string; itemId: string }
type Offer = NonNullable<Availability['available_items']>[number]

export class FurnitureSupplies {
  onRestock?: (signal: Restock) => void
  private timers: Timer[] = []
  private next = Infinity
  constructor(
    private state: State,
    rooms: Record<string, Room>,
    private items: ItemRegistry,
    private bags: InventoryStore,
  ) {
    for (const [mapId, room] of Object.entries(rooms))
      for (const p of room.props) {
        const o = state.objects[p.id]
        if (p.surfaceCapacity) o.surface ??= []
        if (p.storageCapacity) o.storage ??= []
        if (!p.itemSource) continue
        const stock = (o.stock ??= {})
        for (const v of p.itemSource) stock[v.itemId] ??= v.initial
        const sources = p.itemSource.filter((v) => v.restockMinutes)
        if (!sources.length) continue
        o.lastRestockTick ??= state.tick
        // Mixed-cadence Mod supplies use world-minute boundaries. A normal
        // source keeps the phase of its first stock, including in migrated saves.
        const period = sources.every((v) => v.restockMinutes === sources[0].restockMinutes)
          ? sources[0].restockMinutes! * minute
          : 0
        this.timers.push({ state: o, sources, period, mapId, propId: p.id })
      }
    this.refill()
  }
  refill() {
    const now = this.state.tick
    if (this.next !== Infinity && now < this.next) return
    this.next = Infinity
    for (const { state: o, sources, period, mapId, propId } of this.timers) {
      const last = o.lastRestockTick!
      const end = period
        ? last + Math.floor((now - last) / period) * period
        : Math.floor(now / minute) * minute
      this.next = Math.min(this.next, end + (period || minute))
      if (end <= last) continue
      for (const v of sources) {
        const step = v.restockMinutes! * minute
        const n = period ? (end - last) / period : Math.floor(end / step) - Math.floor(last / step)
        const stock = o.stock!
        const before = stock[v.itemId]
        if (n && before < v.max) {
          stock[v.itemId] = Math.min(v.max, before + n)
          if (before === 0 && stock[v.itemId] > 0 && (!v.requireOn || o.on))
            this.onRestock?.({ mapId, propId, itemId: v.itemId })
        }
      }
      o.lastRestockTick = end
    }
  }
  visible(room: Room) {
    const result: Record<string, ItemSlot[]> = {}
    for (const p of room.props) {
      const surface = this.state.objects[p.id].surface
      if (surface?.length) result[p.id] = surface.map(({ slot, itemId, count }) => ({ slot, itemId, count }))
    }
    return result
  }
  offer(p: Prop): Availability {
    if (!p.itemSource && !p.surfaceCapacity && !p.storageCapacity) return {}
    const o = this.state.objects[p.id]
    const offer: Availability = {}
    if (p.storageCapacity && o.storage) {
      if (o.storage.length)
        offer.storage_items = o.storage.map(({ slot, itemId, count }) => ({
          slot,
          item_id: itemId,
          count,
          name: this.items.get(itemId).name,
        }))
      const free = p.storageCapacity - o.storage.length
      if (free > 0) offer.storage_free = free
      return offer
    }
    const available: Offer[] = []
    for (const s of o.surface ?? []) {
      const present = available.find((v) => v.item_id === s.itemId)
      if (present) present.count += s.count
      else
        available.push({
          item_id: s.itemId,
          name: this.items.get(s.itemId).name,
          count: s.count,
          source: 'surface',
        })
    }
    for (const v of p.itemSource ?? []) {
      const count = o.stock![v.itemId]
      if (count > 0 && (!v.requireOn || o.on))
        available.push({ item_id: v.itemId, name: this.items.get(v.itemId).name, count, source: 'stock' })
    }
    if (available.length) offer.available_items = available
    const free = (p.surfaceCapacity ?? 0) - (o.surface?.length ?? 0)
    if (free > 0) offer.surface_free = free
    return offer
  }
  take(owner: string, p: Prop, requested?: string, count = 1, slot?: number) {
    quantity(count)
    const o = this.state.objects[p.id]
    if (p.storageCapacity && o.storage) {
      const itemId = requested ?? o.storage[0]?.itemId
      if (!itemId) throw new ActionError('OUT_OF_STOCK', '储物柜还是空的', true)
      const next = o.storage.map((s) => ({ ...s }))
      withdraw(next, itemId, count, '储物柜', slot)
      if (!this.bags.add(owner, itemId, count)) throw new ActionError('BAG_FULL', '背包已满，请先整理')
      o.storage = next
      return itemId
    }
    const offers = this.offer(p).available_items ?? []
    const itemId = requested ?? offers[0]?.item_id
    const choices = offers.filter((v) => v.item_id === itemId)
    if (
      !choices.length &&
      !o.on &&
      p.itemSource?.some((v) => v.requireOn && (!itemId || v.itemId === itemId))
    )
      throw Error(p.id === 'obj_kitchen_stove' ? '请先开火再盛汤' : '请先打开' + p.name)
    if (!itemId || !choices.length) throw new ActionError('OUT_OF_STOCK', '这里暂时没有可拿取的物品', true)
    if (choices.reduce((n, e) => n + e.count, 0) < count)
      throw new ActionError('OUT_OF_STOCK', '可拿取的物品数量不足', true)
    if (!this.bags.add(owner, itemId, count)) throw new ActionError('BAG_FULL', '背包已满，请先整理')
    let left = count
    if (o.surface) {
      for (const s of o.surface) {
        if (!left) break
        if (s.itemId !== itemId) continue
        const n = Math.min(s.count, left)
        s.count -= n
        left -= n
      }
      o.surface = o.surface.filter((s) => s.count > 0)
    }
    if (left) o.stock![itemId] -= left
    return itemId
  }
  place(owner: string, p: Prop, itemId: string, count = 1, slot?: number) {
    quantity(count)
    const def = this.items.get(itemId)
    const o = this.state.objects[p.id]
    if (p.storageCapacity && o.storage) {
      const next = stacked(o.storage, p.storageCapacity, itemId, count, def.maxStack, (s) => s)
      if (!next) throw new ActionError('STORAGE_FULL', '储物柜空间不足')
      this.bags.remove(owner, itemId, count, slot)
      o.storage = next
      return
    }
    if (!def.placeable) throw Error('这件物品暂时不可摆放')
    const slots = this.state.objects[p.id].surface
    if (!p.surfaceCapacity || !slots) throw Error('这里不能摆放物品')
    const added: SurfaceSlot[] = []
    let left = count
    for (let slot = 0; slot < p.surfaceCapacity && left; slot++) {
      if (slots.some((s) => s.slot === slot)) continue
      const n = Math.min(left, def.maxStack)
      added.push({ slot, itemId, count: n, placedBy: owner, placedAt: this.state.tick })
      left -= n
    }
    if (left) throw new ActionError('SURFACE_FULL', '桌面空位不足')
    this.bags.remove(owner, itemId, count)
    slots.push(...added)
    slots.sort((a, b) => a.slot - b.slot)
  }
}
