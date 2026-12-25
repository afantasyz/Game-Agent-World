import type { WorldCore } from '../core/world'
import { face } from '../core/world/motion'
import { distance, edge } from '../core/world/path'
import { HOST, isDirectContact, weatherNames, type Actor, type Entry } from '../shared/model'

export type SenseLevel = 'S0' | 'S1' | 'S2'
export const perceptionTTL = 45_000
type Sense = {
  level: SenseLevel
  actor: string
  kind: string
  text: string
  object?: string
  seq?: number
}
type Buffered = Sense & { key: string; at: number; messages?: number[]; firstAt?: number }
type Frame = Record<string, unknown>

function inDiff(diff: unknown, id: string) {
  if (!diff || typeof diff !== 'object') return false
  return Object.values(diff).some(
    (group) => Array.isArray(group) && group.some((v) => v === id || v?.id === id),
  )
}
function extraInFrame(item: Sense, frame: Frame) {
  if (Array.isArray(frame.events) && frame.events.some((e) => e.seq === item.seq)) return false
  if (frame.status === 'interrupted') return true
  if (item.level !== 'S0' || frame.map_changed || frame.status === 'focus_exited') return false
  if (item.object) return !inDiff(frame.objects_diff, item.object)
  return item.kind === 'poke' || item.kind === 'give_item' || !inDiff(frame.actors_diff, item.actor)
}

// One online resident, one transient queue. The cooldown outlives consumption,
// so a rapid second action does not generate a second wake or a stale retry.
export class PerceptionBuffer {
  private items: Buffered[] = []
  private until = new Map<string, number>()
  prune(now = Date.now()) {
    while (this.items.length && now - this.items[0].at >= perceptionTTL) this.items.shift()
    for (const [key, end] of this.until) if (now >= end) this.until.delete(key)
  }
  push(s: Sense, now = Date.now()) {
    this.prune(now)
    const key = s.actor + ':' + s.kind + ':' + (s.object ?? '')
    const fresh = !this.until.has(key)
    const index = this.items.findIndex((i) => i.key === key)
    if (!fresh && index < 0) return false
    if (index >= 0) this.items.splice(index, 1)
    const text = Array.from(s.text.replace(/\s+/g, ' ').trim()).slice(0, 60).join('')
    this.items.push({ ...s, key, at: now, text })
    if (this.items.length > 8) this.items.shift()
    if (fresh) this.until.set(key, now + (s.kind === 'approach' ? 15_000 : 10_000))
    return fresh
  }
  // Counts arrive only after the mailbox resolves visibility. These never
  // enter the wake path, nor hold a reference to the body of a message.
  message(actor: string, name: string, seq: number, now = Date.now()) {
    this.prune(now)
    const index = this.items.findIndex(
      (i) => i.actor === actor && i.firstAt !== undefined && now - i.firstAt < 10000,
    )
    const prior = index >= 0 ? this.items.splice(index, 1)[0] : undefined
    const group = prior?.messages ?? []
    if (!group.includes(seq)) group.push(seq)
    this.items.push({
      actor,
      kind: 'message',
      key: actor + ':message',
      level: 'S2',
      at: now,
      firstAt: prior?.firstAt ?? now,
      text: name.replace(/\s+/g, ' ').slice(0, 32),
      messages: group.slice(-100),
    })
    if (this.items.length > 8) this.items.shift()
  }
  acknowledge(through: number) {
    for (const item of this.items)
      if (item.messages) item.messages = item.messages.filter((seq) => seq > through)
    this.items = this.items.filter((s) => !s.messages || s.messages.length)
  }
  // Use the newest page, not a backlog that would trickle into later tools.
  consume(frame?: Frame, now = Date.now()) {
    this.prune(now)
    return this.items
      .splice(0)
      .filter((s) => !frame || extraInFrame(s, frame))
      .slice(-4)
      .map((s) => (s.messages ? '新增 ' + s.text + ' 的 ' + s.messages.length + ' 条对话' : s.text))
  }
  clear() {
    this.items = []
    this.until.clear()
  }
  get size() {
    return this.items.length
  }
}

type Peer = {
  x: number
  y: number
  name: string
  near: boolean
  close: boolean
  gate: boolean
  approaching: boolean
  stillSince?: number
}
const nearRadius = 4.5,
  closeRadius = 2
function facing(a: Actor, target: Actor) {
  const dx = target.x - a.x,
    dy = target.y - a.y
  if (!dx && !dy) return false
  return a.facing === face(dx, dy)
}

export class PerceptionSensor {
  readonly buffer = new PerceptionBuffer()
  private peers = new Map<string, Peer>()
  private seed = true
  private mapId?: string
  private interacting?: { object: string; until: number }
  constructor(
    private world: WorldCore,
    private id: string,
    private wake: (actor: string, level: 'S0' | 'S1') => void,
  ) {
    this.tick()
  }
  private room() {
    const a = this.world.actor(this.id)
    if (this.mapId !== a.mapId) {
      this.mapId = a.mapId
      this.reset()
    }
    return a
  }
  reset() {
    this.buffer.clear()
    this.interacting = undefined
    this.peers.clear()
    this.seed = true
  }
  using(object: string) {
    this.room()
    this.interacting = { object, until: Date.now() + 10_000 }
  }
  consume(frame?: Frame) {
    this.room()
    return this.buffer.consume(frame)
  }
  message(e: Entry) {
    this.room()
    this.buffer.message(e.actor, this.world.actor(e.actor).name, Number(e.payload.msgSeq), e.at)
  }
  private emit(s: Sense, now: number, alreadyRouted = false) {
    if (this.buffer.push(s, now) && s.level !== 'S2' && !alreadyRouted) this.wake(s.actor, s.level)
  }
  // Local facts are sampled at emission, before a later move or save can
  // change who was actually present. Speech belongs to the message stream.
  event(e: Entry, playerOnly: boolean) {
    const a = this.room()
    if (this.world.instance(a.id) || e.actor === a.id) return
    if (e.type === 'weather') {
      this.emit(
        {
          level: 'S2',
          actor: HOST,
          kind: 'weather',
          text:
            this.world.state.weather === 'rainy'
              ? '周围响起了淅沥的雨声'
              : '天气变为' + weatherNames[this.world.state.weather],
        },
        e.at,
      )
      return
    }
    if (e.mapId !== a.mapId || (playerOnly && e.actor !== HOST)) return
    const common = { actor: e.actor, kind: e.type, seq: e.seq }
    if (isDirectContact(e.type) && e.target === a.id) {
      this.emit({ ...common, level: 'S0', text: e.summary }, e.at, true)
      return
    }
    if (!e.target || !['toggle', 'write_note', 'sit', 'stand_up', 'take_item', 'place_item'].includes(e.type))
      return
    if (Array.isArray(e.payload.occupants) && e.payload.occupants.includes(a.id)) return
    const prop = this.world.rooms[a.mapId].props.find((p) => p.id === e.target)
    if (!prop) return
    const d = edge(a, prop)
    const direct =
      a.seat === prop.id ||
      (this.interacting?.object === prop.id && e.at < this.interacting.until && d <= 1.65)
    if (!direct && d > nearRadius && e.type !== 'sit' && e.type !== 'stand_up') return
    this.emit(
      { ...common, object: prop.id, level: direct ? 'S0' : d <= nearRadius ? 'S1' : 'S2', text: e.summary },
      e.at,
    )
  }
  tick(playerOnly = false, now = Date.now()) {
    const w = this.world,
      a = this.room()
    this.buffer.prune(now)
    if (w.instance(a.id)) return
    const movingSelf = w.idle.moving(a.id)
    for (const b of w.state.actors) {
      if (b === a || (playerOnly && b.id !== HOST)) continue
      const p = this.peers.get(b.id)
      const linked =
        b.following === a.id || a.following === b.id || !!(b.following && b.following === a.following)
      const silent = this.seed || linked || w.idle.moving(b.id)
      if (a.mapId !== b.mapId) {
        if (p && !silent) {
          if (p.near) this.emit({ actor: b.id, level: 'S1', kind: 'range', text: p.name + '离开了附近' }, now)
          else if (p.gate)
            this.emit({ actor: b.id, level: 'S2', kind: 'door', text: p.name + '从门口离开' }, now)
        }
        this.peers.delete(b.id)
        continue
      }
      const d = distance(a, b),
        near = d <= nearRadius,
        close = d <= closeRadius
      const gate = w.rooms[a.mapId].exits.some((g) => distance(g, b) <= 1.25)
      const moved = !p || p.x !== b.x || p.y !== b.y
      const motion = w.motion.of(b)
      const stopped =
        !motion.walking && !motion.path.length && !motion.keys.x && !motion.keys.y && !motion.jump
      const peer: Peer = { x: b.x, y: b.y, name: b.name, near, close, gate, approaching: false }
      if (!silent) {
        if (moved && near !== !!p?.near)
          this.emit(
            { actor: b.id, level: 'S1', kind: 'range', text: b.name + (near ? '走到了附近' : '离开了附近') },
            now,
          )
        else if (gate && !p?.gate)
          this.emit({ actor: b.id, level: 'S2', kind: 'door', text: b.name + '经过门口' }, now)
        // Changes caused only by the observer moving are not approaches.
        peer.approaching = close && !b.seat && ((moved && !p?.close) || !!p?.approaching)
        if (peer.approaching && stopped) {
          peer.stillSince = moved ? now : (p?.stillSince ?? now)
          if (now - peer.stillSince >= 250) {
            peer.approaching = false
            if (facing(b, a) && (!movingSelf || b.id === HOST))
              this.emit(
                { actor: b.id, level: 'S0', kind: 'approach', text: b.name + '在你身旁停下，面向你' },
                now,
              )
          }
        }
      }
      this.peers.set(b.id, peer)
    }
    this.seed = false
  }
}
