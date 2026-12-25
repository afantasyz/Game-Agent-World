import { ActionError } from '../actionError'
import { rooms as base } from '../../assets/home'
import type { Point, Position, Prop, Zone } from '../../shared/model'
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export const grid = (p: Point) => ({ x: Math.round(p.x), y: Math.round(p.y) })
export const propReach = 1.65,
  personReach = 1.8
export function edge(p: Point, o: Prop) {
  return Math.hypot(Math.max(0, o.x - p.x, p.x - o.x - o.w + 1), Math.max(0, o.y - p.y, p.y - o.y - o.h + 1))
}
export const exitAt = (zone: Zone, p: Point, rooms = base) =>
  rooms[zone].exits.find((e) => e.x === p.x && e.y === p.y)
export function floor(zone: Zone, { x, y }: Point, rooms = base) {
  const room = rooms[zone]
  return (
    x >= 1 &&
    y >= 1 &&
    x < room.width - 1 &&
    y < room.height - 1 &&
    !room.props.some((o) => edge({ x, y }, o) === 0)
  )
}
export function closest(zone: Zone, p: Point, avoid: Point[] = [], rooms = base) {
  let best: Point | undefined
  for (let y = 1; y < rooms[zone].height - 1; y++)
    for (let x = 1; x < rooms[zone].width - 1; x++) {
      const q = { x, y }
      if (
        (!best || distance(p, q) < distance(p, best)) &&
        floor(zone, q, rooms) &&
        avoid.every((a) => distance(q, a) >= 0.85)
      )
        best = q
    }
  if (!best) throw new ActionError('NO_PATH', '附近没有空位', true)
  return best
}

function nextZone(from: Zone, to: Zone, rooms: typeof base) {
  const queue: Zone[][] = [[from]],
    seen = new Set<Zone>([from])
  while (queue.length) {
    const path = queue.shift()!
    for (const {
      to: { mapId },
    } of rooms[path.at(-1)!].exits) {
      if (mapId === to) return path[1] ?? to
      if (!seen.has(mapId)) {
        seen.add(mapId)
        queue.push([...path, mapId])
      }
    }
  }
  throw new ActionError('NO_PATH', '没有连通的出口')
}

// Only the intended gate is walkable, so paths cannot accidentally leave a room.
export function localPath(
  zone: Zone,
  start: Point,
  end: Point,
  rooms: typeof base,
  approach?: Prop | Point,
  blocked?: ReadonlySet<number>,
  reach = personReach,
): Point[] | undefined {
  type Node = Point & { cost: number; rank: number; parent?: Node }
  // Any walkable interaction cell is a goal, not just the nearest corner
  // (which may be blocked or on the other side of a wall).
  const gap = (p: Point) =>
    !approach
      ? Math.abs(p.x - end.x) + Math.abs(p.y - end.y)
      : 'w' in approach
        ? edge(p, approach) - propReach
        : distance(p, approach) - reach
  const key = (p: Point) => p.y * rooms[zone].width + p.x
  const open: Node[] = [{ ...grid(start), cost: 0, rank: 0 }],
    seen = new Set<number>()
  while (open.length) {
    open.sort((a, b) => b.rank - a.rank)
    const cur = open.pop()!
    if (seen.has(key(cur))) continue
    seen.add(key(cur))
    if (gap(cur) <= 0) {
      const result: Point[] = []
      for (let n: Node | undefined = cur; n; n = n.parent) result.unshift({ x: n.x, y: n.y })
      if (result.length > 1 && distance(result[0], start) < 0.001) result.shift()
      return result
    }
    for (const [dx, dy] of [
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
    ]) {
      const x = cur.x + dx,
        y = cur.y + dy
      const intendedGate = !approach && x === end.x && y === end.y && exitAt(zone, end, rooms)
      if (!intendedGate && !floor(zone, { x, y }, rooms)) continue
      if (!seen.has(key({ x, y })) && !blocked?.has(key({ x, y })))
        open.push({
          x,
          y,
          cost: cur.cost + 1,
          rank: cur.cost + 1 + Math.max(0, gap({ x, y })),
          parent: cur,
        })
    }
  }
}
export function route(from: Position, to: Position, rooms = base, approach?: Prop | Point): Position[] {
  if (!Object.hasOwn(rooms, to.mapId) || !Object.hasOwn(rooms, from.mapId))
    throw Error('未知区域或资源包未启用')
  let p = from
  const result: Position[] = []
  while (p.mapId !== to.mapId) {
    const next = nextZone(p.mapId, to.mapId, rooms)
    const gates = rooms[p.mapId].exits.filter((e) => e.to.mapId === next)
    const candidates = gates
      .map((g) => ({ g, path: localPath(p.mapId, p, g, rooms) }))
      .filter((a) => a.path)
      .sort((a, b) => a.path!.length - b.path!.length)
    if (!candidates.length) throw new ActionError('NO_PATH', '出口被挡住了', true)
    const { g, path } = candidates[0]
    result.push(...path!.map((q) => ({ ...q, mapId: p.mapId })))
    p = g.to
  }
  const tail = localPath(p.mapId, p, to, rooms, approach)
  if (!tail) throw new ActionError('NO_PATH', '这里走不过去')
  return result.concat(tail.map((q) => ({ ...q, mapId: to.mapId })))
}
