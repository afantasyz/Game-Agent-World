import { ActionError } from '../actionError'
import { HOST } from '../../shared/model'
import type { Room, Actor, Point, Position, State, Direction, Prop } from '../../shared/model'
import type { Chronicle } from '../chronicle'
import { closest, distance, exitAt, floor, grid, route } from './path'

type Motion = { keys: Point; path: Position[]; walking: boolean; jump: number; trail: Point[] }
export const walkStep = 0.225
export const face = (x: number, y: number): Direction =>
  Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up'
export class Movement {
  hostSpeed = 1
  private motions = new Map<string, Motion>()
  constructor(
    private state: State,
    private log: Chronicle,
    private rooms: Record<string, Room>,
  ) {}
  of(a: Actor) {
    if (!this.motions.has(a.id)) this.stop(a)
    return this.motions.get(a.id)!
  }
  stop(a: Actor) {
    this.motions.set(a.id, { keys: { x: 0, y: 0 }, path: [], walking: false, jump: 0, trail: [] })
  }
  check(a: Actor) {
    if (a.seat) throw new ActionError('SEATED', '请先起身')
    if (a.following) throw new ActionError('FOLLOWING', '请先松手')
  }
  walk(a: Actor, p: Point) {
    const m = this.of(a)
    if (p.x || p.y) this.check(a)
    m.path = []
    m.keys = { x: p.x, y: p.y }
  }
  goto(a: Actor, to: Position, approach?: Prop | Point) {
    this.check(a)
    const m = this.of(a)
    m.path = route(a, to, this.rooms, approach)
    m.keys = { x: 0, y: 0 }
  }
  private move(a: Actor, x: number, y: number) {
    const m = this.of(a)
    if (!x && !y) return
    a.facing = face(x, y)
    for (const axis of ['x', 'y'] as const) {
      const d = axis === 'x' ? x : y
      if (!d) continue
      const v = a[axis] + d
      const q = grid({ ...a, [axis]: v })
      const gate = exitAt(a.mapId, q, this.rooms)
      if (gate) {
        const from = a.mapId
        Object.assign(a, gate.to, { facing: gate.face })
        this.log.add(
          a,
          'move',
          a.name + ' 从' + this.rooms[from].name + '进入' + this.rooms[a.mapId].name,
          a.mapId,
          {
            from,
          },
        )
        while (m.path[0]?.mapId === from) m.path.shift()
        m.walking = true
        return
      }
      if (floor(a.mapId, q, this.rooms)) {
        a[axis] = v
        m.walking = true
      }
    }
  }
  private follow(b: Actor, a: Actor, prev: Position) {
    const m = this.of(b)
    m.walking = false
    // A narrow entry may have fewer free tiles than the group. Keep the
    // party on walkable ground even then; never abort the simulation tick.
    const regroup = () => {
      const avoid = this.state.actors.filter((other) => other !== b && other.mapId === a.mapId)
      try {
        Object.assign(b, closest(a.mapId, a, avoid, this.rooms))
      } catch {
        Object.assign(b, grid(a))
      }
      m.trail = []
    }
    if (b.mapId !== a.mapId) {
      const from = b.mapId
      regroup()
      Object.assign(b, { mapId: a.mapId, facing: a.facing })
      this.log.add(b, 'move', b.name + ' 跟随' + a.name + '进入' + this.rooms[a.mapId].name, a.id, { from })
      return
    }
    if (distance(prev, a) > 0) m.trail.push({ x: prev.x, y: prev.y })
    // Follow the leader's footsteps, including around furniture corners.
    while (m.trail.length && distance(b, m.trail[0]) < 0.01) m.trail.shift()
    if (!m.trail.length && distance(a, b) < 0.35) regroup()
    if (m.trail.length < 5 && distance(a, b) <= 1.05) return
    let q = m.trail[0] ?? a
    if (distance(b, q) > 1.5) {
      try {
        q = route(b, { ...grid(q), mapId: b.mapId }, this.rooms)[0]
      } catch {
        // A Mod may split the room into disconnected floor areas.
        return regroup()
      }
    }
    const t = Math.min(1, (walkStep * 1.4) / Math.max(0.001, distance(b, q)))
    this.move(b, (q.x - b.x) * t, (q.y - b.y) * t)
    if (!m.walking || m.trail.length > 14) regroup()
  }
  tick(speedFor?: (a: Actor) => number | undefined) {
    for (const a of this.state.actors) {
      const m = this.of(a)
      if (m.jump) m.jump--
      if (a.following) continue
      m.walking = false
      if (a.seat) continue
      // Repeat collision-safe substeps, including hand-holding, without accelerating the world.
      const multiplier = speedFor?.(a)
      if (multiplier === 0) continue
      const speed = walkStep * (multiplier ?? 1)
      const rate = multiplier === undefined && a.id === HOST ? this.hostSpeed : 1
      for (let i = 0; i < rate; i++) {
        const prev = { x: a.x, y: a.y, mapId: a.mapId }
        const { x, y } = m.keys
        if (x || y) {
          const t = speed / Math.hypot(x, y)
          this.move(a, x * t, y * t)
        } else if (m.path.length) {
          // Carry the remainder through corners without accelerating at a turn.
          let remaining = speed
          while (m.path.length && remaining > 0) {
            const next = m.path[0],
              d = distance(next, a)
            const t = d <= remaining ? 1 : remaining / d
            this.move(a, (next.x - a.x) * t, (next.y - a.y) * t)
            if (m.path[0] !== next || d > remaining) break
            m.path.shift()
            if (multiplier === undefined) break
            remaining -= d
          }
        }
        if (a.partners) {
          // Each follower picks up the preceding resident's trail, not the same tile.
          let leader = a,
            origin = prev
          for (const id of a.partners) {
            const b = this.state.actors.find((actor) => actor.id === id)!
            const old = { x: b.x, y: b.y, mapId: b.mapId }
            this.follow(b, leader, origin)
            origin = old
            leader = b
          }
        }
        if (prev.mapId !== a.mapId) break
      }
    }
  }
}
