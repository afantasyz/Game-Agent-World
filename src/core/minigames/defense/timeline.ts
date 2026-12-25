import { ARENA } from '../../../shared/defense'
import type { Actor, Channel, Entry, Message, Point } from '../../../shared/model'
import { distance } from '../../world/path'

export type BattleEvent =
  | 'start'
  | 'move'
  | 'resign'
  | 'draw'
  | 'wave'
  | 'boss'
  | 'turn'
  | 'warning'
  | 'kill'
  | 'heal'
  | 'charge'
  | 'producer_hit'
  | 'low_hp'
  | 'down'
  | 'victory'
  | 'defeat'
  | 'cancel'
  | 'exit'
type ReadOptions = { mode?: string; after_seq?: number; limit?: number; conversation_id?: string }
type Cursor = { mailbox: number; messages: number }

// Deliberately independent of Chronicle, mailbox dispatch and the save's delivery cursors.
// The encounter is allowed to outlive a round (rematches), never its last participant.
export class BattleTimeline {
  constructor(
    private readonly mapId: string = ARENA,
    private readonly origin: Point = { x: 9, y: 1 },
  ) {}
  readonly tempBook: Entry[] = []
  readonly tempMessages: Message[] = []
  readonly tempPerception = new Map<string, string[]>()
  private cursors = new Map<string, Cursor>()
  private closeEnemies = new Map<string, Set<string>>()
  private events = 0
  private messages = 0

  get revision() {
    return this.events + this.messages
  }
  join(id: string) {
    this.cursors.set(id, { mailbox: this.events, messages: this.messages })
    this.tempPerception.set(id, [])
  }
  leave(id: string) {
    this.cursors.delete(id)
    this.tempPerception.delete(id)
    this.closeEnemies.delete(id)
    // A rejoin is a new admission: it must not resurrect old speech bubbles.
    for (const m of this.tempMessages) {
      const index = m.visibleTo.indexOf(id)
      if (index >= 0) m.visibleTo.splice(index, 1)
    }
    if (!this.cursors.size) {
      this.tempBook.length = 0
      this.tempMessages.length = 0
    }
  }
  log(kind: BattleEvent, summary: string, target?: string, actor = this.mapId) {
    this.tempBook.push({
      seq: ++this.events,
      type: 'minigame',
      mapId: this.mapId,
      actor,
      target,
      summary,
      payload: { x: this.origin.x, y: this.origin.y, kind },
      at: Date.now(),
    })
    if (this.tempBook.length > 128) this.tempBook.shift()
  }
  say(a: Actor, scope: Channel, content: string, targets: Actor[]) {
    if (
      !this.cursors.has(a.id) ||
      targets.some((b) => !this.cursors.has(b.id)) ||
      (scope === 'private' && !targets.length)
    )
      throw Error('只能与副本内成员交流')
    const visibleTo =
      scope === 'private' ? [a.id, ...targets.map((b) => b.id)].sort() : [...this.cursors.keys()]
    const message: Message = {
      seq: ++this.messages,
      scope,
      sender: a.id,
      content,
      mapId: this.mapId,
      visibleTo,
      at: Date.now(),
      conversationId: scope === 'private' ? this.mapId + ':' + visibleTo.join(':') : this.mapId,
    }
    this.tempMessages.push(message)
    if (this.tempMessages.length > 100) this.tempMessages.shift()
    return message
  }
  private cursor(id: string) {
    const cursor = this.cursors.get(id)
    if (!cursor) throw Error('已离开副本')
    return cursor
  }
  readBook(id: string, options: ReadOptions = {}, include?: (entry: Entry) => boolean) {
    const c = this.cursor(id)
    const recent = options.mode === 'recent'
    const items = this.tempBook.filter(
      (e) => e.seq > (options.after_seq ?? (recent ? 0 : c.mailbox)) && (!include || include(e)),
    )
    const limit = options.limit ?? 15
    const page = recent || include ? items.slice(-limit) : items.slice(0, limit)
    if (options.after_seq === undefined && !recent && page.length) c.mailbox = page.at(-1)!.seq
    return page
  }
  readMessages(id: string, options: ReadOptions = {}, latest = false) {
    const c = this.cursor(id)
    const history = options.mode === 'history'
    const items = this.tempMessages.filter(
      (m) =>
        m.visibleTo.includes(id) &&
        m.seq > (options.after_seq ?? (history ? 0 : c.messages)) &&
        (history || m.sender !== id) &&
        (!options.conversation_id || options.conversation_id === m.conversationId),
    )
    const limit = options.limit ?? 15
    const page = history || latest ? items.slice(-limit) : items.slice(0, limit)
    if (options.after_seq === undefined && !history && !options.conversation_id && page.length)
      c.messages = page.at(-1)!.seq
    return page.map((m) =>
      m.scope === 'private' ? { ...m, recipients: m.visibleTo.filter((t) => t !== m.sender) } : m,
    )
  }
  // Focus checks eligibility before acknowledging a contiguous prefix. Skipped
  // team chat remains unread for an explicit #9, including across board turns.
  pendingMessages(id: string) {
    const c = this.cursor(id)
    return this.tempMessages.filter((m) => m.seq > c.messages && m.sender !== id && m.visibleTo.includes(id))
  }
  interrupts(id: string, include: (entry: Entry) => boolean, includeMessages = true) {
    const c = this.cursor(id)
    return (
      this.tempBook.some((e) => e.seq > c.mailbox && include(e)) ||
      (includeMessages && this.pendingMessages(id).length > 0)
    )
  }
  perceive(id: string, line: string) {
    const lines = this.tempPerception.get(id)
    if (!lines) return
    if (lines.at(-1) !== line) lines.push(line)
    if (lines.length > 8) lines.shift()
  }
  approaching(a: Actor, enemies: (Point & { id: string })[]) {
    const near = new Set(enemies.filter((e) => distance(e, a) <= 3).map((e) => e.id))
    for (const id of near)
      if (!this.closeEnemies.get(a.id)?.has(id)) this.perceive(a.id, id + ' 逼近至 3 格内')
    this.closeEnemies.set(a.id, near)
  }
  drain(id: string) {
    return this.tempPerception.get(id)?.splice(0) ?? []
  }
}
