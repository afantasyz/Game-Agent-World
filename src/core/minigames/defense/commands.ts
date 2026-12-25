import { ARENA, arena, inSpell, jobs, roleNames, skills, type SkillId } from '../../../shared/defense'
import { HOST, type Point, type Result } from '../../../shared/model'
import { face } from '../../world/motion'
import { distance } from '../../world/path'
import { actionPoints, type DefenseBattle, type Fighter } from './combat'
import { xy } from './board'

const key = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
export function parseCommand(text = '') {
  const [verb, ...rest] = text
    .normalize('NFKC')
    .trim()
    .split(/[\s,]+/)
  return { verb: key(verb), arg: rest.join(' ') }
}
function coordinates(arg: string) {
  const match = /^(\d+)\s+(\d+)$/.exec(arg)
  if (!match) throw Error('请提供整数坐标 x y')
  const p = { x: Number(match[1]), y: Number(match[2]) }
  if (p.x < 1 || p.x >= arena.width - 1 || p.y < 1 || p.y >= arena.height - 1)
    throw Error('坐标范围 x 1–18、y 1–14')
  return p
}
function findEnemy(b: DefenseBattle, arg: string) {
  const id = key(arg)
  const e = b.enemies.find((e) => e.id === id || e.alias === id || (id === 'boss' && e.kind === 'boss'))
  if (!e) throw Error('未找到存活的敌人，请使用 e1 等当前简称或完整 ID')
  return e
}
function findAlly(b: DefenseBattle, arg: string) {
  const id = key(arg),
    actors = b.living()
  const byId = actors.find((f) => key(f.actor.id) === id)
  if (byId) return byId
  const byRole = actors.find((f) => f.role === id || roleNames[f.role] === id)
  if (byRole) return byRole
  const byName = actors.filter((f) => key(f.actor.name) === id)
  if (byName.length !== 1) throw Error('请使用存活队员的角色 ID、姓名或职业名')
  return byName[0]
}
function relocate(b: DefenseBattle, f: Fighter, path: Point[]) {
  const p = path.at(-1)!
  const a = f.actor
  b.motion.stop(a)
  a.facing = face(p.x - a.x, p.y - a.y)
  Object.assign(a, xy(p))
  f.canMove = false
}

function receipt(b: DefenseBattle, f: Fighter, extra: Result = {}): Result {
  return { ...extra, position: xy(f.actor), phase: b.phase, turn: b.turn, ...actionPoints(f) }
}

export function move(b: DefenseBattle, f: Fighter, to: Point, reach = 0): Result {
  b.requireTurn(f)
  if (!f.canMove) throw Error('本回合移动已用完')
  if (!Number.isInteger(to.x) || !Number.isInteger(to.y)) throw Error('请提供整数坐标 x y')
  const path = b.grid().path(f.actor, to, reach)
  if (!path) throw Error('目标被占用或不可达')
  const steps = Math.min(jobs[f.role].move, path.length),
    remaining = path.length - steps
  if (steps) {
    relocate(b, f, path.slice(0, steps))
    b.advanceIfDone()
  }
  return receipt(b, f, {
    map_id: ARENA,
    ...xy(f.actor),
    destination: xy(to),
    steps,
    remaining,
    status: remaining ? 'partial' : 'arrived',
    ...(remaining ? { notice: '本回合已走 ' + steps + ' 格，还剩 ' + remaining + ' 格' } : {}),
  })
}

// An out-of-range shot may spend this turn's movement, never a second move
// or a partial advance for an unreachable shot. Validate the entire cast first.
function aim(b: DefenseBattle, f: Fighter, p: Point, range: number, reply: Result) {
  const a = f.actor
  if (distance(a, p) > range) {
    const path = f.canMove ? b.grid().path(a, p, range) : undefined
    if (!path || path.length > jobs[f.role].move) throw Error('超出射程 ' + range + ' 格，本回合无法自动走近')
    relocate(b, f, path)
    reply.steps = path.length
  }
  a.facing = face(p.x - a.x, p.y - a.y)
}
function retreat(b: DefenseBattle, f: Fighter) {
  b.requireTurn(f)
  if (!f.canMove) throw Error('本回合移动已用完')
  if (!b.enemies.length) throw Error('当前没有敌人')
  const score = (p: Point) =>
    Math.min(...b.enemies.map((e) => distance(e, p) - (e.shockTurn && distance(e, p) <= 2.5 ? 100 : 0)))
  const best = b.reachable(f.actor.id).sort((a, c) => score(c) - score(a))[0]
  if (!best) throw Error('周围没有安全落脚点')
  return move(b, f, best)
}
function cast(b: DefenseBattle, f: Fighter, skill: SkillId, arg: string): Result {
  b.requireTurn(f)
  if (!f.canAct) throw Error('本回合技能已用完')
  const a = f.actor
  const ult = skill === 'ult' || skill === 'shield'
  if (f.cd[skill]) throw Error(skills[skill].name + ' 冷却中，还需 ' + f.cd[skill] + ' 回合')
  if (ult && !f.charged) throw Error('需要生产者先充能')
  if (f.role === 'producer' && b.tokens < 1) throw Error('Token 不足')
  const reply: Result = { cooldown: skills[skill].cd }
  switch (f.role) {
    case 'mage': {
      const p = coordinates(arg)
      aim(b, f, p, ult ? 7 : 6, reply)
      b.flash(ult ? 'meteor' : 'square', a, p)
      reply.hits = b.enemies.filter((e) => inSpell(p, e, ult)).map((e) => b.hit(f, e, ult ? 85 : 38))
      break
    }
    case 'archer': {
      const e = findEnemy(b, arg)
      aim(b, f, e, ult ? 8 : 7, reply)
      b.flash(ult ? 'pierce' : 'arrow', a, e)
      reply.hits = [b.hit(f, e, ult ? 130 : e.kind === 'elite' ? 40 : 50)]
      break
    }
    case 'tank':
      if (skill === 'bash') {
        const e = findEnemy(b, arg)
        aim(b, f, e, 2, reply)
        b.flash('bash', a, e)
        e.taunt = Math.max(1, e.taunt)
        reply.hits = [b.hit(f, e, e.kind === 'elite' ? 20 : 25)]
      } else if (arg) throw Error('这条指令无需目标')
      else if (skill === 'taunt') {
        const pulled = b.enemies.filter((e) => distance(a, e) <= 5)
        for (const e of pulled) e.taunt = 2
        reply.taunted = pulled.map((e) => e.id)
        b.flash('taunt', a)
      } else {
        f.shieldTurns = 3
        reply.shield = f.shield = 180
        b.flash('shield', a)
      }
      break
    case 'producer': {
      const ally = findAlly(b, arg)
      const target = ally.actor
      reply.target = target.id
      if (skill === 'heal') {
        const max = jobs[ally.role].hp
        if (ally.hp === max) throw Error('目标生命已满')
        reply.healed = Math.min(max - ally.hp, max / 2)
        reply.hp = ally.hp += reply.healed
        b.flash('heal', a, target)
        b.timeline.log('heal', target.name + ' 恢复了 ' + reply.healed + ' 点生命', target.id, a.id)
      } else {
        if (ally.role === 'producer' || ally.charged) throw Error('该队员无需充能')
        reply.charged = ally.charged = true
        b.flash('charge', a, target)
        b.timeline.log('charge', target.name + ' 获得充能', target.id, a.id)
      }
      reply.tokens = --b.tokens
      break
    }
  }
  if (ult) reply.charged = f.charged = false
  f.cd[skill] = skills[skill].cd
  f.canAct = false
  b.nearby(a, a.name + ' 施放了' + skills[skill].name)
  b.advanceIfDone()
  return receipt(b, f, reply)
}

export function runCommand(b: DefenseBattle, f: Fighter, verb: string, arg: string): Result {
  if (['start', 'cancel', 'status', 'retreat', 'end', 'pass'].includes(verb) && arg)
    throw Error('这条指令无需参数')
  switch (verb) {
    case 'start':
      b.start()
      return receipt(b, f)
    case 'cancel':
      b.cancel()
      return receipt(b, f)
    case 'status':
      return { battle: b.status() }
    case 'end':
    case 'pass':
      b.finishTurn(f)
      return receipt(b, f)
    case 'end_team':
      if (f.actor.id !== HOST) throw Error('仅限人类玩家结束我方回合')
      if (arg !== String(b.turnRevision)) throw Error('回合已更新，请重新确认')
      b.finishTurn(f, true)
      return receipt(b, f)
    case 'move':
      return move(b, f, coordinates(arg))
    case 'retreat':
      return retreat(b, f)
    default: {
      const skill = jobs[f.role].skills.find((s) => s === verb)
      if (!skill)
        throw Error(
          '可用指令：start / cancel / exit / status / end / pass / move x y / retreat / ' +
            jobs[f.role].skills.join(' / '),
        )
      return cast(b, f, skill, arg)
    }
  }
}
