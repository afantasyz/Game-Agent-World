import type { FocusView } from '../shared/agents'
import { ARENA } from '../shared/defense'
import { GOMOKU, GOMOKU_BOARD, type GomokuStatus } from '../shared/gomoku'
import { parseGomokuCommand } from '../core/minigames/gomoku/board'
import { StarDefenseFocusProvider } from './defenseFocus'
import { GomokuFocusProvider } from './gomokuFocus'
import {
  HOST,
  eventGroup,
  isDirectContact,
  type Actor,
  type EventGroup,
  type Entry,
  type Settings,
} from '../shared/model'
import type { Delivery } from '../core/mailbox'
import { deliveryFrame, type ResumeGuard } from '../core/tools/listen'
import type { Trigger } from './wakeup'
import type { ToolArgs } from '../core/tools/schema'
import { observe, pose } from '../core/tools/area'
import type { Save } from '../storage'
import type { Cursor } from '../storage/memory'
import { isDeepStrictEqual as equal } from 'node:util'

export type FocusExit = { reason: string; summary: string }
type Section = { sectionTitle: string; body: string; version?: string | number }
export interface FocusContextProvider {
  id: string
  skill?(actorId: string, autoWait?: boolean): string | undefined
  // Called only for new non-message deliveries visible to this actor.
  interruptsWait?(actorId: string, event: Readonly<Entry>, category: EventGroup): boolean
  buildFrameContext(actorId: string): (Section & { urgent?: boolean; shouldExit?: FocusExit }) | null
}
type ProviderData = Section & { id: string }
function snapshot(save: Save, id: string, ascii: boolean) {
  // Connection status is queryable, not a map change that should end a wait.
  const area = observe(save.world, save.world.actor(id), { format: ascii ? 'both' : 'structured' }, false)
  if (!('actors' in area)) throw Error('缺少房间数据')
  // Exclude the climate countdown and ticking animation values. Seats and hand
  // lists are live arrays, so a baseline must not share them with WorldCore.
  const { map_id, name, width, height, weather, self, exits, actors, objects } = area
  return structuredClone({
    map_id,
    name,
    width,
    height,
    weather,
    self,
    exits,
    actors: actors.filter((a) => a.id !== id),
    objects: objects ?? [],
    ...('ascii' in area && 'legend' in area ? { ascii: area.ascii, legend: area.legend } : {}),
  })
}
type Room = ReturnType<typeof snapshot>
const turnDriven = (mapId: string) => mapId === ARENA || mapId === GOMOKU
type Entity = { id: string; name: string }
// Availability fields disappear when a source empties or a surface fills.
function keysOfBoth<T extends Entity>(before: T, after: T) {
  return new Set([...Object.keys(before), ...Object.keys(after)] as (keyof T)[])
}
function changes<T extends Entity>(prev: T[], next: T[], people: boolean) {
  const old = new Map(prev.map((x) => [x.id, x]))
  const added: T[] = [],
    changed: Record<string, unknown>[] = []
  for (const item of next) {
    const was = old.get(item.id)
    if (!was) added.push(item)
    else {
      old.delete(item.id)
      if (equal(was, item)) continue
      const delta: Record<string, unknown> = { id: item.id, name: item.name }
      for (const k of keysOfBoth(was, item)) if (!equal(was[k], item[k])) delta[String(k)] = item[k] ?? null
      changed.push(delta)
    }
  }
  const diff: Record<string, unknown> = {}
  if (added.length) diff[people ? 'entered' : 'added'] = added
  if (old.size) diff[people ? 'left' : 'removed'] = [...old.keys()]
  if (changed.length) diff.changed = changed
  return Object.keys(diff).length ? diff : undefined
}
function roomDiff(prev: Room, next: Room): Record<string, unknown> {
  if (prev.map_id !== next.map_id) return { map_changed: true, room: next }
  if (turnDriven(next.map_id)) return {} // Only the board and instance timeline drive game turns.
  const result: Record<string, unknown> = {}
  if (prev.weather !== next.weather) result.weather = { from: prev.weather, to: next.weather }
  if (!equal(prev.self, next.self)) result.self = { from: prev.self, to: next.self }
  const actors = changes(prev.actors, next.actors, true),
    objects = changes(prev.objects, next.objects, false)
  if (actors) result.actors_diff = actors
  if (objects) result.objects_diff = objects
  return result
}
function mergeAction<T extends Entity>(base: T, before: T, after: T) {
  for (const k of keysOfBoth(before, after)) {
    if (equal(before[k], after[k]) || !equal(base[k], before[k])) continue
    if (Object.hasOwn(after, k)) base[k] = after[k]
    else delete base[k]
  }
}
function mergeGroup<T extends Entity>(base: T[], before: T[], after: T[]) {
  const prev = new Map(before.map((x) => [x.id, x])),
    next = new Map(after.map((x) => [x.id, x]))
  for (const item of base) {
    const a = prev.get(item.id),
      b = next.get(item.id)
    if (a && b) mergeAction(item, a, b)
  }
}
type Pending = {
  battleRevision?: number
  guard?: ResumeGuard
  retryAt: number
  player?: boolean
  started: number
  check: number
  heartbeat: number
  resolve: (result: unknown) => void
  reject: (err: unknown) => void
}
const pageSize = 15
type Alert = { item: Delivery; trigger?: Trigger; critical: boolean }
type BattlePage = { count: number; refs: { seq: number }[] }
type Session = {
  reason: string
  started: number
  deadline: number
  interval: number
  heartbeat: number
  ascii: boolean
  cursor: Cursor
  room: Room
  quiet?: Room
  sections: Map<string, ProviderData>
  edges: Set<string>
  urgent: Map<string, ProviderData>
  frame: number
  pending?: Pending
  manual: boolean
  contacts: boolean
  keyEvents: Set<number>
  newMessage: boolean
  alerts?: Alert[]
  alertLimit: number
  notified: Set<number>
  scheduled: boolean
  onExit: (exit: FocusExit, notified: boolean) => void
}

// Only partner speech/contacts consume a decision. A board revision or an
// urgent provider event can still interrupt a wait during peer cooldown.
function peerAdmission(w: Pending, now: number, ambient = false) {
  const due = w.guard!.muted() ? Infinity : w.guard!.peerAt(now, ambient)
  if (due <= now) return 'allow'
  if (due === Infinity) return 'drop'
  w.retryAt = Math.min(w.retryAt, due)
  return 'defer'
}

// One in-flight wait per actor. Game ticks poll provider edges; there is no
// independent model loop, queued frame or timer per wait.
export class FocusController {
  private sessions = new Map<string, Session>()
  private providers = new Map<string, FocusContextProvider>()
  constructor(private save: Save) {
    this.registerContextProvider(new StarDefenseFocusProvider(save.world))
    this.registerContextProvider(new GomokuFocusProvider(save.world))
  }
  // Keep the delivered baseline intact. A second, copy-on-write baseline tracks only
  // choreographed poses and occupants; it is used to decide whether to break a wait.
  private noteIdleChange = (before: Actor, after: Actor) => {
    const from = pose(before),
      to = pose(after)
    if (from.x === to.x && from.y === to.y && from.facing === to.facing && from.seat === to.seat) return
    for (const s of this.sessions.values()) {
      const base = s.room
      if (base.map_id !== after.mapId) continue
      const i = base.actors.findIndex((a) => a.id === after.id)
      if (i < 0) continue
      const quiet = (s.quiet ??= { ...base, actors: [...base.actors], objects: [...base.objects] })
      if (quiet.actors[i] === base.actors[i]) quiet.actors[i] = { ...base.actors[i] }
      mergeAction(quiet.actors[i], from, to)
      if (from.seat === to.seat) continue
      for (const seat of [from.seat, to.seat]) {
        if (!seat) continue
        const j = base.objects.findIndex((p) => p.id === seat)
        if (j < 0) continue
        const item = quiet.objects[j]
        // A real interaction by another occupant of this sofa must still trigger a diff.
        const priorSeat = from.seat === seat ? from.x + ',' + from.y : undefined
        if (!item.seats || item.seats[after.id] !== priorSeat) continue
        const seats = { ...item.seats }
        if (to.seat === seat) seats[after.id] = to.x + ',' + to.y
        else delete seats[after.id]
        quiet.objects[j] = { ...item, seats }
      }
    }
  }
  private remove(id: string) {
    this.sessions.delete(id)
    const idle = this.save.world.idle
    if (!this.sessions.size && idle.onChange === this.noteIdleChange) idle.onChange = undefined
  }
  registerContextProvider(p: FocusContextProvider) {
    if (this.providers.has(p.id)) throw Error('专注上下文重复：' + p.id)
    this.providers.set(p.id, p)
    return () => {
      if (this.providers.get(p.id) !== p) return
      this.providers.delete(p.id)
      for (const s of this.sessions.values()) {
        s.edges.delete(p.id)
        s.urgent.delete(p.id)
      }
    }
  }
  has(id: string) {
    return this.sessions.has(id)
  }
  view(id: string, now = Date.now()): FocusView | undefined {
    const s = this.sessions.get(id)
    if (!s) return
    return {
      active: true,
      reason: s.reason,
      frame: s.frame,
      waiting: !!s.pending,
      interval_seconds: s.interval,
      ...(turnDriven(s.room.map_id) ? { turn_driven: true as const } : {}),
      heartbeat_seconds: s.heartbeat,
      elapsed_seconds: Math.max(0, Math.floor((now - s.started) / 1000)),
      max_minutes: (s.deadline - s.started) / 60000,
    }
  }
  private context(id: string, s: Session) {
    const sections = new Map<string, ProviderData>()
    let exit: FocusExit | undefined
    for (const p of this.providers.values()) {
      const d = p.buildFrameContext(id)
      if (!d?.urgent) s.edges.delete(p.id)
      if (!d) continue
      exit ??= d.shouldExit
      const item = {
        id: p.id,
        sectionTitle: d.sectionTitle.slice(0, 80),
        body: d.body.slice(0, 3000),
        version: d.version,
      }
      sections.set(p.id, item)
      if (d.urgent && !s.edges.has(p.id)) {
        s.edges.add(p.id)
        s.urgent.set(p.id, item)
      }
    }
    return { sections, exit }
  }
  // A baseline consumes the newest page, not the oldest. A later wait can
  // only deliver events that passed the filter *since* entering focus.
  private critical(id: string, e: Entry) {
    for (const p of this.providers.values()) if (p.interruptsWait?.(id, e, eventGroup(e.type))) return true
    return false
  }
  private homePage(id: string, s: Session, w: Pending, now: number) {
    const batch: Delivery[] = []
    let trigger: Trigger | undefined
    s.alerts = s.alerts!.filter(({ item, trigger: hit, critical }) => {
      const { event: e } = item
      const message = e.type === 'message'
      const seen = message ? Number(e.payload.msgSeq) <= s.cursor.messages : e.seq <= s.cursor.mailbox
      if (seen && !hit) return false
      if (!critical) {
        const player = e.actor === HOST && e.type !== 'weather' && item.wake
        if (!player) {
          const decision = peerAdmission(w, now, message && item.priority === 2 && !hit)
          if (decision !== 'allow') return decision === 'defer'
        }
        w.player ||= player
      }
      trigger ??= hit
      if (!seen) batch.push(item)
      return false
    })
    const { messages, events, ...refs } = deliveryFrame(this.save, id, s.cursor, batch)
    return {
      ...(events.length ? { events } : {}),
      ...(messages.length ? { messages } : {}),
      ...refs,
      ...(trigger ? { trigger } : {}),
    }
  }
  private battlePage(id: string, s: Session, w: Pending, now: number) {
    const rows = this.save.world.instance(id)!.timeline.pendingMessages(id)
    const page: BattlePage = { count: 0, refs: [] }
    // References and muted speech stay unread but never interrupt a second
    // time. This set is bounded by the instance's in-memory chat ring.
    s.notified = new Set(rows.filter((m) => s.notified.has(m.seq)).map((m) => m.seq))
    for (const [i, m] of rows.entries()) {
      if (s.notified.has(m.seq)) continue
      const player = m.sender === HOST
      if (!player) {
        const decision = peerAdmission(w, now)
        if (decision === 'drop') s.notified.add(m.seq)
        if (decision !== 'allow') continue
      }
      w.player ||= player
      if (i === page.count && i < pageSize) page.count++
      else {
        if (page.refs.length < pageSize) page.refs.push({ seq: m.seq })
        s.notified.add(m.seq)
      }
    }
    return page
  }
  private inbox(id: string, s: Session, baseline = false, battle?: BattlePage) {
    if (turnDriven(s.room.map_id)) {
      const log = this.save.world.instance(id)!.timeline
      const events = log
        .readBook(id, {}, (e) => this.critical(id, e))
        .map(({ seq, summary, target, payload }) => ({ seq, kind: payload.kind, summary, target }))
      const messages = log
        .readMessages(id, { limit: battle?.count ?? pageSize }, !battle)
        .map(({ seq, sender, content, scope }) => ({ seq, sender, content, scope }))
      return {
        ...(events.length ? { events } : {}),
        ...(messages.length ? { messages } : {}),
        ...(battle?.refs.length ? { message_refs: battle.refs, more_unread: true } : {}),
      }
    }
    const m = this.save.memory
    const events =
      baseline || s.keyEvents.size
        ? m
            .mailbox(id, { ...s.cursor }, { limit: 100 }, true)
            .filter((e) => baseline || s.keyEvents.has(e.seq))
            .slice(-pageSize)
        : []
    if (events.length) s.cursor.mailbox = events.at(-1)!.seq
    s.keyEvents.clear()
    const messages = baseline || s.newMessage ? m.messages(id, s.cursor, { limit: pageSize }, true) : []
    s.newMessage = false
    return { ...(events.length ? { events } : {}), ...(messages.length ? { messages } : {}) }
  }
  deliver(item: Delivery, trigger?: Trigger) {
    const { id, event } = item
    const s = this.sessions.get(id)
    if (!s || turnDriven(s.room.map_id)) return
    let critical = false
    if (event.type !== 'message') {
      const direct = s.contacts && event.target === id && isDirectContact(event.type)
      if (!direct) {
        try {
          critical = this.critical(id, event)
          if (!critical && !(s.alerts && trigger)) return
        } catch (e) {
          this.exit(id, {
            reason: 'focus_context_error',
            summary: e instanceof Error ? e.message.slice(0, 200) : '专注事件过滤异常',
          })
          return
        }
      }
    }
    if (s.alerts) {
      if (!item.wake && !critical && !trigger) return
      if (s.alerts.some((a) => a.item.event.seq === event.seq)) return
      s.alerts.push({ item, trigger, critical })
      if (s.alerts.length > s.alertLimit) s.alerts.shift()
    } else if (event.type !== 'message') {
      s.keyEvents.add(event.seq)
      if (s.keyEvents.size > pageSize) s.keyEvents.delete(s.keyEvents.values().next().value!)
    } else s.newMessage = true
    // Collect all eligible deliveries from this save transaction in one result.
    if (s.pending && !s.scheduled) {
      s.scheduled = true
      queueMicrotask(() => {
        s.scheduled = false
        if (this.sessions.get(id) === s) this.signal(id)
      })
    }
  }
  enter(
    id: string,
    request: ToolArgs<'world_enter_focus'>,
    settings: Settings,
    cursor: Cursor,
    onExit: Session['onExit'],
    autoWait = false,
  ) {
    const old = this.sessions.get(id)
    const role = this.save.world.instance(id)?.role(id)
    if (role === 'spectator') throw Error('观战者不进入对局专注')
    if (old && (!role || old.pending || turnDriven(old.room.map_id))) throw Error('已在专注中')
    const started = Date.now(),
      ascii = request.observe_format === 'ascii'
    const minutes = Math.min(settings.focusMinutes, request.max_minutes ?? settings.focusMinutes)
    const s: Session = {
      started,
      ascii,
      deadline: started + minutes * 60000,
      reason: request.reason,
      interval: role ? 3 : (request.interval_seconds ?? settings.focusInterval),
      heartbeat: Math.min(settings.focusHeartbeat, request.heartbeat_seconds ?? settings.focusHeartbeat),
      room: snapshot(this.save, id, ascii),
      cursor,
      frame: 1,
      edges: new Set(),
      urgent: new Map(),
      sections: new Map(),
      manual: false,
      contacts: settings.focusContacts,
      keyEvents: new Set(),
      newMessage: false,
      alerts: autoWait ? [] : undefined,
      alertLimit: settings.mailboxCapacity + settings.messageCapacity,
      notified: new Set(),
      scheduled: false,
      onExit,
    }
    const { sections, exit } = this.context(id, s)
    if (exit) throw Error(exit.summary)
    s.sections = sections
    s.urgent.clear()
    const baseline = {
      room: structuredClone(s.room),
      providers: [...sections.values()].map((section) => {
        const skill = this.providers.get(section.id)?.skill?.(id, autoWait)
        return skill ? { ...section, skill } : section
      }),
      events: [],
      messages: [],
      ...this.inbox(id, s, true),
    }
    this.sessions.set(id, s)
    this.save.world.idle.onChange = this.noteIdleChange
    return { accepted: true, focus: this.view(id)!, baseline }
  }
  // Capture only the synchronous part of the action, not unrelated world
  // updates during pathfinding. A completed blocking walk reports its own pose.
  beforeAction(id: string) {
    const s = this.sessions.get(id)
    if (!s || turnDriven(s.room.map_id)) return
    const before = snapshot(this.save, id, false)
    return (arrival = false) => {
      if (this.sessions.get(id) !== s || before.map_id !== s.room.map_id) return
      const after = snapshot(this.save, id, false)
      if (after.map_id !== before.map_id) return
      mergeAction(s.room.self, before.self, after.self)
      if (!arrival) {
        mergeGroup(s.room.actors, before.actors, after.actors)
        mergeGroup(s.room.objects, before.objects, after.objects)
        if (s.quiet) {
          mergeGroup(s.quiet.actors, before.actors, after.actors)
          mergeGroup(s.quiet.objects, before.objects, after.objects)
        }
      }
    }
  }
  timing(id: string) {
    const s = this.sessions.get(id)
    if (s) return { deadline: s.deadline, heartbeat: s.heartbeat }
  }
  boardVersion(id: string) {
    const s = this.sessions.get(id)
    return s?.sections.get(s.room.map_id === GOMOKU ? 'gomoku' : 'star_defense')?.version
  }
  // Both old hosts and AutoWaitGate use this check before the command, then
  // acknowledge just the returned board (never a faster opponent's reply).
  prepareGomoku(id: string, name: string, input: unknown) {
    const game = this.save.world.gomoku
    const role = game?.role(id)
    if (!game || !role || role === 'spectator') return
    if (name === 'world_interact') {
      const args = input as Record<string, unknown> | undefined
      if (args?.target_entity_id !== GOMOKU_BOARD || args.action !== 'minigame') return
      const { verb } = parseGomokuCommand(typeof args.text === 'string' ? args.text : undefined)
      if (verb === 'place' && this.boardVersion(id) !== game.turnRevision)
        throw Error('五子棋回合已更新，请先用 status 获取新棋盘')
    } else if (name !== 'world_get_status' && name !== 'world_observe_area') return
    return (result: Record<string, unknown>) => {
      const board = result.gomoku as GomokuStatus | undefined
      if (board?.board && this.save.world.gomoku === game && board.version === game.turnRevision)
        this.boardDelivered(id)
      return undefined
    }
  }
  // The initiating player receives the board on start/status. Never consume
  // team chat here, and never acknowledge a change just for arming a wait.
  boardDelivered(id: string) {
    const s = this.sessions.get(id)
    if (!s || !turnDriven(s.room.map_id)) return
    if (s.room.map_id === GOMOKU) {
      const board = this.providers.get('gomoku')?.buildFrameContext(id)
      if (board) {
        s.sections.set('gomoku', { id: 'gomoku', ...board })
        this.save.world.gomoku?.timeline.readBook(id, {}, (e) => e.mapId === GOMOKU)
      }
      return
    }
    const { sections } = this.context(id, s)
    s.sections = sections
    s.urgent.clear()
    this.save.world.defense?.timeline.readBook(id, {}, (e) =>
      ['turn', 'wave', 'boss', 'warning'].includes(String(e.payload.kind)),
    )
  }
  yieldWait(id: string) {
    const s = this.sessions.get(id)
    if (!s?.pending) return false
    const w = s.pending
    s.pending = undefined
    w.resolve({ status: 'yield' })
    return true
  }
  wait(id: string, args: ToolArgs<'world_focus_wait'>, leaseMs = Infinity, guard?: ResumeGuard) {
    const s = this.sessions.get(id)
    if (!s || s.pending) throw Error('请在专注中串行等待')
    const now = Date.now()
    return new Promise<unknown>((resolve, reject) => {
      s.pending = {
        resolve,
        reject,
        guard,
        retryAt: Infinity,
        started: now,
        check: now,
        heartbeat:
          now +
          Math.min(leaseMs, 1000 * Math.min(s.heartbeat, Math.max(5, args.timeout_seconds ?? s.heartbeat))),
      }
      this.poll(id, now)
    })
  }
  signal(id: string, manual = false) {
    const s = this.sessions.get(id)
    if (!s) return
    s.manual ||= manual
    if (s.pending) {
      s.pending.check = 0
      this.poll(id)
    }
  }
  poll(id: string, now = Date.now()) {
    const s = this.sessions.get(id)
    if (!s) return
    if (now >= s.deadline) return this.exit(id, { reason: 'focus_timeout', summary: '专注时长已达上限' })
    try {
      let battle: BattlePage | undefined
      if (turnDriven(s.room.map_id)) {
        const chess = s.room.map_id === GOMOKU
        const game = chess ? this.save.world.gomoku : this.save.world.defense
        if (!game?.role(id))
          return this.exit(id, {
            reason: 'instance_exit',
            summary: chess ? '已离开五子棋室' : '已离开星屿守卫战',
          })
        const w = s.pending
        if (!w) return
        // Actions and animation frames are not wakeups. A new player turn is
        // delivered even when the actor has already read its temporary mailbox.
        const revision = 'battle' in game ? game.battle.turnRevision : game.turnRevision
        const newTurn = this.boardVersion(id) !== revision
        const regular = !newTurn && !s.manual && now < w.heartbeat
        if (regular && w.battleRevision === game.timeline.revision && now < w.retryAt) return
        w.battleRevision = game.timeline.revision
        w.retryAt = Infinity
        if (w.guard) battle = this.battlePage(id, s, w, now)
        if (
          regular &&
          !battle?.count &&
          !battle?.refs.length &&
          !game.timeline.interrupts(id, (e) => this.critical(id, e), !w.guard)
        )
          return
        w.check = 0
      }
      const { sections, exit } = this.context(id, s)
      if (exit) return this.exit(id, exit)
      const w = s.pending
      if (!w || (!s.urgent.size && !s.manual && now < w.check && now < w.heartbeat)) return
      const room = snapshot(this.save, id, s.ascii)
      const delta = roomDiff(s.room, room)
      for (const [key, pulse] of s.urgent) sections.set(key, pulse)
      const providers: unknown[] = []
      for (const [key, item] of sections)
        if (!equal(item, s.sections.get(key)) || s.urgent.has(key)) providers.push(item)
      for (const key of s.sections.keys()) if (!sections.has(key)) providers.push({ id: key, removed: true })
      if (providers.length) delta.providers_diff = providers
      w.retryAt = Infinity
      const inbox =
        !turnDriven(s.room.map_id) && s.alerts && w.guard
          ? this.homePage(id, s, w, now)
          : this.inbox(id, s, false, battle)
      const event = !!(s.manual || s.urgent.size || Object.keys(inbox).length)
      const changed = Object.keys(delta).length > 0
      if (!changed) s.quiet = undefined
      const notify =
        event ||
        providers.length > 0 ||
        (changed && (!s.quiet || Object.keys(roomDiff(s.quiet, room)).length > 0))
      if (!notify && now < w.heartbeat) {
        w.check = Math.min(w.retryAt, now + s.interval * 1000)
        return
      }
      // A heartbeat carries no map data. Report accumulated quiet changes only
      // alongside the next real delivery so the model never misses an occupied seat.
      if (notify) {
        s.room = room
        s.quiet = undefined
      }
      s.sections = sections
      s.urgent.clear()
      if (s.manual || w.player !== undefined) w.guard?.resumed(s.manual || !!w.player, now)
      s.manual = false
      s.pending = undefined
      s.frame++
      w.resolve(
        notify
          ? { status: event ? 'event' : 'diff', ...delta, ...inbox }
          : {
              status: 'heartbeat',
              unchanged_seconds: Math.floor((now - w.started) / 1000),
              elapsed_seconds: Math.floor((now - s.started) / 1000),
              remaining_seconds: Math.ceil((s.deadline - now) / 1000),
            },
      )
    } catch (e) {
      this.exit(id, {
        reason: 'focus_context_error',
        summary: e instanceof Error ? e.message.slice(0, 200) : '专注上下文异常',
      })
    }
  }
  exit(id: string, exit: FocusExit, active = false) {
    const s = this.sessions.get(id)
    if (!s) return
    this.remove(id)
    s.onExit(exit, active || !!s.pending)
    s.pending?.resolve(exitNotice(exit))
  }
  close(id: string) {
    const s = this.sessions.get(id)
    this.remove(id)
    s?.pending?.reject(new DOMException('专注已停止', 'AbortError'))
  }
}
export function exitNotice(exit: FocusExit) {
  return {
    status: 'focus_exited',
    exit_reason: exit.reason,
    summary: exit.summary,
    next_step: '专注模式已结束，请整理收尾并主动调用 world_enter_idle 挂机',
  }
}
