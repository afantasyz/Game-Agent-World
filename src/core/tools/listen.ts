import type { Save } from '../../storage'
import type { Cursor } from '../../storage/memory'
import { HOST, eventGroup, interactionRole, isDirectContact, type Settings } from '../../shared/model'
import type { Delivery } from '../mailbox'
import type { Restock } from '../world/supplies'
import { matches, matchesRestock, validateConditions } from './conditions'
import type { ToolArgs, WakeCondition } from './schema'

export type ResumeGuard = {
  peerAt: (now: number, ambient?: boolean) => number
  resumed: (player: boolean, now: number) => void
  muted: () => boolean
}
type Request = ToolArgs<'world_listen_messages'>
type Hit = { condition: WakeCondition; time: number; event_seq?: number; prop_id?: string; item_id?: string }
export const direct = (item: Delivery) =>
  item.wake && item.event.target === item.id && isDirectContact(item.event.type)

// Only visible *contiguous* rows may be acknowledged. A later matching row
// behind a gap is a reference, not permission to mark the entire page read.
export function deliveryFrame(save: Save, id: string, cursor: Cursor, batch: Delivery[]) {
  const contacts = batch.filter((d) => d.event.type !== 'message')
  const events = contacts.map(({ priority, event: e }) => {
    const role = interactionRole(e.type, e.actor, e.target, id)
    return {
      seq: e.seq,
      type: e.type,
      actor: e.actor,
      priority,
      summary: e.summary,
      ...(role ? { interaction_role: role, target: e.target } : {}),
      ...(e.type === 'weather' ? { weather: e.payload.weather } : {}),
    }
  })
  if (events.length) {
    const page = save.memory.mailbox(id, { ...cursor }, { limit: events.length }, true)
    for (const row of page) {
      if (!events.some((e) => e.seq === row.seq)) break
      cursor.mailbox = row.seq
    }
  }
  const seqs = new Set(
    batch
      .filter((d) => d.event.type === 'message')
      .map((d) => Number(d.event.payload.msgSeq))
      .filter((n) => n > cursor.messages),
  )
  const messages = []
  let length = 0
  if (seqs.size) {
    const page = save.memory.messages(id, { ...cursor }, { limit: 5 })
    for (const row of page) {
      if (!seqs.has(row.msg_seq) || length + row.content.length > 1200) break
      seqs.delete(row.msg_seq)
      length += row.content.length
      messages.push(row)
      cursor.messages = row.msg_seq
    }
  }
  const refs = [...seqs].slice(0, 5).map((msg_seq) => ({ msg_seq, record_id: 'msg:' + msg_seq }))
  return { events, messages, ...(refs.length ? { message_refs: refs, more_unread: true } : {}) }
}

// #8 is explicitly scoped to this invocation. No map snapshot, persistent
// subscription, background job, or attachment to a later turn.
export class EventListener {
  private items: Delivery[] = []
  private hit?: Hit
  private manual = false
  private scheduled = false
  private retry?: ReturnType<typeof setTimeout>
  private retryAt = Infinity
  private resolve?: (status: 'ready' | 'timeout' | 'stopped') => void
  private get filtered() {
    return !!(this.request.events || this.request.wake_when)
  }
  constructor(
    private readonly save: Save,
    private readonly id: string,
    private readonly cursor: Cursor,
    private readonly request: Request,
    private readonly settings: Settings,
    private readonly signal: AbortSignal,
    private readonly guard?: ResumeGuard,
  ) {}
  private schedule() {
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.poll(Date.now())
    })
  }
  poll(now: number) {
    if (!this.resolve || (!this.manual && !this.items.length && !this.hit)) return
    const player =
      this.manual || this.items.some((i) => i.event.actor === HOST && i.event.type !== 'weather' && i.wake)
    const peer = this.items.some((i) => i.event.actor !== HOST)
    if (this.guard && peer) {
      const due = this.guard.peerAt(now)
      if (due > now) {
        if (player || this.hit?.item_id) {
          this.items = this.items.filter((i) => i.event.actor === HOST)
          if (this.hit?.event_seq && !this.items.some((i) => i.event.seq === this.hit?.event_seq))
            this.hit = undefined
        } else {
          if (due < this.retryAt) {
            clearTimeout(this.retry)
            this.retryAt = due
            this.retry = setTimeout(() => {
              this.retryAt = Infinity
              this.poll(Date.now())
            }, due - now)
          }
          return
        }
      }
    }
    if (player || peer) this.guard?.resumed(player, now)
    this.resolve('ready')
    this.resolve = undefined
  }
  receive(item?: Delivery): boolean {
    if (!this.resolve) return false
    if (!item) this.manual = true
    else {
      const e = item.event
      if (item.id !== this.id || e.actor === this.id || (e.type === 'message' && !item.wake)) return false
      const condition = this.request.wake_when?.find((c) => matches(c, item))
      const selected = this.request.events?.some(
        (k) => k === eventGroup(e.type) || (direct(item) && (k === 'contact' || k === e.type)),
      )
      if (this.filtered ? !condition && !selected : e.type !== 'message' && !direct(item)) return false
      if (this.guard?.muted() && e.actor !== HOST) return false
      if (condition) this.hit ??= { condition, time: e.at, event_seq: e.seq }
      if (!this.items.some((d) => d.event.seq === e.seq)) this.items.push(item)
      if (this.items.length > this.settings.mailboxCapacity + this.settings.messageCapacity)
        this.items.shift()
    }
    this.schedule()
    return true
  }
  restock(s: Restock) {
    if (!this.resolve || this.save.world.actor(this.id).mapId !== s.mapId) return
    const condition = this.request.wake_when?.find((c) => matchesRestock(c, s))
    if (!condition) return
    this.hit ??= { condition, time: Date.now(), prop_id: s.propId, item_id: s.itemId }
    this.schedule()
  }
  stop = () => this.resolve?.('stopped')
  async wait() {
    validateConditions(this.save.world, this.id, this.request.wake_when)
    const read = () => this.save.memory.messages(this.id, this.cursor)
    if (!this.filtered) {
      const unread = read()
      if (unread.length) return { status: 'messages', messages: unread }
    }
    const seconds = Math.min(
      this.settings.listenMax,
      this.request.timeout_seconds ?? this.settings.listenDefault,
    )
    const timer = setTimeout(() => this.resolve?.('timeout'), seconds * 1000)
    this.signal.addEventListener('abort', this.stop, { once: true })
    try {
      const status = await new Promise<'ready' | 'timeout' | 'stopped'>((resolve) => {
        this.resolve = resolve
      })
      this.signal.throwIfAborted()
      if (status !== 'ready') return { status, messages: [] }
      const allUnread = !this.filtered && !this.guard
      const frame = deliveryFrame(
        this.save,
        this.id,
        this.cursor,
        allUnread ? this.items.filter((d) => d.event.type !== 'message') : this.items,
      )
      if (allUnread) frame.messages = read()
      if (!this.manual && !this.hit && !frame.events.length)
        return {
          status: 'messages',
          messages: frame.messages,
          ...('message_refs' in frame ? { message_refs: frame.message_refs, more_unread: true } : {}),
        }
      return {
        status: 'interrupted',
        reason: this.manual ? 'manual' : this.hit ? 'condition' : this.filtered ? 'event' : 'interaction',
        ...frame,
        ...(this.hit ? { trigger: this.hit } : {}),
      }
    } finally {
      clearTimeout(timer)
      clearTimeout(this.retry)
      this.resolve = undefined
      this.signal.removeEventListener('abort', this.stop)
    }
  }
}
