import {
  arena,
  jobs,
  monsters,
  phaseNames,
  roleNames,
  type BattleStatus,
  type DefenseFX,
  type EnemyKind,
  type FighterView,
  type Job,
  type Phase,
  type SkillId,
} from '../../../shared/defense'
import type { Actor, Point } from '../../../shared/model'
import { distance } from '../../world/path'
import type { Movement } from '../../world/motion'
import { BattleGrid, xy } from './board'
import { BattleTimeline } from './timeline'

// 20 Hz is only the animation clock. Nothing advances while players think.
const enemyTicks = 30
const waves: EnemyKind[][] = [
  ['mob', 'mob', 'mob', 'mob'],
  ['mob', 'mob', 'mob', 'mob', 'elite', 'elite'],
  ['mob', 'mob', 'mob', 'elite', 'boss'],
]

export type Fighter = {
  actor: Actor
  role: Job
  hp: number
  shield: number
  shieldTurns: number
  charged: boolean
  cd: Partial<Record<SkillId, number>>
  canMove: boolean
  canAct: boolean
}
export type Enemy = Point & {
  id: string
  alias: string
  kind: EnemyKind
  hp: number
  target?: string
  taunt: number
  shockTurn?: number
}
type Flash = Omit<DefenseFX, 'progress'> & { start: number; duration: number }

function fighter(actor: Actor, role: Job): Fighter {
  return {
    actor,
    role,
    hp: jobs[role].hp,
    shield: 0,
    shieldTurns: 0,
    charged: false,
    cd: {},
    canMove: false,
    canAct: false,
  }
}
export function actionPoints(f: Fighter) {
  return { can_move: f.canMove, can_act: f.canAct, acted: !f.canMove && !f.canAct }
}
function pass(f: Fighter) {
  f.canAct = f.canMove = false
}

export class DefenseBattle {
  readonly fighters = new Map<string, Fighter>()
  readonly enemies: Enemy[] = []
  private flashes: Flash[] = []
  phase: Phase = 'ready'
  turn = 0
  // Monotonic across rematches, independent of the temporary mailbox cursor.
  turnRevision = 0
  wave = 0
  kills = 0
  tokens = 1
  private now = 0
  private elapsed = 0
  private serial = 0
  private cancelled?: string
  constructor(
    readonly timeline: BattleTimeline,
    readonly motion: Movement,
  ) {}

  get running() {
    return this.phase === 'player_turn' || this.phase === 'enemy_turn'
  }
  get summary() {
    const outcome = this.phase === 'victory' || this.phase === 'defeat' ? phaseNames[this.phase] : '中途退出'
    return this.cancelled ?? outcome + ' · 抵达第 ' + this.wave + ' 波 · 击败 ' + this.kills + ' 只敌人'
  }
  add(actor: Actor, role: Job) {
    const f = fighter(actor, role)
    Object.assign(actor, this.grid().spawn(jobs[role].start))
    f.canMove = f.canAct = this.phase === 'player_turn'
    this.fighters.set(actor.id, f)
  }
  remove(id: string) {
    if (!this.fighters.delete(id)) return
    for (const e of this.enemies)
      if (e.target === id) {
        e.target = undefined
        e.taunt = 0
      }
    if (!this.running) return
    if (!this.fighters.size) {
      // Voluntary retreat is not a wipe. A spectator may stay for the next party.
      this.cancelled = this.summary
      this.reset()
    } else if (!this.living().length) this.end('defeat')
    else this.advanceIfDone()
  }
  inShockZone(id: string) {
    const f = this.fighters.get(id)
    return !!f?.hp && this.enemies.some((e) => e.shockTurn === this.turn && distance(e, f.actor) <= 2.5)
  }
  living() {
    return [...this.fighters.values()].filter((f) => f.hp > 0)
  }
  grid() {
    return new BattleGrid([...this.living().map((f) => f.actor), ...this.enemies])
  }
  reachable(id: string) {
    const f = this.fighters.get(id)
    return f?.canMove ? this.grid().reachable(f.actor, jobs[f.role].move) : []
  }
  private reset() {
    this.phase = 'ready'
    this.turn = this.wave = this.kills = this.serial = this.elapsed = 0
    this.enemies.length = this.flashes.length = 0
    this.tokens = 1
    for (const f of this.fighters.values()) {
      this.motion.stop(f.actor)
      Object.assign(f, fighter(f.actor, f.role))
      Object.assign(f.actor, jobs[f.role].start)
      this.timeline.approaching(f.actor, [])
      this.timeline.drain(f.actor.id)
    }
  }
  start() {
    if (this.running) throw Error('挑战已经开始')
    if (!this.fighters.size) throw Error('请先选择战斗职业')
    this.reset()
    this.cancelled = undefined
    this.timeline.log('start', '守卫战开始')
    this.beginTurn()
  }
  cancel() {
    if (!this.running) throw Error('当前没有进行中的挑战')
    this.cancelled = '已取消 · 抵达第 ' + this.wave + ' 波 · 击败 ' + this.kills + ' 只敌人'
    this.reset()
    this.timeline.log('cancel', '挑战取消，已回到准备区')
  }
  private spawn() {
    const batch = waves[this.wave++]
    const offset = Math.floor(Math.random() * 4)
    for (const [i, kind] of batch.entries()) {
      const corner = (i + offset) % 4
      // A second enemy at a corner uses a disjoint range of edge cells.
      const along = i < 4 ? Math.floor(Math.random() * 3) : 3 + Math.floor(Math.random() * 2)
      const horizontal = Math.random() < 0.5
      const x =
        (corner % 2 === 0 ? 1 : arena.width - 2) + (horizontal ? (corner % 2 === 0 ? along : -along) : 0)
      const y = (corner < 2 ? 1 : arena.height - 2) + (horizontal ? 0 : corner < 2 ? along : -along)
      const n = ++this.serial
      const e: Enemy = {
        id: kind === 'boss' ? 'e_boss' : 'e_' + kind + '_' + n,
        alias: 'e' + n,
        kind,
        ...this.grid().spawn({ x, y }),
        hp: monsters[kind].hp,
        taunt: 0,
      }
      this.enemies.push(e)
    }
    this.timeline.log('wave', '第 ' + this.wave + ' 波 · ' + batch.length + ' 只敌人出现')
    if (batch.includes('boss')) this.timeline.log('boss', '暗夜星核领主登场！')
  }
  hit(f: Fighter, e: Enemy, power: number) {
    const damage = Math.min(e.hp, power)
    e.hp -= damage
    if (!e.hp) {
      this.kills++
      this.enemies.splice(this.enemies.indexOf(e), 1)
      this.timeline.log('kill', f.actor.name + ' 击败了' + monsters[e.kind].name, e.id, f.actor.id)
    }
    return { id: e.id, damage, hp: e.hp, killed: !e.hp }
  }
  private end(phase: 'victory' | 'defeat') {
    this.phase = phase
    for (const f of this.fighters.values()) pass(f)
    for (const e of this.enemies) e.shockTurn = undefined
    this.timeline.log(phase, this.summary)
  }
  private target(e: Enemy) {
    const alive = this.living()
    const tank = alive.find((f) => f.role === 'tank')
    if (tank && (e.taunt > 0 || distance(tank.actor, e) <= (tank.shieldTurns ? 7 : 5))) return tank
    const nearest = alive.sort((a, b) => distance(a.actor, e) - distance(b.actor, e))[0]
    if (nearest && distance(nearest.actor, e) <= 2.5) return nearest
    return alive.find((f) => f.role === 'producer') ?? nearest
  }
  nearby(a: Actor, line: string) {
    for (const f of this.fighters.values())
      if (f.actor !== a && distance(f.actor, a) <= 5) this.timeline.perceive(f.actor.id, line)
  }
  flash(kind: DefenseFX['kind'], from: Point, to: Point = from, duration = 12) {
    this.flashes.push({ kind, from: xy(from), to: xy(to), start: this.now, duration })
  }
  effects(): DefenseFX[] {
    return this.flashes.map(({ start, duration, ...fx }) => ({
      ...fx,
      progress: (this.now - start) / duration,
    }))
  }
  private hurt(e: Enemy, f: Fighter, power: number) {
    const before = f.hp,
      spec = jobs[f.role]
    const amount = Math.round(power * (1 - spec.armor))
    const blocked = Math.min(amount, f.shield)
    f.shield -= blocked
    f.hp = Math.max(0, before - amount + blocked)
    const a = f.actor
    this.flash('hit', e, a, 6)
    this.nearby(a, a.name + ' 受到 ' + e.id + ' 攻击，HP ' + f.hp)
    if (f.role === 'producer')
      this.timeline.log('producer_hit', '生产者遇袭！HP ' + f.hp + '/' + spec.hp, a.id, e.id)
    if (!f.hp) {
      pass(f)
      this.timeline.log('down', a.name + '（' + roleNames[f.role] + '）阵亡', a.id, e.id)
    } else if (before >= spec.hp * 0.35 && f.hp < spec.hp * 0.35)
      this.timeline.log('low_hp', a.name + ' 血量告急：' + f.hp + '/' + spec.hp, a.id, e.id)
    if (!f.hp && (f.role === 'producer' || !this.living().length)) this.end('defeat')
  }
  private beginTurn() {
    this.phase = 'player_turn'
    this.turn++
    this.turnRevision++
    for (const f of this.living()) {
      f.canAct = f.canMove = true
      if (this.turn === 1) continue
      for (const id of jobs[f.role].skills) if (f.cd[id]) f.cd[id] = f.cd[id] - 1
      if (f.shieldTurns && --f.shieldTurns === 0) f.shield = 0
      if (f.role === 'producer') this.tokens = Math.min(6, this.tokens + 1)
    }
    for (const e of this.enemies) if (e.taunt) e.taunt--
    if (!this.enemies.length) this.spawn()
    this.updateThreats()
    this.timeline.log('turn', '第 ' + this.turn + ' 回合 · 我方行动')
  }
  private updateThreats() {
    for (const e of this.enemies) e.target = this.target(e)?.actor.id
    for (const f of this.living()) this.timeline.approaching(f.actor, this.enemies)
  }
  requireTurn(f: Fighter) {
    if (!this.running) throw Error('请先开始挑战')
    if (!f.hp) throw Error('已阵亡，等待本局结束')
    if (this.phase !== 'player_turn') throw Error('敌方回合，请等待我方行动')
    if (actionPoints(f).acted) throw Error('本回合已结束')
  }
  finishTurn(f: Fighter, team = false) {
    if (team) {
      if (this.phase !== 'player_turn') throw Error('当前不是我方回合')
      for (const ally of this.living()) pass(ally)
    } else {
      this.requireTurn(f)
      pass(f)
    }
    this.advanceIfDone()
  }
  // Settle once, after a command has spent ALL its points (including auto-aim).
  advanceIfDone() {
    if (this.phase !== 'player_turn') return
    if (!this.enemies.length && this.wave === waves.length) return this.end('victory')
    this.updateThreats()
    if (this.living().some((f) => f.canMove || f.canAct)) return
    this.phase = 'enemy_turn'
    this.elapsed = 0
    // The warning was placed at the END of the previous enemy phase. Resolve
    // against the original tile before moving even the first enemy.
    for (const e of this.enemies) {
      if (e.shockTurn !== this.turn) continue
      e.shockTurn = undefined
      this.flash('shock', e)
      for (const ally of this.living()) {
        if (distance(e, ally.actor) <= 2.5) this.hurt(e, ally, 24)
        if (!this.running) return
      }
    }
  }
  private enemyStep(e: Enemy, attack: boolean) {
    const f = this.target(e)
    if (!f) return
    e.target = f.actor.id
    if (distance(e, f.actor) <= 1.5) {
      if (attack) this.hurt(e, f, monsters[e.kind].attack)
    } else if (!attack) {
      const next = this.grid().path(e, f.actor, 1.5)?.[0]
      if (next) Object.assign(e, next)
    }
  }
  private enemyFrame() {
    const n = this.enemies.length
    if (!n) return this.beginTurn()
    // Split 30 ticks into one slot per enemy, with one frame per grid step and
    // exactly one final melee opportunity. No detached timers to race cancel/exit.
    const index = Math.floor((this.elapsed * n) / enemyTicks)
    const first = Math.ceil((index * enemyTicks) / n),
      end = Math.ceil(((index + 1) * enemyTicks) / n)
    const e = this.enemies[index],
      actions = monsters[e.kind].move + 1
    const frame = (tick: number) => Math.floor(((tick - first) * actions) / (end - first))
    this.elapsed++
    if (frame(this.elapsed) > frame(this.elapsed - 1)) this.enemyStep(e, this.elapsed === end)
    if (!this.running || this.elapsed < enemyTicks) return
    const boss = this.enemies.find((e) => e.kind === 'boss')
    if (boss && this.turn % 3 === 0) {
      boss.shockTurn = this.turn + 1
      const warning =
        'Boss 预警：第 ' + boss.shockTurn + ' 回合敌方行动前引爆 (' + boss.x + ',' + boss.y + ') 半径 2.5 格'
      this.timeline.log('warning', warning, boss.id)
      for (const ally of this.living()) this.timeline.perceive(ally.actor.id, warning)
    }
    this.beginTurn()
  }
  tick() {
    this.now++
    if (this.flashes.length) this.flashes = this.flashes.filter((fx) => this.now - fx.start < fx.duration)
    if (this.phase === 'enemy_turn') this.enemyFrame()
  }
  status(): BattleStatus {
    const fighters = [...this.fighters.values()].map((f): FighterView => {
      const { actor, role, hp, shield, shieldTurns, charged } = f
      const cd: FighterView['cd'] = {}
      for (const id of jobs[role].skills) cd[id] = f.cd[id] ?? 0
      return {
        ...xy(actor),
        id: actor.id,
        name: actor.name,
        role,
        hp,
        max: jobs[role].hp,
        shield,
        shield_turns: shieldTurns,
        charged,
        cd,
        move_range: jobs[role].move,
        ...actionPoints(f),
      }
    })
    return {
      phase: this.phase,
      turn: this.turn,
      wave: this.wave,
      kills: this.kills,
      tokens: this.tokens,
      fighters,
      enemies: this.enemies.map((e) => ({
        ...xy(e),
        id: e.id,
        alias: e.alias,
        kind: e.kind,
        hp: e.hp,
        max: monsters[e.kind].hp,
        target: e.target,
        taunt: e.taunt,
        shock_turn: e.shockTurn,
      })),
    }
  }
}
