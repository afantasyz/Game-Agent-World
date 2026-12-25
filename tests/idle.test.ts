import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { presets } from '../src/assets/home'
import { createWorld, type WorldCore } from '../src/core/world'
import { distance, exitAt, floor, grid } from '../src/core/world/path'
import { AgentRuntime } from '../src/gateway/runtime'
import type { IdleReport } from '../src/shared/agents'
import { HOST } from '../src/shared/model'
import { Store } from '../src/storage'

const [whale, star] = presets
const id = whale.id
const chair = 'obj_study_chair'
const SQL = initSQL()
let world: WorldCore
beforeEach(() => {
  // Earliest permitted start and first available walk target.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  world = createWorld([whale, star], 'sunny')
  world.online.add(id)
})
afterEach(() => {
  vi.restoreAllMocks()
})

function advance(n: number, activity: IdleReport['activity'] = 'stand') {
  for (let i = 0; i < n; i++) {
    world.tick()
    world.idle.tick(id, activity)
  }
}
const sprite = () => world.snapshot(id).actors.find((a) => a.id === id)!

it('从门口向房内轻踱步，18 秒前静立，安全走 2~4 格，不跨房或投信', () => {
  const a = world.actor(id),
    start = { x: 18, y: 7 }
  Object.assign(a, start)
  const before = world.state.eventSeq
  advance(360)
  expect(grid(a)).toEqual(start)
  for (let i = 0; i < 60; i++) {
    advance(1)
    expect(a.mapId).toBe('study_room')
    expect(exitAt(a.mapId, grid(a))).toBeUndefined()
    expect(floor(a.mapId, grid(a))).toBe(true)
  }
  expect(distance(start, a)).toBeGreaterThanOrEqual(2)
  expect(distance(start, a)).toBeLessThanOrEqual(4)
  expect(world.state.eventSeq).toBe(before)
  expect(world.log.mailbox.pending).toEqual([])
  expect(world.log.messages).toEqual([])
})

it.each([
  ['read_book', '📖'],
  ['sit_rest', '☕'],
  ['sleep', '💤'],
] as const)('%s 静默选座并显示气氛标；仅释放自己托管的座位', (activity, bubble) => {
  const a = world.actor(id)
  advance(381, activity)
  expect(sprite()).toMatchObject({ seat: chair, bubble })
  expect(world.state.objects[chair].seats).toEqual({ [id]: '9,5' })
  world.idle.cancel(id)
  expect(a.seat).toBeUndefined()
  expect(sprite().bubble).toBeUndefined()
  expect(world.state.objects[chair].seats).toEqual({})
  expect(world.log.entries.map((e) => e.type)).toEqual(['start'])
  world.execute(id, { type: 'interact', target: chair, action: 'sit' })
  advance(400, activity)
  world.idle.cancel(id)
  expect(a.seat).toBe(chair)
})

it('到达前座位被抢占时放弃，不挤走原住户', () => {
  const b = world.actor(star.id)
  Object.assign(b, { mapId: 'study_room', x: 8, y: 6 })
  advance(366, 'read_book')
  world.execute(b.id, { type: 'interact', target: chair, action: 'sit' })
  advance(50, 'read_book')
  expect(world.actor(id).seat).toBeUndefined()
  expect(world.state.objects[chair].seats).toEqual({ [b.id]: '9,5' })
  expect(world.log.entries.map((e) => e.type)).toEqual(['start', 'sit'])
})

it('用户走到 2 格内停稳才转头回应，表情短暂；牵手立即接管', () => {
  const a = world.actor(id)
  Object.assign(world.actor(HOST), { mapId: a.mapId, x: 6, y: 7 })
  world.execute(HOST, { type: 'goto', mapId: a.mapId, x: 8, y: 7 })
  advance(6)
  expect(sprite().reaction).toBeUndefined()
  advance(6)
  expect(sprite()).toMatchObject({ facing: 'left', reaction: 'happy', bubble: '✨' })
  advance(40)
  expect(sprite().reaction).toBeUndefined()
  expect(world.log.entries.map((e) => e.type)).toEqual(['start'])
  world.execute(HOST, { type: 'interact', target: id, action: 'hold_hands' })
  advance(650, 'sit_rest')
  expect(a.following).toBe(HOST)
  expect(a.seat).toBeUndefined()
  expect(sprite().bubble).toBeUndefined()
})

it('主动牵手可直接带走自动落座的伙伴，不产生额外起身事件', () => {
  advance(380, 'sit_rest')
  expect(world.actor(id).seat).toBe(chair)
  Object.assign(world.actor(HOST), { mapId: 'study_room', x: 8, y: 6 })
  world.execute(HOST, { type: 'interact', target: id, action: 'hold_hands' })
  expect(world.actor(id).following).toBe(HOST)
  expect(world.state.objects[chair].seats).toEqual({})
  expect(world.log.entries.map((e) => e.type)).toEqual(['start', 'hold_hands'])
})

it.each([true, false])('idleChoreography=%s：不唤醒环境敏感伙伴，调用模型前立刻让权', async (enabled) => {
  // sql.js allocates virtual database filenames with Math.random.
  vi.mocked(Math.random).mockRestore()
  const root = mkdtempSync(join(tmpdir(), 'world-idle-'))
  try {
    const store = new Store(await SQL, root, () => new Uint8Array())
    expect(store.settings().idleChoreography).toBe(true)
    store.change({ type: 'settings', data: { ...store.settings(), idleChoreography: enabled } })
    store.change({ type: 'template', data: { ...star, adapter: 'dsh', sensitive: true } })
    const db = new Store(await SQL, root, () => new Uint8Array())
    const save = db.open({ name: '家园', members: [id, star.id] })
    const w = save.world,
      a = w.actor(id),
      b = w.actor(star.id)
    // Step into the sensitive resident's neighbourhood, but only through idle motion.
    Object.assign(a, { x: 4, y: 5 })
    const chairProp = w.rooms.study_room.props.find((p) => p.id === chair)!
    b.mapId = a.mapId
    w.occupy(b, chairProp, chairProp.seats![0])
    const run = vi.fn(async () => ({ text: '好' }))
    const rt = new AgentRuntime(save, db, root, { bind: async () => {}, run })
    try {
      await rt.control({ op: 'online', id })
      await rt.control({ op: 'online', id: b.id })
      const before = w.state.eventSeq
      const fixed = vi.spyOn(Math, 'random').mockReturnValue(0)
      for (let i = 0; i < 375; i++) {
        w.tick()
        rt.tick()
      }
      fixed.mockRestore()
      expect(w.motion.of(a).walking).toBe(enabled)
      expect(run).not.toHaveBeenCalled()
      expect(rt.snapshot().agents.every((v) => !v.pending)).toBe(true)
      expect(w.state.eventSeq).toBe(before)
      await rt.control({ op: 'wake', id })
      expect(w.motion.of(a).walking).toBe(false)
      expect(run).toHaveBeenCalledTimes(1)
      const stopped = { x: a.x, y: a.y }
      for (let i = 0; i < 40; i++) {
        w.tick()
        rt.tick()
      }
      expect(a).toMatchObject(stopped)
    } finally {
      rt.dispose()
      save.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
