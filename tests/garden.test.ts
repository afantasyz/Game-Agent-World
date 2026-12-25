import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi, afterEach } from 'vitest'
import initSQL from 'sql.js'
import { defaults, presets } from '../src/assets/home'
import { HOST, skies } from '../src/shared/model'
import { createWorld } from '../src/core/world'
import { Store } from '../src/storage'
import { pond, odds } from '../src/core/minigames/fishing'
import { MiniGameRegistry } from '../src/core/minigames'
import { GameToolExecutor } from '../src/core/tools'

const id = presets[0].id
const fish = { type: 'interact', target: pond.objectId, action: 'fish' } as const
afterEach(() => {
  vi.restoreAllMocks()
})
it('自动演进按有效 tick 计时，手动覆盖重置；自然播报 P2 跨区域全员投递', () => {
  const w = createWorld(presets, 'sunny')
  w.climate.reset({ weatherMode: 'auto', weatherMinutes: 1 })
  const advance = (n: number) => {
    while (n--) w.tick()
  }
  advance(1199)
  w.paused = true
  advance(30)
  expect(w.climate.remaining).toBe(1)
  w.paused = false
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  advance(1199)
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  advance(1199)
  expect(w.state.weather).toBe('rainy')
  expect(w.log.entries.filter((e) => e.type === 'weather')).toHaveLength(1)
  w.tick()
  expect(['cloudy', 'sunny']).toContain(w.state.weather)
  expect(w.log.entries.at(-1)).toMatchObject({ type: 'weather', payload: { automatic: true } })
  const deliveries = w.log.mailbox.pending.filter((d) => d.event.payload.automatic)
  expect(deliveries.map((d) => d.id)).toEqual(presets.map((p) => p.id))
  expect(deliveries.every((d) => d.priority === 2 && d.wake)).toBe(true)
  w.execute(HOST, { type: 'climate', weatherMode: 'manual', weatherMinutes: 1 })
  advance(2400)
  expect(w.climate.remaining).toBe(1200)
})
it('小游戏入口与战绩隔离；四种天气各自为 100%，晴日金鲤翻倍、限定种互斥', () => {
  const games = new MiniGameRegistry()
  games.register(pond)
  expect(games.find(pond.objectId, 'fish')).toBe(pond)
  expect(() => games.register(pond)).toThrow()
  games.register({ ...pond, id: 'second', objectId: 'another' })
  expect(games.record(pond.id)).not.toBe(games.record('second'))
  expect(pond.items).toHaveLength(8)
  for (const sky of skies) {
    const weights = odds(sky)
    expect(pond.items.reduce((sum, item) => sum + weights[item.id], 0)).toBe(100)
    expect(weights.loach_rain > 0).toBe(sky === 'rainy')
    expect(weights.crab_tiny > 0).toBe(['rainy', 'cloudy'].includes(sky))
    expect(weights.koi_starlight > 0).toBe(sky === 'night_clear')
    expect(weights.koi_gold).toBe(odds('cloudy').koi_gold * (sky === 'sunny' ? 2 : 1))
  }
  vi.spyOn(Math, 'random').mockReturnValue(0.85)
  expect(games.playAgent(pond, id, 'rainy', 1000).caught).toBe(false)
  expect(() => games.playAgent(pond, id, 'rainy', 15999)).toThrow()
  expect(games.playAgent(pond, id, 'rainy', 16000).caught).toBe(false)
})
it('用户抢竿、超时与取消不写事件；最后一个有效 tick 可提竿且只结算一次', () => {
  const w = createWorld([], 'sunny')
  w.execute(HOST, { type: 'pond' })
  const before = w.state.eventSeq
  vi.spyOn(Math, 'random').mockReturnValue(0)
  w.execute(HOST, fish)
  expect(w.execute(HOST, { type: 'reel' }).caught).toBe(false)
  w.execute(HOST, fish)
  for (let i = 0; i < 66; i++) w.tick()
  expect(w.games.round(pond.id)).toBeUndefined()
  w.execute(HOST, fish)
  w.execute(HOST, { type: 'cancelFishing' })
  expect(w.state.eventSeq).toBe(before)
  w.execute(HOST, fish)
  for (let i = 0; i < 65; i++) w.tick()
  expect(w.execute(HOST, { type: 'reel' })).toMatchObject({ caught: true, first_discovery: true })
  expect(w.execute(HOST, { type: 'reel' }).caught).toBe(false)
  expect(w.snapshot(HOST).pond.scores[HOST]).toMatchObject({ caught: 1, attempts: 3 })
})
it('v4 → v5 → v6 保留天气、消息与角色；用户与 Agent 共享图鉴、统计及冷却跨重开', async () => {
  const SQL = await initSQL(),
    root = mkdtempSync(join(tmpdir(), 'pond-unit-'))
  try {
    const store = new Store(SQL, root, () => new Uint8Array())
    store.change({ type: 'settings', data: { ...defaults, weather: 'rainy', weatherMinutes: 8 } })
    const original = store.open({ name: '水边', members: [id] })
    expect(original.world.climate.view()).toMatchObject({ weatherMode: 'auto', weatherMinutes: 8 })
    original.world.send(HOST, 'area', '老家园')
    original.close()
    const file = join(root, 'saves', original.id, 'world.sqlite')
    const legacy = new SQL.Database(readFileSync(file))
    legacy.run(
      'DROP TABLE character_inventories;DROP TABLE minigame_records;ALTER TABLE save_meta DROP COLUMN weather_mode;ALTER TABLE save_meta DROP COLUMN weather_minutes;ALTER TABLE save_meta DROP COLUMN weather_remaining;PRAGMA user_version=4;',
    )
    writeFileSync(file, legacy.export())
    legacy.close()
    const save = store.open({ id: original.id }),
      w = save.world
    expect(w.state.weather).toBe('rainy')
    expect(w.climate.weatherMode).toBe('manual')
    expect(save.logs({ kind: 'messages' })[0]).toMatchObject({ content: '老家园' })
    w.execute(HOST, { type: 'climate', weatherMode: 'auto', weatherMinutes: 3 })
    w.execute(HOST, { type: 'pond' })
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    w.execute(HOST, fish)
    for (let i = 0; i < 50; i++) w.tick()
    const item = w.execute(HOST, { type: 'reel' }).item!
    expect(item.rarity).toBe('稀有')
    Object.assign(w.actor(id), { mapId: 'courtyard', x: 15, y: 9 })
    const play = () =>
      new GameToolExecutor(save, id, new AbortController().signal, 5).execute('world_interact', {
        target_entity_id: pond.objectId,
        action: 'fish',
      })
    expect(await play()).toMatchObject({
      caught: true,
      item,
      first_discovery: false,
      total_caught_by_actor: 1,
      pond_collection_progress: { unlocked: 1, total: 8 },
    })
    await expect(play()).rejects.toThrow('秒')
    save.close()
    const restored = store.open({ id: save.id })
    const s = restored.world.snapshot(HOST)
    expect(s.inventory).toEqual([{ slot: 0, itemId: 'item_fish_gold', count: 1 }])
    expect(restored.world.inventory.slots(id)).toEqual(s.inventory)
    expect(s.pond.collection[item.id]).toEqual({ count: 2, first: HOST })
    expect(s.pond.scores[id].rare).toBe(1)
    expect(s.pond.scores[HOST].rare).toBe(1)
    expect(restored.world.climate.remaining).toBe(3550)
    expect(() => restored.world.execute(id, fish)).toThrow('秒')
    restored.close()
    const db = new SQL.Database(readFileSync(file))
    expect(db.exec('PRAGMA user_version')[0].values[0][0]).toBe(7)
    db.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
