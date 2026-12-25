import type { IdleReport } from '../../shared/agents'
import { HOST, type Actor, type Point, type Prop, type SpriteState } from '../../shared/model'
import type { WorldCore } from '../world'
import { face } from './motion'
import { distance, floor, grid } from './path'

type Activity = IdleReport['activity']
type Seat = { prop: Prop; place: NonNullable<Prop['seats']>[number] }
type Trip = { path: Point[]; seat?: Seat }
type Rest = {
  activity: Activity
  next: number
  near: boolean
  trip?: Trip
  seated?: { propId: string; from: Point }
  mood?: { bubble: string; reaction?: SpriteState['reaction']; until: number }
}
const directions = ['up', 'right', 'down', 'left'] as const
const offsets = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
]
const delay = () => 360 + Math.floor(Math.random() * 241)

// Driven by the runtime only while an online resident is idle. Never put an idle
// trip in Movement's normal path queue: cancellation must not stop a real walk.
export class IdleChoreographer {
  private resting = new Map<string, Rest>()
  private movedAt = new Map<string, number>()
  onChange?: (before: Actor, after: Actor) => void

  constructor(private world: WorldCore) {}

  moving(id: string) {
    return this.world.state.tick - (this.movedAt.get(id) ?? -Infinity) <= 10
  }
  effect(id: string) {
    const mood = this.resting.get(id)?.mood
    return mood && mood.until > this.world.state.tick ? mood : undefined
  }
  private notify(before: Actor, a: Actor) {
    const moved = before.x !== a.x || before.y !== a.y || before.seat !== a.seat
    if (!moved && before.facing === a.facing) return
    if (moved) this.movedAt.set(a.id, this.world.state.tick)
    this.onChange?.(before, a)
  }
  cancel(id: string) {
    const rest = this.resting.get(id)
    if (!rest) return
    this.resting.delete(id)
    const a = this.world.actor(id)
    const m = this.world.motion.of(a)
    if (rest.trip && !m.path.length && !m.keys.x && !m.keys.y) m.walking = false
    // Only release seats we acquired. Explicit seats belong to the player/Agent.
    if (rest.seated && a.seat === rest.seated.propId) {
      const before = { ...a }
      const from = rest.seated.from
      const exits = offsets.map((d) => ({ x: a.x + d.x, y: a.y + d.y }))
      const clear = [from, ...exits].find((p) => this.safe(a, p))
      this.world.vacate(a, clear ?? from)
      this.notify(before, a)
    }
  }
  private safe(a: Actor, p: Point) {
    const { rooms, state } = this.world
    return (
      floor(a.mapId, p, rooms) &&
      rooms[a.mapId].exits.every((g) => distance(g, p) > 1) &&
      state.actors.every((b) => b === a || b.mapId !== a.mapId || distance(p, b) >= 0.85)
    )
  }
  private free({ prop, place }: Seat) {
    return !Object.values(this.world.state.objects[prop.id].seats!).includes(place.x + ',' + place.y)
  }
  // A small local breadth-first search. Wanderers stop 2–4 tiles away;
  // readers take the shortest safe approach to an available seat.
  private plan(a: Actor, seekSeat: boolean): Trip | undefined {
    const { props } = this.world.rooms[a.mapId]
    const seats = seekSeat
      ? props
          .flatMap((prop) => (prop.seats ?? []).map((place) => ({ prop, place })))
          .filter((seat) => distance(a, seat.place) <= 10 && this.free(seat))
          .sort((l, r) => distance(a, l.place) - distance(a, r.place))
      : []
    if (seekSeat && !seats.length) return
    const start = grid(a)
    const queue: Point[][] = [[start]]
    const seen = new Set([start.x + ',' + start.y])
    const options: Point[][] = []
    for (const path of queue) {
      const p = path.at(-1)!
      if (seekSeat) {
        const seat = seats.find((s) => distance(p, s.place) <= 1.65)
        if (seat && this.safe(a, p)) return { path, seat }
      } else if (distance(a, p) >= 2 && distance(a, p) <= 4) options.push(path)
      if (path.length > (seekSeat ? 8 : 4)) continue
      for (const d of offsets) {
        const q = { x: p.x + d.x, y: p.y + d.y },
          key = q.x + ',' + q.y
        if (seen.has(key)) continue
        seen.add(key)
        if (this.safe(a, q)) queue.push([...path, q])
      }
    }
    if (options.length) return { path: options[Math.floor(Math.random() * options.length)] }
  }
  private mood(rest: Rest) {
    const { activity } = rest
    rest.mood = {
      bubble:
        activity === 'read_book' ? '📖' : activity === 'sleep' ? '💤' : activity === 'sit_rest' ? '☕' : '🎵',
      reaction: activity === 'read_book' ? 'reading' : undefined,
      until: this.world.state.tick + 36,
    }
  }
  private step(a: Actor, rest: Rest, trip: Trip) {
    const { path, seat } = trip
    if (path.length && distance(a, path[0]) < 0.001) path.shift()
    const next = path[0]
    if (next && this.safe(a, next) && (!seat || this.free(seat))) {
      const dx = next.x - a.x,
        dy = next.y - a.y
      const fraction = Math.min(1, 0.12 / Math.hypot(dx, dy))
      a.facing = face(dx, dy)
      a.x += dx * fraction
      a.y += dy * fraction
      this.world.motion.of(a).walking = true
      return
    }
    rest.trip = undefined
    if (!next && seat && this.free(seat)) {
      rest.seated = { propId: seat.prop.id, from: grid(a) }
      this.world.occupy(a, seat.prop, seat.place)
      this.mood(rest)
    }
  }
  tick(id: string, activity: Activity) {
    const w = this.world,
      a = w.actor(id),
      m = w.motion.of(a)
    if (
      id === HOST ||
      w.instance(id) ||
      w.paused ||
      !w.online.has(id) ||
      a.following ||
      a.partner ||
      m.keys.x ||
      m.keys.y ||
      m.path.length ||
      m.jump
    )
      return this.cancel(id)
    const now = w.state.tick
    let rest = this.resting.get(id)
    if (rest?.activity !== activity) {
      this.cancel(id)
      rest = { activity, next: now + delay(), near: false }
      this.resting.set(id, rest)
    }
    const user = w.actor(HOST)
    const hostMotion = w.motion.of(user)
    const near =
      user.mapId === a.mapId &&
      distance(a, user) <= 2 &&
      !hostMotion.walking &&
      !hostMotion.keys.x &&
      !hostMotion.keys.y &&
      !hostMotion.path.length &&
      !hostMotion.jump
    const greet = near && !rest.near
    rest.near = near
    if (!greet && !rest.trip && now < rest.next) return
    const before = { ...a }
    if (greet) {
      rest.trip = undefined
      rest.next = now + delay()
      a.facing = face(user.x - a.x, user.y - a.y)
      rest.mood = { bubble: '✨', reaction: 'happy', until: now + 32 }
    } else if (rest.trip) {
      this.step(a, rest, rest.trip)
    } else {
      rest.next = now + delay()
      if (!a.seat && !near) {
        if (activity !== 'stand' || Math.random() < 0.6) rest.trip = this.plan(a, activity !== 'stand')
        if (!rest.trip && activity === 'stand') a.facing = directions[(directions.indexOf(a.facing) + 1) % 4]
      }
      if (!rest.trip) this.mood(rest)
    }
    this.notify(before, a)
  }
}
