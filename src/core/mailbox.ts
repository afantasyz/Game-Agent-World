import { HOST, interactionRole, isTaskEvent, type Actor, type Entry, type Message } from '../shared/model'
import { isInstance } from '../shared/constants'
export type Delivery = {
  id: string
  event: Entry
  priority: 0 | 1 | 2
  wake: boolean
  preview: string
  // Transient facts captured at emission, not looked up again at save time.
  areaChange?: 'actor_enter_area' | 'actor_leave_area'
  content?: string
}
// Only subscription matching gets transient content. Previews and wake
// reasons never carry dialogue; reading a message has its own cursor.
export function wakeReason({ event }: Delivery) {
  if (event.type !== 'message') return event.summary
  const scope = event.payload.scope
  return scope === 'private' ? '收到私聊' : scope === 'broadcast' ? '全屋广播' : '区域发言'
}
// Resolve recipients at emission, not on the next save (positions may already have changed).
export class MailboxDispatcher {
  pending: Delivery[] = []
  dispatch(actors: Actor[], event: Entry, message?: Message) {
    const { actor, type, target, payload } = event
    for (const a of actors) {
      if (a.id === HOST || a.id === actor || type === 'start') continue
      // Home tasks go to every resident's permanent mailbox. No independent
      // wake-up and no insertion into an active instance's temporary tracks.
      if (isTaskEvent(type)) {
        this.pending.push({ id: a.id, event, priority: 2, wake: false, preview: event.summary })
        continue
      }
      if (isInstance(a.mapId)) continue
      const same = a.mapId === event.mapId
      const role = interactionRole(type, actor, target, a.id)
      const player = actor === HOST
      let priority: Delivery['priority'] = 2,
        wake = false
      if (message) {
        if (!message.visibleTo.includes(a.id)) continue
        const mention = message.scope === 'area' && message.content.includes(a.name)
        if (message.scope === 'private' || mention || message.scope === 'broadcast') priority = player ? 0 : 1
        else if (player && message.scope === 'area') priority = 1
        wake = message.scope !== 'broadcast' || payload.wake === true
      } else if (role === 'passive') {
        priority = player ? 0 : 1
        wake = type !== 'release_hands'
      } else if (type === 'weather') {
        priority = 2
        wake = true
      } else if (!same && payload.from !== a.mapId) continue
      this.pending.push({
        id: a.id,
        event,
        priority,
        wake,
        ...((type === 'move' || type === 'teleport') && payload.from !== event.mapId
          ? { areaChange: same ? ('actor_enter_area' as const) : ('actor_leave_area' as const) }
          : {}),
        ...(message ? { content: message.content } : {}),
        preview: message
          ? '收到 ' + (actors.find((b) => b.id === actor)?.name ?? '住户') + ' 的新消息'
          : event.summary,
      })
    }
  }
}
