import {
  GOMOKU,
  GOMOKU_TABLE,
  gomokuNames,
  gomokuRoles,
  gomokuRoom,
  type GomokuChoice,
  type GomokuPhase,
  type GomokuRole,
  type GomokuStatus,
  type GomokuView,
  type Stone,
} from '../../../shared/gomoku'
import type { Actor, Result } from '../../../shared/model'
import type { Movement } from '../../world/motion'
import { BattleTimeline } from '../defense/timeline'
import { GomokuBoard, parseGomokuCommand } from './board'

export { parseGomokuCommand, parseGomokuPoint } from './board'

const player = ({ id, name }: Actor) => ({ id, name })
export function gomokuChoices(game?: Gomoku): GomokuChoice[] {
  return gomokuRoles.map((role) => {
    const actor = role === 'spectator' ? undefined : game?.occupant(role)
    return { role, name: gomokuNames[role], ...(actor ? { occupied_by: player(actor) } : {}) }
  })
}

type Member = {
  actor: Actor
  role: GomokuRole
  origin: Pick<Actor, 'mapId' | 'x' | 'y' | 'facing'>
}
const seats = {
  black: { x: 6, y: 6, facing: 'right' },
  white: { x: 9, y: 6, facing: 'left' },
  spectator: { ...gomokuRoom.entry, facing: 'up' },
} as const
const opponent = (role: Stone): Stone => (role === 'black' ? 'white' : 'black')

// One instance per occupied chess room. The board may be replaced on a
// rematch but its revision and the per-member delivery cursors live on.
export class Gomoku {
  private members = new Map<string, Member>()
  private board = new GomokuBoard()
  readonly timeline = new BattleTimeline(GOMOKU, gomokuRoom.props[0])
  phase: GomokuPhase = 'ready'
  turnRevision = 0
  winner?: Stone
  reason?: GomokuStatus['reason']

  constructor(private motion: Movement) {}

  get ids() {
    return [...this.members.keys()]
  }
  get empty() {
    return !this.members.size
  }
  get turn() {
    return this.phase === 'playing' ? this.board.next : undefined
  }
  get summary() {
    if (this.winner)
      return (
        gomokuNames[this.winner] +
        '胜 · ' +
        this.board.count +
        ' 手' +
        (this.reason === 'resign' ? ' · 对方认输' : '')
      )
    if (this.phase === 'draw') return '满盘和棋 · ' + this.board.count + ' 手'
    if (this.reason === 'exit') return '棋手离场，本局取消'
    return this.reason === 'cancel' ? '对局已取消' : '未开局'
  }
  role(id: string) {
    return this.members.get(id)?.role
  }
  occupant(role: GomokuRole) {
    for (const m of this.members.values()) if (m.role === role) return m.actor
  }
  resident(a: Actor) {
    const member = this.members.get(a.id)
    return member ? { ...a, ...member.origin } : a
  }
  join(a: Actor, text = ''): Result {
    const key = text.normalize('NFKC').trim().toLowerCase()
    const role = gomokuRoles.find((r) => r === key || gomokuNames[r] === key)
    if (!role) throw Error('请选择座位：black / white / spectator')
    if (a.mapId !== 'study_room' || this.members.has(a.id)) throw Error('请从书房五子棋盘桌进入')
    if (a.seat || a.partner || a.following || a.partners?.length) throw Error('请先起身或松手')
    const other = this.occupant(role)
    if (role !== 'spectator' && other) throw Error(gomokuNames[role] + ' 已由' + other.name + '执棋')
    const { mapId, x, y, facing } = a
    if (role !== 'spectator') {
      for (const id of this.members.keys())
        this.timeline.perceive(id, a.name + ' 入座，执' + gomokuNames[role])
    }
    this.members.set(a.id, { actor: a, role, origin: { mapId, x, y, facing } })
    this.timeline.join(a.id)
    this.motion.stop(a)
    Object.assign(a, seats[role], { mapId: GOMOKU })
    return { target: GOMOKU_TABLE, map_id: GOMOKU, role, phase: this.phase, turnRevision: this.turnRevision }
  }
  leave(a: Actor) {
    const member = this.member(a.id)
    const abandoned = member.role !== 'spectator' && this.phase === 'playing'
    if (abandoned) this.reset('exit')
    this.motion.stop(a)
    Object.assign(a, member.origin)
    this.members.delete(a.id)
    this.timeline.log('exit', a.name + ' 离开棋室' + (abandoned ? '，本局取消' : ''), a.id, a.id)
    this.timeline.leave(a.id)
  }
  private member(id: string) {
    const m = this.members.get(id)
    if (!m) throw Error('已离开棋室')
    return m
  }
  private reset(reason?: 'cancel' | 'exit') {
    this.board = new GomokuBoard()
    this.phase = reason ? 'ready' : 'playing'
    this.winner = undefined
    this.reason = reason
    this.turnRevision++
  }
  private start(a: Actor) {
    if (this.phase === 'playing') throw Error('棋局已经开始')
    if (!this.occupant('black') || !this.occupant('white')) throw Error('请等黑白双方入座后再开局')
    const rematch = this.phase === 'victory' || this.phase === 'draw'
    if (rematch) {
      for (const m of this.members.values()) {
        if (m.role === 'spectator') continue
        m.role = opponent(m.role)
        Object.assign(m.actor, seats[m.role])
      }
    }
    this.reset()
    this.timeline.log('start', (rematch ? '交换黑白，再来一局' : '棋局开始') + '，黑棋先行', undefined, a.id)
  }
  private place(a: Actor, role: Stone, arg: string) {
    if (this.phase !== 'playing') throw Error('当前未在对弈，请先开局')
    if (this.turn !== role) throw Error('还没轮到你，请等待对方落子')
    const { coord, phase } = this.board.place(arg)
    this.phase = phase
    this.turnRevision++
    if (phase === 'victory') {
      this.winner = role
      this.reason = 'five'
    }
    const text = gomokuNames[role] + ' 落子 ' + coord
    this.timeline.log(
      phase === 'playing' ? 'move' : phase,
      phase === 'playing' ? text : text + '，' + this.summary,
      undefined,
      a.id,
    )
  }
  command(a: Actor, text: string | undefined, expectedVersion?: number): Result {
    const member = this.member(a.id)
    const { verb, arg } = parseGomokuCommand(text)
    if (verb === 'exit' && !arg) {
      this.leave(a)
      return { command: verb, map_id: a.mapId, notice: '已返回静谧书房' }
    }
    const { role } = member
    if (role === 'spectator') throw Error('观战中，仅可执行 exit')
    if (verb !== 'status' && expectedVersion !== undefined && this.turnRevision !== expectedVersion)
      throw Error('棋局已更新，请先用 status 获取最新棋盘')
    if (verb !== 'place' && arg) throw Error('这条指令无需参数')
    switch (verb) {
      case 'start':
        this.start(a)
        break
      case 'place':
        this.place(a, role, arg)
        break
      case 'resign':
        if (this.phase !== 'playing') throw Error('仅在对弈中可以认输')
        this.phase = 'victory'
        this.winner = opponent(role)
        this.reason = 'resign'
        this.turnRevision++
        this.timeline.log(
          'resign',
          gomokuNames[role] + ' 认输，' + gomokuNames[this.winner] + '胜',
          undefined,
          a.id,
        )
        break
      case 'cancel':
        if (this.phase !== 'playing') throw Error('当前没有进行中的棋局')
        this.reset('cancel')
        this.timeline.log('cancel', a.name + ' 取消了本局', undefined, a.id)
        break
      case 'status':
        break
      default:
        throw Error('可用指令：start / place H8 / resign / cancel / status / exit')
    }
    return {
      command: verb,
      role: member.role,
      phase: this.phase,
      turnRevision: this.turnRevision,
      gomoku: this.status(a.id),
    }
  }
  private table(id: string) {
    const players: GomokuStatus['players'] = {}
    let spectators = 0
    for (const { actor, role } of this.members.values()) {
      if (role === 'spectator') spectators++
      else players[role] = player(actor)
    }
    return {
      role: this.member(id).role,
      players,
      spectators,
      phase: this.phase,
      turn: this.turn,
      winner: this.winner,
      reason: this.reason,
    }
  }
  status(id: string): GomokuStatus {
    const info = this.table(id)
    return { ...info, version: this.turnRevision, your_turn: info.role === this.turn, ...this.board.status() }
  }
  view(id: string): GomokuView {
    return {
      ...this.table(id),
      turnRevision: this.turnRevision,
      ...this.board.view(),
      messages: this.timeline.tempMessages
        .filter((m) => m.visibleTo.includes(id))
        .slice(-12)
        .map(({ seq, sender, content, scope }) => ({ seq, sender, content, scope })),
    }
  }
}
