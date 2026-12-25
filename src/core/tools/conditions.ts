import type { Delivery } from '../mailbox'
import type { Restock } from '../world/supplies'
import type { WorldCore } from '../world'
import type { WakeCondition } from './schema'

export function matches(condition: WakeCondition, item: Delivery) {
  const { event, content, areaChange } = item
  switch (condition.type) {
    case 'weather_changed':
      return event.type === 'weather' && event.payload.weather === condition.target_weather
    case 'actor_enter_area':
    case 'actor_leave_area':
      return areaChange === condition.type && condition.actor_id === event.actor
    case 'message_match':
      return (
        event.type === 'message' &&
        item.wake &&
        content !== undefined &&
        (!condition.sender_id || condition.sender_id === event.actor) &&
        (!condition.keywords ||
          condition.keywords.some((k) => content.toLowerCase().includes(k.toLowerCase())))
      )
    case 'item_restocked':
      return false // separate, transient channel
  }
}
export function matchesRestock(condition: WakeCondition, signal: Restock) {
  return (
    condition.type === 'item_restocked' &&
    (!condition.prop_id || condition.prop_id === signal.propId) &&
    (!condition.item_id || condition.item_id === signal.itemId)
  )
}

export function validateConditions(world: WorldCore, id: string, conditions: WakeCondition[] = []) {
  for (const c of conditions) {
    const actor = 'actor_id' in c ? c.actor_id : 'sender_id' in c ? c.sender_id : undefined
    if (actor && (actor === id || !world.state.actors.some((b) => b.id === actor)))
      throw Error('请填写其他住户的角色 ID')
    if (
      c.type === 'item_restocked' &&
      !Object.values(world.rooms).some((room) =>
        room.props.some(
          (p) =>
            (!c.prop_id || p.id === c.prop_id) &&
            p.itemSource?.some((v) => v.restockMinutes && (!c.item_id || v.itemId === c.item_id)),
        ),
      )
    )
      throw Error('未找到匹配的定时补货来源')
  }
}
