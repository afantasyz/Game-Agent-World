import { ActionError } from '../actionError'
import { bagSize, type ItemSlot } from '../../shared/items'
import type { ItemRegistry } from './items'

type StoredSlot = ItemSlot & { metaJson: string }
export function quantity(count = 1) {
  if (!Number.isInteger(count) || count < 1 || count > 9) throw Error('数量须为 1–9 的整数')
  return count
}

// A full container may still have room in a stack. Always stage the entire
// addition before touching the source, including when a Mod is missing.
export function stacked<T extends ItemSlot>(
  slots: T[],
  capacity: number,
  itemId: string,
  count: number,
  max: number,
  create: (s: ItemSlot) => T,
) {
  if (!Number.isSafeInteger(count) || count < 1) throw Error('道具数量无效')
  const next = slots.map((s) => ({ ...s }))
  for (const s of next) {
    if (s.itemId !== itemId || s.count >= max) continue
    const n = Math.min(count, max - s.count)
    s.count += n
    count -= n
    if (!count) break
  }
  for (let slot = 0; count && slot < capacity; slot++) {
    if (next.some((s) => s.slot === slot)) continue
    const n = Math.min(max, count)
    next.push(create({ slot, itemId, count: n }))
    count -= n
  }
  if (!count) return next.sort((a, b) => a.slot - b.slot)
}

export function itemCount(slots: ItemSlot[], itemId: string) {
  return slots.reduce((n, s) => (s.itemId === itemId ? n + s.count : n), 0)
}

// Empty the newest stack first, keeping the earlier visible slots stable.
export function withdraw(slots: ItemSlot[], itemId: string, count: number, container: string, slot?: number) {
  quantity(count)
  const total = itemCount(slots, itemId)
  if (total < count) throw Error(container + '里没有足够的该道具')
  if (slot !== undefined) {
    const index = slots.findIndex((s) => s.slot === slot && s.itemId === itemId && s.count >= count)
    if (index < 0) throw Error('该格物品已变化，请重新选择')
    slots[index].count -= count
    if (!slots[index].count) slots.splice(index, 1)
    return total - count
  }
  let left = count
  for (let i = slots.length - 1; i >= 0 && left; i--) {
    const s = slots[i]
    if (s.itemId !== itemId) continue
    const n = Math.min(s.count, left)
    s.count -= n
    left -= n
    if (!s.count) slots.splice(i, 1)
  }
  return total - count
}

// Slot numbers are stable. Changes are synchronous, including both halves of
// a gift. SQLite flushes only the changed bags in the same transaction as the room.
export class InventoryStore {
  private readonly bags = new Map<string, StoredSlot[]>()
  readonly dirty = new Set<string>()
  constructor(
    private items: ItemRegistry,
    owners: string[],
  ) {
    for (const owner of owners) this.bags.set(owner, [])
  }
  private bag(id: string) {
    const bag = this.bags.get(id)
    if (!bag) throw Error('没有找到这位住户的背包')
    return bag
  }
  restore(id: string, entry: StoredSlot) {
    const bag = this.bag(id)
    if (
      !Number.isInteger(entry.slot) ||
      entry.slot < 0 ||
      entry.slot >= bagSize ||
      !Number.isSafeInteger(entry.count) ||
      entry.count < 1 ||
      bag.some((s) => s.slot === entry.slot)
    )
      throw Error('背包存档格位或数量异常')
    bag.push({ ...entry })
  }
  rows(id: string) {
    return this.bag(id).map((s) => ({ ...s }))
  }
  slots(id: string): ItemSlot[] {
    return this.bag(id).map(({ slot, itemId, count }) => ({ slot, itemId, count }))
  }
  list(id: string) {
    const bag = this.bag(id)
    return {
      capacity: bagSize,
      free_slots: bagSize - bag.length,
      items: bag.map(({ slot, itemId, count }) => {
        const v = this.items.get(itemId)
        return {
          slot,
          item_id: itemId,
          name: v.name,
          count,
          category: v.category,
          description: v.description,
          consumable: v.consumable,
          placeable: v.placeable,
          giftable: v.giftable,
          ...(v.missing ? { missing: true } : { max_stack: v.maxStack }),
        }
      }),
    }
  }
  count(id: string, itemId: string) {
    return itemCount(this.bag(id), itemId)
  }
  add(id: string, itemId: string, count = 1) {
    const next = stacked(this.bag(id), bagSize, itemId, count, this.items.get(itemId).maxStack, (s) => ({
      ...s,
      metaJson: '{}',
    }))
    if (!next) return false
    this.bags.set(id, next)
    this.dirty.add(id)
    return true
  }
  remove(id: string, itemId: string, count = 1, slot?: number) {
    const remaining = withdraw(this.bag(id), itemId, count, '背包', slot)
    this.dirty.add(id)
    return remaining
  }
  give(from: string, to: string, itemId: string, count = 1) {
    quantity(count)
    if (from === to) throw Error('请选择其他住户')
    if (!this.items.get(itemId).giftable) throw new ActionError('NOT_GIFTABLE', '这件物品无法赠送')
    if (this.count(from, itemId) < count)
      throw new ActionError('INSUFFICIENT_ITEMS', '背包里没有足够的该道具')
    if (!this.add(to, itemId, count))
      throw new ActionError('TARGET_BAG_FULL', '对方背包已满，礼物还在你的背包里')
    return this.remove(from, itemId, count)
  }
  use(id: string, itemId: string) {
    const v = this.items.get(itemId)
    if (v.missing) throw Error('原资源包未启用，暂时只能丢弃')
    const total = this.count(id, itemId)
    if (!total) throw Error('背包里没有这件道具')
    const remaining = v.consumable ? this.remove(id, itemId) : total
    const bubble =
      v.useBubbles[Math.floor(Math.random() * v.useBubbles.length)] ??
      (v.consumable ? '品尝了' : '欣赏了') + v.name
    return { used: true, item: { item_id: itemId, name: v.name }, consumed: v.consumable, remaining, bubble }
  }
}
