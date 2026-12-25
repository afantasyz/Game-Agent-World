import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { presets } from '../src/assets/home'
import { ARENA, BED_CONSOLE, GAME_CONSOLE } from '../src/shared/defense'
import { HOST } from '../src/shared/model'
import { Store, type Save } from '../src/storage'
import type { AgentAdapter, Turn } from '../src/gateway'
import { AgentRuntime } from '../src/gateway/runtime'

const sql = initSQL()
const [id, peer] = presets.map((p) => p.id)
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
let root: string, save: Save, rt: AgentRuntime, now: number
let turns: Turn[], finish: (result: { text: string }) => void, disconnect: (e: Error) => void
const view = () => rt.snapshot().agents.find((a) => a.id === id)!
const tool = (name: string, args: unknown = {}) => turns.at(-1)!.invoke('world_' + name, args)
const play = (text: string, after?: 'wait' | 'continue') =>
  tool('interact', { action: 'minigame', target_entity_id: GAME_CONSOLE, text, after })
const host = (text: string, target: string = GAME_CONSOLE) =>
  save.world.execute(HOST, { type: 'interact', target, action: 'minigame', text })
function tick(frames: number) {
  for (let i = 0; i < frames; i++) {
    now += 50
    save.world.tick()
    rt.tick()
  }
}

beforeEach(async () => {
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  root = mkdtempSync(join(tmpdir(), 'auto-wait-battle-'))
  const store = new Store(await sql, root, () => new Uint8Array())
  save = store.open({ name: '同回合', members: [id, peer] })
  turns = []
  const adapter: AgentAdapter = {
    autoWaitMs: () => 310000,
    bind: async () => {},
    run: (turn) =>
      new Promise<{ text: string }>((resolve, reject) => {
        turns.push(turn)
        finish = resolve
        disconnect = reject
        turn.signal.addEventListener('abort', () => reject(turn.signal.reason), { once: true })
      }),
  }
  rt = new AgentRuntime(save, store, root, adapter)
  await rt.control({ op: 'online', id })
})

afterEach(() => {
  rt.dispose()
  save.close()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

async function startBattle(withHost = true) {
  for (const a of save.world.state.actors) Object.assign(a, { mapId: 'bedroom', x: 8, y: 3 })
  await rt.control({ op: 'wake', id })
  await tool('interact', { action: 'minigame', target_entity_id: BED_CONSOLE, text: 'mage' })
  if (withHost) host('tank', BED_CONSOLE)
  const start = await play('start', 'wait')
  expect(start).not.toHaveProperty('_wait')
  expect(start).toMatchObject({ battle: { turn: 1, phase: 'player_turn', wave: 1 } })
  return save.world.defense!
}

// Let the action commit while its receipt is still parked.
async function parked(battle = true) {
  await flush()
  expect(view()).toMatchObject({ focus: { waiting: true }, autoWait: { battle } })
  expect(turns).toHaveLength(1)
}

function board(turn: number) {
  return {
    providers_diff: [
      {
        id: 'star_defense',
        version: save.world.defense!.battle.turnRevision,
        body: expect.stringContaining('"turn":' + turn),
      },
    ],
  }
}

it('A10：家园专注显式与自动等待共用冷却，禁互聊时玩家可越过缺口但不代读', async () => {
  await rt.control({ op: 'enterFocus', id, reason: '聊天' })
  const slot = rt.scheduler.slot(id)
  const send = (who: string, text: string) => {
    save.world.send(who, 'private', text, id)
    save.persist()
  }
  const first = tool('focus_wait')
  send(peer, '来呀')
  send(peer, '我们出发吧')
  expect(await first).toMatchObject({ messages: [{ content: '来呀' }, { content: '我们出发吧' }] })
  expect(slot.streak).toBe(1)
  const reply = tool('perform_action', { action: 'jump' })
  await parked(false)
  send(peer, '去哪里')
  await flush()
  tick(159)
  expect(view().focus?.waiting).toBe(true)
  tick(1)
  expect(await reply).toMatchObject({ _wait: { frame: { messages: [{ content: '去哪里' }] } } })
  expect(slot.streak).toBe(2)
  const next = tool('focus_wait')
  send(peer, '待会说')
  await rt.control({ op: 'playerOnly', value: true })
  send(HOST, '等我')
  const page = await next
  expect(page).toMatchObject({ message_refs: [{ msg_seq: 5 }], more_unread: true })
  expect(page).not.toHaveProperty('messages')
  expect(slot.streak).toBe(0)
  expect(await tool('read_messages')).toMatchObject([{ content: '待会说' }, { content: '等我' }])
})

it('A10：专注时 #9 已读正文，命中条件仍单独交付一次', async () => {
  await rt.control({ op: 'enterFocus', id, reason: '等伙伴' })
  const condition = { type: 'message_match' as const, sender_id: HOST }
  rt.scheduler.slot(id).subscription = { conditions: [condition], afterSeq: 0, deadline: now + 60000 }
  save.world.send(HOST, 'private', '一起玩', id)
  save.persist()
  expect(await tool('read_messages')).toMatchObject([{ content: '一起玩' }])
  const result = await tool('focus_wait')
  expect(result).toMatchObject({ trigger: { condition } })
  expect(result).not.toHaveProperty('messages')
  const next = tool('focus_wait')
  await flush()
  expect(view().focus?.waiting).toBe(true)
  await rt.control({ op: 'wake', id })
  expect(await next).not.toHaveProperty('trigger')
})

it('A10：战棋屏蔽伙伴发言不影响新棋盘；临时消息缺口由 #9 显式读取', async () => {
  await startBattle()
  save.world.execute(peer, { type: 'interact', action: 'minigame', target: BED_CONSOLE, text: 'spectator' })
  const end = play('end')
  await parked()
  await rt.control({ op: 'playerOnly', value: true })
  save.world.send(peer, 'area', '先守住')
  tick(1)
  expect(view().focus?.waiting).toBe(true)
  host('end')
  tick(30)
  const result = await end
  expect(result).toMatchObject({ _wait: { frame: board(2) } })
  expect(result).not.toHaveProperty('_wait.frame.messages')
  expect(rt.scheduler.slot(id).streak).toBe(0)
  const next = tool('focus_wait')
  await flush()
  save.world.send(HOST, 'private', '小心', id)
  tick(1)
  expect(await next).toMatchObject({ message_refs: [{ seq: 2 }], more_unread: true })
  expect(await tool('read_messages')).toMatchObject([{ content: '先守住' }, { content: '小心' }])
})

it('A12：先施法再移动，消息只打断一次，回复后重挂，同轮收到下一张棋盘', async () => {
  const { timeline, battle } = await startBattle()
  const home = save.memory.session(id).cursor
  const cast = await play('cast 8 8', 'wait')
  expect(cast).toMatchObject({ acted: false, can_move: true, can_act: false })
  expect(cast).not.toHaveProperty('_wait')
  const moving = tool('move_to', { map_id: ARENA, x: 7, y: 8 })
  await parked()
  expect(save.world.actor(id)).toMatchObject({ x: 7, y: 8 })
  tick(80)
  expect(view().focus?.waiting).toBe(true) // 开局已交付，不再被自己的开局/动作唤回
  save.world.send(HOST, 'area', 'TEMP-TEAM-ONLY')
  tick(1)
  const result = await moving
  expect(result).toMatchObject({
    turn: 1,
    steps: 1,
    acted: true,
    _wait: { status: 'event', frame: { messages: [{ content: 'TEMP-TEAM-ONLY' }] } },
  })
  expect(JSON.stringify(result).match(/TEMP-TEAM-ONLY/g)).toHaveLength(1)
  expect(await tool('read_messages')).toEqual([])
  const reply = tool('send_message', { scope: 'area', content: 'TEMP-REPLY' })
  await parked()
  expect(timeline.tempMessages.map((m) => m.content)).toEqual(['TEMP-TEAM-ONLY', 'TEMP-REPLY'])
  host('end')
  tick(29)
  expect(view().focus?.waiting).toBe(true)
  tick(1)
  expect(await reply).toMatchObject({ msg_seq: 2, _wait: { status: 'event', frame: board(2) } })
  expect(battle.turn).toBe(2)
  expect(view().autoWait).toBeUndefined()
  expect(save.memory.session(id).cursor).toEqual(home)
  expect(await play('exit', 'wait')).toMatchObject({ map_id: 'bedroom' })
  expect(turns[0].phase?.()).toBe('post_focus_grace')
  expect(timeline.tempPerception.has(id)).toBe(false)
  host('exit')
  expect(timeline.tempBook).toHaveLength(0)
  expect(timeline.tempMessages).toHaveLength(0)
  expect(timeline.tempPerception.size).toBe(0)
  await tool('enter_idle', { activity: 'stand', summary: 'TEMP-REPORT' })
  finish({ text: 'TEMP-REPORT' })
  await flush()
  expect(view().state).toBe('idle')
  expect(save.memory.inspect(id, true).logs).toEqual([])
  expect(save.logs({ kind: 'messages' })).toEqual([])
  expect(readFileSync(join(root, 'saves', save.id, 'world.sqlite')).includes('TEMP-')).toBe(false)
  expect(turns).toHaveLength(1)
})

it('A12：先走后打自动等，人工强制推进后迟到的 end 不消耗下一回合行动点', async () => {
  const { battle } = await startBattle()
  const moved = await tool('move_to', { map_id: ARENA, x: 7, y: 8, after: 'wait' })
  expect(moved).toMatchObject({ acted: false, can_move: false, can_act: true })
  expect(moved).not.toHaveProperty('_wait')
  const strike = play('cast 7 7')
  await parked()
  host('end')
  tick(30)
  expect(await strike).toMatchObject({ acted: true, turn: 1, _wait: { frame: board(2) } })
  // The host skips turn 2 while the AI is still thinking about board 2.
  host('end_team ' + battle.turnRevision)
  tick(30)
  expect(battle.turn).toBe(3)
  await expect(play('end', 'continue')).rejects.toThrow('回合')
  expect(battle.status().fighters.find((f) => f.id === id)).toMatchObject({
    can_move: true,
    can_act: true,
    acted: false,
  })
  const late = await tool('send_message', { scope: 'area', content: '轮到我们了', after: 'wait' })
  expect(late).toMatchObject({ battle: { turn: 3 } })
  expect(late).not.toHaveProperty('_wait')
  const end = play('end')
  await parked()
  host('cancel')
  tick(1)
  expect(await end).toMatchObject({ _wait: { frame: { events: [{ kind: 'cancel' }] } } })
  expect(view().autoWait).toBeUndefined()
})

it('A13：pass 自动等到 Boss 预警与新回合，取消、重开和胜利不会挂旧局等待', async () => {
  const { battle } = await startBattle(false)
  for (let i = 1; i < 3; i++) {
    const pass = play('pass')
    await parked()
    tick(30)
    expect(await pass).toMatchObject({ turn: i, _wait: { frame: board(i + 1) } })
  }
  battle.enemies.splice(1)
  Object.assign(battle.enemies[0], { id: 'e_boss', kind: 'boss', hp: 480, x: 11, y: 8 })
  const warning = play('end')
  await parked()
  tick(30)
  const pulse = await warning
  expect(JSON.stringify(pulse).match(/Boss 预警/g)).toHaveLength(1)
  expect(pulse).toMatchObject({
    turn: 3,
    _wait: {
      status: 'event',
      frame: {
        events: [{ kind: 'warning' }, { kind: 'turn' }],
        providers_diff: [{ body: expect.stringContaining('"shock_turn":4') }],
      },
    },
  })
  const revision = battle.turnRevision
  expect(await play('cancel', 'wait')).not.toHaveProperty('_wait')
  expect(battle.phase).toBe('ready')
  expect(await play('start')).toMatchObject({ battle: { turn: 1 } })
  expect(battle.turnRevision).toBeGreaterThan(revision)
  battle.wave = 3
  battle.enemies.splice(1)
  Object.assign(battle.enemies[0], { x: 8, y: 6, hp: 1 })
  const won = await play('cast 8 6', 'wait')
  expect(won).toMatchObject({ phase: 'victory' })
  expect(won).not.toHaveProperty('_wait')
  expect(view().focus?.waiting).toBe(false)
})

it('A13：观战进出、观战发言即使指定 wait 也不挂战斗等待', async () => {
  for (const a of save.world.state.actors) Object.assign(a, { mapId: 'bedroom', x: 8, y: 3 })
  host('tank', BED_CONSOLE)
  host('start')
  await rt.control({ op: 'wake', id })
  const watching = await tool('interact', {
    action: 'minigame',
    target_entity_id: BED_CONSOLE,
    text: 'spectator',
    after: 'wait',
  })
  expect(watching).toMatchObject({ role: 'spectator' })
  expect(watching).not.toHaveProperty('_wait')
  const message = await tool('send_message', { scope: 'area', content: '加油', after: 'wait' })
  expect(message).not.toHaveProperty('_wait')
  expect(view().focus).toBeUndefined()
  expect(await play('exit', 'wait')).not.toHaveProperty('_wait')
  expect(save.world.actor(id).mapId).toBe('bedroom')
})

it('A13：离档时撤销挂起并回收三轨', async () => {
  const game = await startBattle()
  const end = play('end')
  const stopped = expect(end).rejects.toThrow()
  await parked()
  rt.dispose()
  await stopped
  expect(save.world.actor(id).mapId).toBe('bedroom')
  expect(rt.focus.has(id)).toBe(false)
  expect(game.timeline.tempPerception.has(id)).toBe(false)
  save.world.closeDefense()
  expect(game.timeline.tempBook).toHaveLength(0)
  expect(game.timeline.tempMessages).toHaveLength(0)
  expect(game.timeline.tempPerception.size).toBe(0)
})

it('A16：end 自动等被队友打断后保持沉默，显式 #18 在同一请求旁听，不伪造动作', async () => {
  const { timeline } = await startBattle()
  const end = play('end')
  await parked()
  save.world.send(HOST, 'private', '一起守住', id)
  tick(1)
  expect(await end).toMatchObject({ _wait: { frame: { messages: [{ content: '一起守住' }] } } })
  const silent = tool('focus_wait')
  await flush()
  tick(60)
  expect(view().focus?.waiting).toBe(true)
  host('end')
  tick(30)
  expect(await silent).toMatchObject(board(2))
  expect(timeline.tempMessages).toHaveLength(1)
  expect(turns).toHaveLength(1)
})

it('A14：家园专注合并自身变化，自动等待接受手动唤回、并列 yield 及专注退出', async () => {
  const a = save.world.actor(id)
  Object.assign(a, { mapId: 'living_room', x: 10, y: 2 })
  await rt.control({ op: 'enterFocus', id, reason: '看壁炉' })
  const lamp = 'obj_living_fireplace'
  const before = !!save.world.state.objects[lamp].on
  const change = tool('interact', { target_entity_id: lamp, action: 'toggle' })
  await parked(false)
  expect(save.world.state.objects[lamp].on).toBe(!before)
  tick(105)
  expect(view().focus?.waiting).toBe(true)
  await rt.control({ op: 'wake', id })
  expect(await change).toMatchObject({ _wait: { status: 'event' } })
  const jump = tool('perform_action', { action: 'jump' })
  await parked(false)
  const sibling = tool('get_status')
  expect(await jump).toMatchObject({ _wait: { status: 'yield' } })
  expect(await sibling).toMatchObject({ id })
  expect(view().focus?.waiting).toBe(false)
  const speech = tool('send_message', { scope: 'private', target_id: HOST, content: '壁炉开关已切换' })
  await parked(false)
  await rt.control({ op: 'exitFocus', id })
  expect(await speech).toMatchObject({ _wait: { status: 'focus_exited' } })
  expect(view().focus).toBeUndefined()
  expect(view().autoWait).toBeUndefined()
  expect(turns[0].phase?.()).toBe('post_focus_grace')
})

it('A14：专注自动等待中宿主断链，取消挂起并释放角色，不重放已发生的发言', async () => {
  await rt.control({ op: 'enterFocus', id, reason: '一起聊天' })
  const speech = tool('send_message', { scope: 'private', target_id: HOST, content: '只发一次' })
  const stopped = expect(speech).rejects.toThrow()
  await parked(false)
  disconnect(Error('断链'))
  await stopped
  await flush()
  expect(view()).toMatchObject({ state: 'error', online: false })
  expect(rt.focus.has(id)).toBe(false)
  expect(view().autoWait).toBeUndefined()
  expect(save.logs({ kind: 'messages' })).toMatchObject([{ sender: id, content: '只发一次' }])
  expect(turns).toHaveLength(1)
})
