import { ARENA, arena } from '../../../shared/defense'
import type { Point } from '../../../shared/model'
import { closest, distance, floor, localPath } from '../../world/path'

const battlefield = { [ARENA]: arena }
const key = (p: Point) => p.y * arena.width + p.x
export const xy = (p: Point) => ({ x: p.x, y: p.y })

// Spectators and fallen allies don't occupy cells. Take a fresh snapshot for each
// command so another player's move can't leave a stale path through a unit.
export class BattleGrid {
  private blocked: Set<number>
  constructor(private units: Point[]) {
    this.blocked = new Set(units.map(key))
  }
  spawn(p: Point) {
    return this.blocked.has(key(p)) ? closest(ARENA, p, this.units, battlefield) : xy(p)
  }
  path(from: Point, to: Point, reach = 0) {
    if (distance(from, to) <= reach) return []
    return localPath(ARENA, from, to, battlefield, reach ? to : undefined, this.blocked, reach)
  }
  reachable(from: Point, steps: number) {
    const seen = new Set(this.blocked)
    const queue = [xy(from)]
    let left = 0
    for (let i = 0; i < steps; i++) {
      const end = queue.length
      while (left < end) {
        const { x, y } = queue[left++]
        for (const tile of [
          { x: x + 1, y },
          { x: x - 1, y },
          { x, y: y + 1 },
          { x, y: y - 1 },
        ]) {
          if (seen.has(key(tile)) || !floor(ARENA, tile, battlefield)) continue
          seen.add(key(tile))
          queue.push(tile)
        }
      }
    }
    return queue.slice(1)
  }
}
