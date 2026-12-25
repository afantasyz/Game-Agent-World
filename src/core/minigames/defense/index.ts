import {
  ARENA,
  BED_CONSOLE,
  GAME_CONSOLE,
  arena,
  classes,
  inGameHint,
  roleNames,
  type DefenseView,
  type Role,
  type RoleChoice,
} from '../../../shared/defense'
import type { Actor, Command, Result } from '../../../shared/model'
import type { Movement } from '../../world/motion'
import { xy } from './board'
import { DefenseBattle } from './combat'
import { move, parseCommand, runCommand } from './commands'
import { BattleTimeline } from './timeline'

const roles: Role[] = [...classes, 'spectator']
export function roleChoices(instance?: StarDefenseInstance): RoleChoice[] {
  return roles.map((role) => {
    const occupant = role === 'spectator' ? undefined : instance?.occupant(role)
    return {
      role,
      name: roleNames[role],
      ...(occupant ? { occupied_by: { id: occupant.id, name: occupant.name } } : {}),
    }
  })
}

type Member = { actor: Actor; role: Role; origin: Pick<Actor, 'x' | 'y' | 'mapId' | 'facing'> }

// This is not a persistent MiniGameRegistry score. The owner discards the entire
// session (members, combat, effects and all three tracks) on the very last exit.
export class StarDefenseInstance {
  private members = new Map<string, Member>()
  readonly timeline = new BattleTimeline()
  readonly battle: DefenseBattle
  constructor(private motion: Movement) {
    this.battle = new DefenseBattle(this.timeline, motion)
  }
  get ids() {
    return [...this.members.keys()]
  }
  get empty() {
    return !this.members.size
  }
  role(id: string) {
    return this.members.get(id)?.role
  }
  occupant(role: Role) {
    return [...this.members.values()].find((m) => m.role === role)?.actor
  }
  resident(a: Actor) {
    const member = this.members.get(a.id)
    return member ? { ...a, ...member.origin } : a
  }
  join(a: Actor, text = ''): Result {
    const role = roles.find((r) => r === text.trim().toLowerCase() || roleNames[r] === text.trim())
    if (!role) throw Error('请选择职业：' + roles.join(' / '))
    if (a.mapId !== 'bedroom' || this.role(a.id)) throw Error('请从卧室游戏机进入')
    if (a.seat || a.partner || a.following || a.partners?.length) throw Error('请先起身或松手')
    const occupant = this.occupant(role)
    if (role !== 'spectator' && occupant) throw Error(roleNames[role] + ' 已由' + occupant.name + '担任')
    this.members.set(a.id, { actor: a, role, origin: { ...xy(a), mapId: a.mapId, facing: a.facing } })
    this.timeline.join(a.id)
    this.motion.stop(a)
    Object.assign(a, arena.entry, { mapId: ARENA, facing: 'up' })
    if (role !== 'spectator') this.battle.add(a, role)
    return {
      target: BED_CONSOLE,
      map_id: ARENA,
      role,
      phase: this.battle.phase,
      ...(role === 'spectator' ? { notice: '已进入观战' } : {}),
    }
  }
  leave(a: Actor) {
    const member = this.members.get(a.id)
    if (!member) throw Error('已离开副本')
    this.motion.stop(a)
    Object.assign(a, member.origin)
    this.members.delete(a.id)
    this.timeline.log('exit', a.name + ' 退出了守卫战', a.id, a.id)
    this.battle.remove(a.id)
    this.timeline.leave(a.id)
  }
  checkMove(a: Actor) {
    const f = this.battle.fighters.get(a.id)
    if (!f) throw Error('观战中，仅可退出观战')
    this.battle.requireTurn(f)
    return f
  }
  move(a: Actor, c: Extract<Command, { type: 'walk' | 'approach' | 'goto' }>): Result {
    if (c.type === 'walk' && !c.x && !c.y) return {}
    if (c.type === 'goto' && c.mapId !== ARENA) throw Error(inGameHint)
    const f = this.checkMove(a)
    if (c.type === 'walk') {
      if (Math.abs(c.x) + Math.abs(c.y) !== 1) throw Error('请按单个方向键移动')
      return move(this.battle, f, { x: a.x + c.x, y: a.y + c.y })
    }
    if (c.type === 'goto') return move(this.battle, f, c)
    const target =
      c.target === GAME_CONSOLE
        ? arena.props[0]
        : (this.battle.living().find((f) => f.actor.id === c.target)?.actor ??
          this.battle.enemies.find(
            (e) => e.id === c.target || e.alias === c.target || (c.target === 'boss' && e.kind === 'boss'),
          ))
    if (!target) throw Error('请指定本场内的目标')
    return move(this.battle, f, target, 1.5)
  }
  command(a: Actor, text: string | undefined): Result {
    const { verb, arg } = parseCommand(text)
    if (verb === 'exit' && !arg) {
      this.leave(a)
      return { command: verb, map_id: a.mapId, notice: '已返回温馨卧室' }
    }
    const fighter = this.battle.fighters.get(a.id)
    if (!fighter) throw Error('观战中，仅可执行 exit')
    return { command: verb, ...runCommand(this.battle, fighter, verb, arg) }
  }
  view(id: string): DefenseView {
    return {
      ...this.battle.status(),
      role: this.role(id)!,
      reachable: this.battle.reachable(id),
      turnRevision: this.battle.turnRevision,
      effects: this.battle.effects(),
      reports: this.timeline.tempBook.slice(-6).map((e) => e.summary),
      messages: this.timeline.tempMessages
        .filter((m) => m.visibleTo.includes(id))
        .slice(-12)
        .map(({ seq, sender, content, scope }) => ({ seq, sender, content, scope })),
    }
  }
}
