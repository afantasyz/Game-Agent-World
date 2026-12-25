import { ARENA, GAME_CONSOLE, type Job } from '../shared/defense'
import type { Entry } from '../shared/model'
import type { WorldCore } from '../core/world'
import type { FocusContextProvider } from './focus'

const urgent = new Set([
  'turn',
  'warning',
  'wave',
  'boss',
  'producer_hit',
  'low_hp',
  'down',
  'victory',
  'defeat',
  'cancel',
  'exit',
])
const tactics: Record<Job, string> = {
  mage: '魔法师移3。cast x y 射程6、中心3×3方形9格各38伤；充能后 ult x y 射程7、半径3菱形25格各85伤。',
  archer: '弓箭手移4。attack 敌人ID 射程7、50伤；充能后 ult 敌人ID 射程8、破甲130伤。优先保护生产者。',
  tank: '坦克移3，被动5格吸怪。bash 敌人ID 射程2、25伤并稳仇恨；taunt 半径5强嘲2回合/CD2；充能后 shield 获180护盾，吸怪7格持续3回合。',
  producer:
    '生产者移4，阵亡全队失败。每轮+1 Token（初1上限6），heal 队友ID/职业 回50%最大HP/CD1，charge 队友ID/职业 赋充能，各花1枚。危险时 retreat。',
}

export class StarDefenseFocusProvider implements FocusContextProvider {
  readonly id = 'star_defense'
  constructor(private world: WorldCore) {}
  interruptsWait(id: string, event: Readonly<Entry>) {
    if (event.mapId !== ARENA || event.type !== 'minigame') return false
    const kind = String(event.payload.kind)
    return urgent.has(kind) || ((kind === 'charge' || kind === 'heal') && event.target === id)
  }
  // Only the initial focus baseline includes the skill. Subsequent frames contain
  // a single compact projection, never a replay of the battle or previous prompts.
  skill(id: string, autoWait = false) {
    const role = this.world.defense?.role(id)
    if (!role || role === 'spectator') return
    return (
      '星屿守卫战 · 你是 ' +
      role +
      '。' +
      tactics[role] +
      ' 用 world_interact({target_entity_id:"' +
      GAME_CONSOLE +
      '",action:"minigame",text:"指令"}) 远程操作。队伍就绪后任一人 start，共3波，敌人可用 e1 或 boss。' +
      '我方 player_turn 全员并行：每轮一次移动+一次技能，先后不限。move x y（x1–18,y1–14）或 world_move_to 沿路走至本轮上限，retreat 自动撤退。射程不够时仅在本轮移距足够且未移动时自动走近。' +
      '两点用完自动结束；有剩余不再行动务必发 end 或 pass。' +
      (autoWait
        ? '行动结束自动等待，按 _wait.frame 中新棋盘决策；需立刻发言可填 after:continue，无动作旁听用 world_focus_wait。'
        : '再 world_focus_wait。') +
      '新回合和关键事件即时返回，不轮询。Boss shock_turn 指该轮敌方行动前引爆，撤出半径2.5格或开盾。' +
      '全队交流 world_send_message(scope="area")。status 查战况，cancel 取消挑战，胜负后 start 重开或 exit 回卧室结束专注再 world_enter_idle。战报不存档，心得可主动写日记或百科。'
    )
  }
  buildFrameContext(id: string) {
    const instance = this.world.defense,
      role = instance?.role(id)
    if (!instance || !role || role === 'spectator') return null
    const { phase, wave, kills, tokens, turn, fighters, enemies } = instance.battle.status()
    const pos = (v: { x: number; y: number }) => [Math.round(v.x), Math.round(v.y)]
    const body = JSON.stringify({
      phase,
      wave,
      kills,
      tokens,
      turn,
      team: fighters.map((f) => ({
        role: f.role,
        move_range: f.move_range,
        can_move: f.can_move,
        can_act: f.can_act,
        acted: f.acted,
        hp: f.hp,
        max: f.max,
        ...(f.shield_turns ? { shield: f.shield, shield_turns: f.shield_turns } : {}),
        charged: f.charged,
        pos: pos(f),
        cd: f.cd,
      })),
      enemies: enemies.map((e) => ({
        id: e.id,
        alias: e.alias,
        kind: e.kind,
        hp: e.hp,
        max: e.max,
        pos: pos(e),
        target: fighters.find((f) => f.id === e.target)?.role,
        ...(e.shock_turn ? { shock_turn: e.shock_turn } : {}),
        ...(e.taunt ? { taunt: e.taunt } : {}),
      })),
    })
    return {
      sectionTitle: '星屿守卫战 · 战棋棋盘',
      body,
      version: instance.battle.turnRevision,
      urgent: instance.battle.inShockZone(id),
    }
  }
}
