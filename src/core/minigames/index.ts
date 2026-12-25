import { ActionError } from '../actionError'
import type { Collectible, GameRecord, Weather, Zone, Action, Result } from '../../shared/model'

type Round = { activeAt: number; expires: number }
type Outcome = {
  item: Collectible | null
  caught: boolean
  first_discovery: boolean
  total_caught_by_actor: number
  progress: { unlocked: number; total: number }
}
export interface MiniGameDefinition {
  id: string
  name: string
  description: string
  mapId: Zone
  objectId: string
  action: Action
  items: Collectible[]
  cooldownMs: number
  present(outcome: Outcome): { result: Result; summary?: string; bubble: string }
  startUser(tick: number): Round
  playAgent(weather: Weather): Collectible | null
  finishUser(round: Round, tick: number, weather: Weather): Collectible | null
}

export class MiniGameRegistry {
  private definitions = new Map<string, MiniGameDefinition>()
  private records = new Map<string, GameRecord>()
  private rounds = new Map<string, Round>()
  dirty = false
  register(game: MiniGameDefinition) {
    if (this.definitions.has(game.id) || this.find(game.objectId, game.action))
      throw Error('小游戏或交互入口已注册')
    this.definitions.set(game.id, game)
    this.records.set(game.id, { collection: {}, scores: {} })
  }
  find(target: string, action: Action) {
    for (const game of this.definitions.values())
      if (game.objectId === target && game.action === action) return game
  }
  record(id: string) {
    const record = this.records.get(id)
    if (!record) throw Error('小游戏尚未注册')
    return record
  }
  restore(id: string, record: GameRecord) {
    if (this.definitions.has(id)) this.records.set(id, record)
  }
  entries() {
    return this.records.entries()
  }
  round(id: string) {
    return this.rounds.get(id)
  }
  cancel(id: string) {
    this.rounds.delete(id)
  }
  startUser(game: MiniGameDefinition, tick: number) {
    if (this.round(game.id)) throw Error('请先结束当前一局')
    this.rounds.set(game.id, game.startUser(tick))
  }
  expire(actor: string, tick: number, weather: Weather) {
    for (const [id, round] of this.rounds)
      if (tick >= round.expires) this.finishUser(this.definitions.get(id)!, actor, tick, weather)
  }
  finishUser(game: MiniGameDefinition, actor: string, tick: number, weather: Weather) {
    const round = this.round(game.id)
    if (!round) throw Error('本局已结束')
    this.cancel(game.id)
    return this.settle(game, actor, game.finishUser(round, tick, weather), Date.now())
  }
  playAgent(game: MiniGameDefinition, actor: string, weather: Weather, now = Date.now()) {
    const prev = this.record(game.id).scores[actor]
    if (prev && now - prev.lastAttempt < game.cooldownMs) {
      const left = Math.ceil((game.cooldownMs - now + prev.lastAttempt) / 1000)
      throw new ActionError('COOLDOWN', '请在 ' + left + ' 秒后再试', true, left)
    }
    return this.settle(game, actor, game.playAgent(weather), now)
  }
  private settle(game: MiniGameDefinition, actor: string, item: Collectible | null, now: number) {
    const { collection, scores } = this.record(game.id)
    const score = (scores[actor] ??= { attempts: 0, caught: 0, rare: 0, lastAttempt: 0 })
    score.attempts++
    score.lastAttempt = now
    const first = !!item && !collection[item.id]
    if (item) {
      score.caught++
      if (item.rarity === '稀有' || item.rarity === '传说') score.rare++
      const entry = (collection[item.id] ??= { first: actor, count: 0 })
      entry.count++
    }
    this.dirty = true
    return {
      caught: !!item,
      item,
      first_discovery: first,
      total_caught_by_actor: score.caught,
      progress: { unlocked: Object.keys(collection).length, total: game.items.length },
    }
  }
}
