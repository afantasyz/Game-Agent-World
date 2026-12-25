import type { Message, Point, Room } from './model'

export const BED_CONSOLE = 'obj_bed_console'
export const GAME_CONSOLE = 'obj_game_console'
export const ARENA = 'inst_star_defense'
export const inGameHint = '小游戏进行中，请通过副本控制台退出'
export const arena: Room = {
  name: '星屿守卫战',
  width: 20,
  height: 16,
  indoor: true,
  entry: { x: 9, y: 8 },
  exits: [],
  props: [
    {
      id: GAME_CONSOLE,
      name: '战术控制台',
      kind: 'console',
      x: 9,
      y: 1,
      w: 2,
      h: 1,
      actions: ['minigame'],
      labels: { minigame: '远程指令' },
    },
  ],
}
export const defenseSlots = [
  'inst_star_defense_bg',
  'obj_game_console',
  'enemy_mob',
  'enemy_elite',
  'enemy_boss',
] as const
export type DefenseArt = Partial<Record<(typeof defenseSlots)[number], string>>

export const classes = ['mage', 'archer', 'tank', 'producer'] as const
export type Job = (typeof classes)[number]
export type Role = Job | 'spectator'
export const roleNames = {
  mage: '魔法师',
  archer: '弓箭手',
  tank: '坦克',
  producer: '生产者',
  spectator: '观战',
}
export type RoleChoice = { role: Role; name: string; occupied_by?: { id: string; name: string } }
export const jobs = {
  mage: { hp: 120, armor: 0.1, move: 3, skills: ['cast', 'ult'], start: { x: 8, y: 8 } },
  archer: { hp: 110, armor: 0.1, move: 4, skills: ['attack', 'ult'], start: { x: 11, y: 8 } },
  tank: { hp: 320, armor: 0.4, move: 3, skills: ['bash', 'taunt', 'shield'], start: { x: 9, y: 6 } },
  producer: { hp: 90, armor: 0, move: 4, skills: ['heal', 'charge'], start: { x: 10, y: 10 } },
} as const
export const skills = {
  cast: { name: '方阵光波', cd: 0 },
  attack: { name: '狙击', cd: 0 },
  ult: { name: '充能技', cd: 0 },
  bash: { name: '盾击', cd: 0 },
  taunt: { name: '嘲讽', cd: 2 },
  shield: { name: '星穹护盾', cd: 0 },
  heal: { name: '治疗', cd: 1 },
  charge: { name: '充能', cd: 0 },
} as const
export type SkillId = keyof typeof skills
// The simulation, aiming preview and hit effect share exactly the same mask.
export function inSpell(center: Point, tile: Point, ult: boolean) {
  const dx = Math.abs(center.x - tile.x),
    dy = Math.abs(center.y - tile.y)
  return ult ? dx + dy <= 3 : Math.max(dx, dy) <= 1
}
export const monsters = {
  mob: { name: '暗影史莱姆', hp: 70, attack: 14, move: 3 },
  elite: { name: '星蚀骑士', hp: 190, attack: 26, move: 3 },
  boss: { name: '暗夜星核领主', hp: 480, attack: 38, move: 2 },
} as const
export type EnemyKind = keyof typeof monsters
export type Phase = 'ready' | 'player_turn' | 'enemy_turn' | 'victory' | 'defeat'
export const phaseNames: Record<Phase, string> = {
  ready: '等待开始',
  player_turn: '我方回合',
  enemy_turn: '敌方回合',
  victory: '守卫成功',
  defeat: '守卫失败',
}
export type FighterView = Point & {
  id: string
  name: string
  role: Job
  hp: number
  max: number
  shield: number
  shield_turns: number
  move_range: number
  can_move: boolean
  can_act: boolean
  acted: boolean
  charged: boolean
  cd: Partial<Record<SkillId, number>>
}
export type EnemyView = Point & {
  id: string
  alias: string
  kind: EnemyKind
  hp: number
  max: number
  target?: string
  taunt: number
  shock_turn?: number
}
export type BattleStatus = {
  phase: Phase
  wave: number
  turn: number
  tokens: number
  kills: number
  fighters: FighterView[]
  enemies: EnemyView[]
}
export type DefenseFX = {
  kind:
    | 'square'
    | 'bash'
    | 'meteor'
    | 'arrow'
    | 'pierce'
    | 'taunt'
    | 'shield'
    | 'charge'
    | 'heal'
    | 'shock'
    | 'hit'
  from: Point
  to: Point
  progress: number
}
export type DefenseView = BattleStatus & {
  role: Role
  turnRevision: number
  reachable: Point[]
  effects: DefenseFX[]
  reports: string[]
  messages: Pick<Message, 'seq' | 'sender' | 'content' | 'scope'>[]
}
export type DefenseResult = {
  command?: string
  map_id?: string
  role?: Role
  phase?: Phase
  battle?: BattleStatus
  turn?: number
  steps?: number
  x?: number
  y?: number
  status?: 'arrived' | 'partial'
  can_move?: boolean
  can_act?: boolean
  acted?: boolean
  cooldown?: number
  position?: Point
  destination?: Point
  tokens?: number
  hp?: number
  healed?: number
  shield?: number
  charged?: boolean
  taunted?: string[]
  hits?: { id: string; damage: number; hp: number; killed: boolean }[]
}
