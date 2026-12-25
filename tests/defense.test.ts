import { it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { presets, rooms } from '../src/assets/home'
import { HOST, type Command } from '../src/shared/model'
import {
  ARENA,
  arena,
  BED_CONSOLE,
  GAME_CONSOLE,
  classes,
  inGameHint,
  jobs,
  inSpell,
  type Role,
} from '../src/shared/defense'
import { createWorld, type WorldCore } from '../src/core/world'
import { distance, floor, grid } from '../src/core/world/path'
import { approachInteraction, perform } from '../src/core/tools/actions'
import { observe } from '../src/core/tools/area'
import { Store } from '../src/storage'
import { GameToolExecutor } from '../src/core/tools'

const [mage, archer, tank, producer] = presets.map((p) => p.id)
const joinAs = (w: WorldCore, id: string, text: string) =>
  w.execute(id, { type: 'interact', target: BED_CONSOLE, action: 'minigame', text })
const cmd = (w: WorldCore, id: string, text: string) =>
  w.execute(id, { type: 'interact', target: GAME_CONSOLE, action: 'minigame', text })
function byConsole(w: WorldCore) {
  for (const a of w.state.actors) Object.assign(a, { mapId: 'bedroom', x: 8, y: 3 })
}
function team(roles: Role[] = [...classes]) {
  const w = createWorld(presets, 'sunny')
  byConsole(w)
  roles.forEach((role, i) => joinAs(w, presets[i].id, role))
  const game = w.defense!,
    b = game.battle
  const tick = (n: number) => {
    for (let i = 0; i < n; i++) w.tick()
  }
  const run = (id: string, text: string) => cmd(w, id, text)
  return { w, game, b, tick, run }
}
function fighting() {
  const game = team()
  game.run(mage, 'START')
  return game
}
afterEach(() => {
  vi.restoreAllMocks()
})

it('卧室入口与竞技场精确坐标；职业独占，观战可重复，返回原位且仅记录首尾', () => {
  const { w, game, run } = team(['mage'])
  expect(rooms.bedroom.props.find((p) => p.id === BED_CONSOLE)).toMatchObject({
    x: 8,
    y: 2,
    w: 2,
    h: 1,
    actions: ['minigame'],
  })
  expect(w.room(ARENA)).toMatchObject({
    width: 20,
    height: 16,
    exits: [],
    props: [{ id: GAME_CONSOLE, x: 9, y: 1, w: 2, h: 1 }],
  })
  expect(w.registry.hasRoom(ARENA)).toBe(false)
  expect(w.state.objects[GAME_CONSOLE]).toBeUndefined()
  const roles = w.nearby(w.actor(archer)).find((t) => t.id === BED_CONSOLE)!.roles!
  expect(roles.map((r) => r.role)).toEqual([...classes, 'spectator'])
  expect(roles[0].occupied_by?.id).toBe(mage)
  expect(() => joinAs(w, archer, 'MaGe')).toThrow('已由')
  expect(w.actor(archer).mapId).toBe('bedroom')
  Object.assign(w.actor(HOST), { x: 9.125, y: 3.125, facing: 'left' })
  for (const id of [HOST, archer]) joinAs(w, id, 'spectator')
  const view = w.snapshot(HOST)
  expect(view.defense?.role).toBe('spectator')
  expect(view.defense?.fighters.map((f) => f.id)).toEqual([mage])
  expect(observe(w, w.actor(mage), {})).toMatchObject({ actors: [{ id: mage }] })
  for (const text of ['start', 'cancel', 'status', 'move 3 4', 'cast 3 4', 'shield'])
    expect(() => run(HOST, text)).toThrow('观战')
  expect(() => w.execute(HOST, { type: 'walk', x: 1, y: 0 })).toThrow('观战')
  run(HOST, 'exit')
  expect(w.actor(HOST)).toMatchObject({ mapId: 'bedroom', x: 9.125, y: 3.125, facing: 'left' })
  run(mage, 'exit')
  expect(game.occupant('mage')).toBeUndefined()
  joinAs(w, tank, 'mage')
  expect(w.log.entries.filter((e) => e.type === 'minigame')).toHaveLength(1)
  w.closeDefense()
  expect(w.defense).toBeUndefined()
  expect(w.log.entries.filter((e) => e.type === 'minigame').map((e) => e.summary)).toEqual([
    expect.stringContaining('启动了「星屿守卫战」'),
    expect.stringContaining('全员已返回温馨卧室'),
  ])
})

function finishTeam({ b, run }: ReturnType<typeof team>) {
  for (const f of b.living()) if (f.canAct || f.canMove) run(f.actor.id, 'end')
}

it('远程控制台与 world_move_to 共用 A*：按职业截断，避开控制台、同伴和敌人，不留异步路径', () => {
  const { w, b, run, tick } = fighting()
  const a = w.actor(mage),
    start = grid(a)
  expect(
    approachInteraction(w, mage, { action: 'minigame', target_entity_id: GAME_CONSOLE, text: 'status' }),
  ).toBeUndefined()
  expect(run(mage, '  StAtUs  ').battle?.fighters.map((f) => [f.hp, f.move_range])).toEqual([
    [120, 3],
    [110, 4],
    [320, 3],
    [90, 4],
  ])
  expect(b.status()).toMatchObject({ turn: 1, phase: 'player_turn', wave: 1, tokens: 1 })
  const initial = b.status()
  tick(1500)
  expect(b.status()).toEqual(initial)
  expect(grid(a)).toEqual(start)
  expect(w.snapshot(mage).defense?.reachable).toContainEqual({ x: 5, y: 8 })
  expect(w.snapshot(mage).defense?.reachable).not.toContainEqual({ x: 11, y: 8 })
  for (const target of ['9 1', '-1 42', '1 5 anything', '11 8', b.enemies[0].x + ' ' + b.enemies[0].y])
    expect(() => run(mage, 'move ' + target)).toThrow()
  expect(run(mage, 'mOVe  1，8')).toMatchObject({
    destination: { x: 1, y: 8 },
    position: { x: 5, y: 8 },
    steps: 3,
    remaining: 4,
    status: 'partial',
    can_move: false,
    can_act: true,
  })
  expect(w.snapshot(mage).defense?.reachable).toEqual([])
  expect(() => w.execute(mage, { type: 'walk', x: 1, y: 0 })).toThrow('移动已用完')
  const go = (id: string, x: number, y: number) =>
    perform(w, id, { tool: 'world_move_to', args: { map_id: ARENA, x, y } })
  expect(() => go(mage, 6, 8)).toThrow('移动已用完')
  expect(go(archer, 18, 8)).toMatchObject({ steps: 4, remaining: 3, status: 'partial', x: 15, y: 8 })
  expect(perform(w, tank, { tool: 'world_move_to', args: { target_entity_id: GAME_CONSOLE } })).toMatchObject(
    { steps: 3, remaining: 1, x: 9, y: 3 },
  )
  const before = grid(w.actor(producer)),
    candidates = b.reachable(producer)
  const safe = run(producer, 'retreat')
  expect(safe).toMatchObject({ can_move: false, can_act: true })
  expect(safe.steps).toBeLessThanOrEqual(4)
  expect(distance(before, safe.position!)).toBeLessThanOrEqual(4)
  expect(floor(ARENA, safe.position!, { [ARENA]: arena })).toBe(true)
  const gap = (p: typeof before) => Math.min(...b.enemies.map((e) => distance(p, e)))
  expect(gap(safe.position!)).toBe(Math.max(...candidates.map(gap)))
  tick(40)
  expect(grid(a)).toEqual({ x: 5, y: 8 })
  for (const f of b.living()) expect(w.motion.of(f.actor).path).toHaveLength(0)
})

it('我方各自行动：先打后撤、先移再打、end/pass，全部结束才切敌方；动画分步，刷新不依赖玩家耗时', () => {
  const { w, b, run, tick } = fighting()
  const e = b.enemies[0]
  Object.assign(e, { x: 4, y: 6 })
  expect(run(mage, 'cast 4 6')).toMatchObject({ can_move: true, can_act: false, acted: false, cooldown: 0 })
  expect(() => run(mage, 'cast 4 6')).toThrow('技能已用完')
  expect(run(tank, 'move 8 6')).toMatchObject({ can_move: false, can_act: true })
  expect(run(archer, 'pass')).toMatchObject({ acted: true })
  expect(() => run(archer, 'move 13 8')).toThrow('已结束')
  expect(run(mage, 'move 5 8')).toMatchObject({ acted: true })
  expect(run(tank, 'taunt')).toMatchObject({ acted: true })
  tick(80)
  expect(b.phase).toBe('player_turn')
  expect(run(producer, 'end')).toMatchObject({ phase: 'enemy_turn', acted: true })
  expect(() => run(producer, 'end')).toThrow('敌方回合')
  expect(() => run(tank, 'taunt')).toThrow('敌方回合')
  expect(() => w.execute(mage, { type: 'goto', mapId: ARENA, x: 6, y: 7 })).toThrow('敌方回合')
  tick(3)
  expect(grid(e)).toEqual({ x: 5, y: 6 })
  tick(26)
  expect(b.phase).toBe('enemy_turn')
  expect(distance(e, w.actor(tank))).toBeLessThanOrEqual(1.5)
  expect(b.fighters.get(tank)?.hp).toBe(320 - Math.round(14 * 0.6))
  tick(1)
  expect(b.status()).toMatchObject({ phase: 'player_turn', turn: 2, tokens: 2 })
  expect(b.status().fighters.every((f) => f.can_move && f.can_act && !f.acted)).toBe(true)
})

it('法师 3×3 包括四角且排除轴上第 2 格；充能菱形只打曼哈顿距离 ≤3 的 25 格', () => {
  for (const ult of [false, true]) {
    const { b, run } = fighting()
    const squares = []
    for (let dx = -4; dx <= 4; dx++)
      for (let dy = -4; dy <= 4; dy++)
        squares.push({ ...b.enemies[0], x: 5 + dx, y: 5 + dy, id: dx + ',' + dy, hp: 100 })
    b.enemies.splice(0, b.enemies.length, ...squares)
    if (ult) run(producer, 'charge 魔法师')
    const r = run(mage, (ult ? 'ult' : 'cast') + ' 5 5')
    const hits = r.hits!
    expect(hits).toHaveLength(ult ? 25 : 9)
    expect(hits.every((hit) => hit.damage === (ult ? 85 : 38))).toBe(true)
    const ids = hits.map((h) => h.id)
    for (const corner of ['-1,-1', '1,-1', '-1,1', '1,1']) expect(ids).toContain(corner)
    expect(ids).not.toContain('2,2')
    expect(ids.includes('2,0')).toBe(ult)
    expect(b.fighters.get(mage)?.charged).toBe(false)
    expect(b.effects().at(-1)?.kind).toBe(ult ? 'meteor' : 'square')
  }
})

it('射程与自动补位：失败原子回滚、超距最多用一次移动，弓手兼容简称、完整 ID 与 Boss 破甲', () => {
  const { w, b, run } = fighting()
  expect(() => run(mage, 'ult 9 6')).toThrow('充能')
  run(producer, 'charge ' + w.actor(mage).name)
  w.actor(mage).y = 7
  const before = b.status()
  expect(() => run(mage, 'ult 18 14')).toThrow('射程')
  expect(() => run(archer, 'attack abc')).toThrow('存活')
  expect(b.status()).toEqual(before)
  expect(run(mage, 'ult 18 7')).toMatchObject({ steps: 3, acted: true, charged: false })
  Object.assign(b.enemies[0], { x: 2, y: 8, kind: 'elite', hp: 190 })
  expect(run(archer, 'attack e1')).toMatchObject({ steps: 2, hits: [{ damage: 40, hp: 150 }], acted: true })
  for (const [cmd, damage] of [
    ['attack e_mob_1', 50],
    ['ult e1', 130],
    ['ult boss', 130],
  ] as const) {
    const game = fighting()
    const enemy = game.b.enemies[0]
    Object.assign(enemy, {
      x: 17,
      y: 8,
      hp: 190,
      kind: cmd.endsWith('boss') ? 'boss' : cmd.startsWith('ult') ? 'elite' : 'mob',
    })
    if (cmd.startsWith('ult')) game.run(producer, 'charge ' + archer)
    expect(game.run(archer, cmd)).toMatchObject({ hits: [{ damage }], can_move: true, can_act: false })
  }
  const game = fighting()
  game.run(mage, 'move 7 8')
  expect(() => game.run(mage, 'cast 14 8')).toThrow('射程')
  expect(game.run(mage, 'cast 13 8')).toMatchObject({ acted: true })
})

it('生产者每轮才产 Token，初 1 封顶 6；治疗按最大 HP 一半、拒绝满血与重复充能，昵称/职业/ID 都可用', () => {
  const game = fighting(),
    { w, b, run, tick } = game
  b.enemies.splice(1)
  const f = b.fighters.get(mage)!
  expect(() => run(producer, 'heal mage')).toThrow('已满')
  expect(() => run(producer, 'charge producer')).toThrow('无需充能')
  f.hp = 40
  expect(run(producer, 'heal ' + w.actor(mage).name)).toMatchObject({
    healed: 60,
    hp: 100,
    cooldown: 1,
    tokens: 0,
  })
  expect(() => run(producer, 'charge mage')).toThrow('技能已用完')
  tick(600)
  expect(b.tokens).toBe(0)
  const next = () => {
    Object.assign(b.enemies[0], { x: 1, y: 1 })
    finishTeam(game)
    tick(30)
  }
  next()
  expect(b.status().fighters[3].cd.heal).toBe(0)
  expect(run(producer, 'heal 魔法师')).toMatchObject({ healed: 20, hp: 120, tokens: 0 })
  next()
  expect(run(producer, 'charge ' + tank)).toMatchObject({ charged: true, cooldown: 0, tokens: 0 })
  next()
  expect(() => run(producer, 'charge 坦克')).toThrow('无需充能')
  for (let i = 0; i < 8; i++) next()
  expect(b.tokens).toBe(6)
})

it('仇恨优先级与盾击：近身、生产者、坦克 5 格、强嘲 2 回合/CD 2，移出范围仍锁定', () => {
  const game = fighting(),
    { w, b, run, tick } = game
  b.enemies.splice(1)
  const e = b.enemies[0]
  const target = (x: number, y: number) => {
    Object.assign(e, { x, y })
    b.advanceIfDone()
    return e.target
  }
  expect(target(1, 1)).toBe(producer)
  Object.assign(w.actor(mage), { x: 4, y: 10 })
  expect(target(5, 10)).toBe(mage)
  expect(target(12, 10)).toBe(tank)
  expect(target(12, 11)).toBe(producer)
  expect(target(9, 4)).toBe(tank)
  expect(run(tank, 'bash e1')).toMatchObject({ hits: [{ damage: 25 }], cooldown: 0, can_move: true })
  expect(e.taunt).toBe(1)
  expect(target(5, 10)).toBe(tank)
  finishTeam(game)
  tick(30)
  expect(e.taunt).toBe(0)
  Object.assign(e, { x: 14, y: 6 })
  expect(run(tank, 'taunt')).toMatchObject({ taunted: [e.id], cooldown: 2 })
  run(tank, 'move 6 6')
  expect(distance(e, w.actor(tank))).toBe(8)
  expect(e.taunt).toBe(2)
  finishTeam(game)
  tick(30)
  expect(e.taunt).toBe(1)
  expect(e.target).toBe(tank)
  expect(() => run(tank, 'taunt')).toThrow('1 回合')
  finishTeam(game)
  tick(30)
  expect(e.taunt).toBe(0)
  expect(run(tank, 'taunt').cooldown).toBe(2)
})

it('盾持续 3 回合，延长吸怪半径至 7，先减伤再消耗 180 护盾', () => {
  const game = fighting(),
    { b, run, tick } = game
  const f = b.fighters.get(tank)!
  b.enemies.splice(1)
  const e = b.enemies[0]
  Object.assign(e, { x: 16, y: 6 })
  run(producer, 'charge tank')
  expect(run(tank, 'shield')).toMatchObject({ shield: 180, charged: false })
  expect(e.target).toBe(tank)
  Object.assign(e, { x: 16, y: 7 })
  b.advanceIfDone()
  expect(e.target).toBe(producer)
  Object.assign(e, { x: 8, y: 5 })
  for (let i = 1; i <= 3; i++) {
    finishTeam(game)
    tick(30)
    expect(f.hp).toBe(320)
    expect(f.shieldTurns).toBe(3 - i)
    expect(f.shield).toBe(i === 3 ? 0 : 180 - 8 * i)
  }
  expect(() => run(tank, 'shield')).toThrow('充能')
})

it.each(['stay', 'move', 'shield'] as const)(
  'Boss 第 3 回合末预警，整轮任意思考后在下一敌方开始前原地引爆：%s',
  (choice) => {
    const game = fighting(),
      { w, b, run, tick } = game
    b.enemies.splice(1)
    const boss = b.enemies[0]
    Object.assign(boss, { x: 9, y: 2, kind: 'boss', id: 'e_boss', hp: 480 })
    const f = b.fighters.get(tank)!
    for (let i = 1; i <= 3; i++) {
      finishTeam(game)
      tick(29)
      expect(boss.shockTurn).toBeUndefined()
      tick(1)
      if (i === 1) expect(grid(boss)).toEqual({ x: 9, y: 4 })
      if (i < 3) expect(boss.shockTurn).toBeUndefined()
    }
    expect(b.status()).toMatchObject({ phase: 'player_turn', turn: 4, enemies: [{ shock_turn: 4 }] })
    expect(b.inShockZone(tank)).toBe(true)
    const snapshot = b.status()
    tick(2400)
    expect(b.status()).toEqual(snapshot)
    const hp = f.hp
    if (choice === 'move') run(tank, 'move 12 6')
    if (choice === 'shield') {
      run(producer, 'charge tank')
      run(tank, 'shield')
    }
    const outside = b.fighters.get(producer)!.hp
    expect(b.inShockZone(tank)).toBe(choice !== 'move')
    const pos = grid(boss)
    finishTeam(game)
    expect(b.phase).toBe('enemy_turn')
    expect(f.hp).toBe(choice === 'stay' ? hp - Math.round(24 * 0.6) : hp)
    if (choice === 'shield') expect(f.shield).toBe(166)
    expect(b.fighters.get(producer)!.hp).toBe(outside)
    expect(boss.shockTurn).toBeUndefined()
    expect(b.effects().some((fx) => fx.kind === 'shock' && distance(fx.to, pos) === 0)).toBe(true)
    tick(30)
    expect(b.turn).toBe(5)
    expect(boss.shockTurn).toBeUndefined()
    for (let i = 0; i < 2; i++) {
      finishTeam(game)
      tick(30)
    }
    expect(boss.shockTurn).toBe(7)
    run(tank, 'cancel')
    tick(50)
    expect(b.status()).toMatchObject({ phase: 'ready', wave: 0, turn: 0, kills: 0, enemies: [], tokens: 1 })
    expect(b.effects()).toHaveLength(0)
    expect(grid(w.actor(tank))).toEqual(jobs.tank.start)
    expect(run(tank, 'start')).toMatchObject({ phase: 'player_turn', turn: 1 })
    expect(b.status().fighters[2]).toMatchObject({
      shield: 0,
      shield_turns: 0,
      hp: 320,
      charged: false,
      cd: { taunt: 0 },
    })
  },
)

it('生产者倒下或无生产者时全灭立即结束；旁观者不拉仇恨；失败可重开', () => {
  for (const hasProducer of [true, false]) {
    const game = team(hasProducer ? ['mage', 'producer'] : ['mage'])
    const { w, b, run, tick } = game
    joinAs(w, HOST, 'spectator')
    run(mage, 'start')
    b.enemies.splice(1)
    const victim = b.fighters.get(hasProducer ? archer : mage)!
    victim.hp = 1
    Object.assign(b.enemies[0], { x: victim.actor.x + 1, y: victim.actor.y })
    finishTeam(game)
    tick(30)
    expect(b.phase).toBe('defeat')
    expect(b.enemies[0].target).toBe(victim.actor.id)
    expect(b.timeline.tempBook.some((e) => e.payload.kind === 'down')).toBe(true)
    expect(b.timeline.tempBook.some((e) => e.payload.kind === 'producer_hit')).toBe(hasProducer)
    expect(run(mage, 'start')).toMatchObject({ phase: 'player_turn', turn: 1 })
    expect(victim.hp).toBe(jobs[victim.role].hp)
  }
})

it('掉线、强制结束与动画中取消：离队补齐最后一个行动位，重开后旧指令失效', () => {
  const { w, run, tick, b } = team(['tank', 'mage'])
  joinAs(w, HOST, 'archer')
  run(HOST, 'start')
  const revision = b.turnRevision
  expect(() => run(mage, 'end_team ' + revision)).toThrow('人类')
  run(HOST, 'end')
  run(mage, 'pass')
  w.leaveDefense(archer)
  expect(b.phase).toBe('enemy_turn')
  tick(4)
  run(mage, 'cancel')
  tick(100)
  expect(b.phase).toBe('ready')
  run(HOST, 'start')
  expect(() => run(HOST, 'end_team ' + revision)).toThrow('更新')
  run(HOST, 'end_team ' + b.turnRevision)
  expect(b.status().fighters.every((f) => f.acted)).toBe(true)
  tick(30)
  expect(b.status()).toMatchObject({ phase: 'player_turn', turn: 2 })
})

it('副本隔离传送、召唤、牵手、家园物品、天气和待机托管；走位不跨图', () => {
  const { w, run, tick } = team(['tank'])
  const blocked: Command[] = [
    { type: 'travel', mapId: 'courtyard' },
    { type: 'goto', mapId: 'bedroom', x: 8, y: 3 },
    { type: 'visit', target: HOST },
    { type: 'summon', target: HOST },
    { type: 'interact', target: HOST, action: 'hold_hands' },
    { type: 'weather', weather: 'rainy' },
    { type: 'pond' },
  ]
  for (const c of blocked) expect(() => w.execute(mage, c)).toThrow(inGameHint)
  for (const type of ['visit', 'summon'] as const)
    expect(() => w.execute(HOST, { type, target: mage })).toThrow(inGameHint)
  expect(() => w.execute(HOST, { type: 'travel', mapId: ARENA })).toThrow(inGameHint)
  expect(() => approachInteraction(w, mage, { target_entity_id: 'obj_bed_main', action: 'sit' })).toThrow(
    inGameHint,
  )
  expect(() => perform(w, mage, { tool: 'world_move_to', args: { map_id: 'bedroom', x: 1, y: 1 } })).toThrow(
    inGameHint,
  )
  expect(() => w.send(mage, 'private', '外部消息', HOST)).toThrow()
  expect(() => w.send(HOST, 'private', '内部消息', mage)).toThrow()
  w.send(HOST, 'broadcast', '只对家园')
  expect(w.log.messages.at(-1)?.visibleTo).not.toContain(mage)
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  expect(w.log.mailbox.pending.some((d) => d.id === mage)).toBe(false)
  expect(w.snapshot(mage).weather).toBe('night_clear')
  w.online.add(mage)
  const start = structuredClone(w.actor(mage))
  for (let i = 0; i < 780; i++) {
    w.idle.tick(mage, 'sleep')
    tick(1)
  }
  expect(w.actor(mage)).toEqual(start)
  expect(w.idle.effect(mage)).toBeUndefined()
  run(mage, 'exit')
  w.execute(mage, { type: 'interact', target: HOST, action: 'hold_hands' })
  expect(() => joinAs(w, mage, 'tank')).toThrow('松手')
  expect(() => joinAs(w, HOST, 'archer')).toThrow('松手')
})

it('真实 SQLite：副本三轨、私聊、动作、中途自动保存均隔离；关档回卧室，异常 inst_* 清理', async () => {
  const SQL = await initSQL(),
    root = mkdtempSync(join(tmpdir(), 'defense-unit-'))
  try {
    const store = new Store(SQL, root, () => new Uint8Array())
    const save = store.open({ name: '星屿守卫', members: [mage, archer, tank] }),
      w = save.world
    const file = join(root, 'saves', save.id, 'world.sqlite')
    byConsole(w)
    Object.assign(w.actor(mage), { x: 9.125, y: 3.25, facing: 'left' })
    const invoke = new GameToolExecutor(save, mage, new AbortController().signal, 30)
    const use = (name: string, args: unknown = {}) => invoke.execute('world_' + name, args)
    joinAs(w, HOST, 'tank')
    expect(await use('get_status', { target_id: BED_CONSOLE })).toMatchObject({
      roles: expect.arrayContaining([
        { role: 'tank', name: '坦克', occupied_by: { id: HOST, name: '用户' } },
      ]),
    })
    await use('interact', { action: 'minigame', target_entity_id: BED_CONSOLE, text: 'mage' })
    joinAs(w, archer, 'archer')
    const game = w.defense!
    const interact = (text: string) =>
      use('interact', { action: 'minigame', target_entity_id: GAME_CONSOLE, text })
    await interact('start')
    w.send(HOST, 'area', 'TEMP-VOICE-ONLY')
    w.send(HOST, 'private', 'TEMP-SECRET', archer)
    expect(await use('read_messages')).toMatchObject([{ content: 'TEMP-VOICE-ONLY' }])
    expect(await use('read_messages')).toEqual([])
    expect(w.snapshot(mage).defense?.messages.map((m) => m.content)).toEqual(['TEMP-VOICE-ONLY'])
    expect(w.snapshot(archer).defense?.messages).toHaveLength(2)
    expect(w.snapshot(tank).defense).toBeUndefined()
    expect(w.snapshot(mage).actors.find((a) => a.id === HOST)?.bubble).toBeUndefined()
    expect(await use('send_message', { content: 'TEMP-BUBBLE' })).toMatchObject({ msg_seq: 3 })
    expect(w.snapshot(HOST).actors.find((a) => a.id === mage)?.bubble).toBe('TEMP-BUBBLE')
    game.timeline.perceive(mage, 'TEMP-SENSE')
    expect(await interact('status')).toMatchObject({ _perception: ['TEMP-SENSE'] })
    expect(await interact('status')).not.toHaveProperty('_perception')
    expect(await use('move_to', { map_id: ARENA, x: 1, y: 8 })).toMatchObject({
      steps: 3,
      remaining: 4,
      status: 'partial',
      x: 5,
      y: 8,
    })
    expect(await use('get_status')).toMatchObject({
      phase: 'player_turn',
      turn: 1,
      can_move: false,
      can_act: true,
    })
    await interact('end')
    cmd(w, HOST, 'end')
    cmd(w, archer, 'pass')
    for (let i = 0; i < 30; i++) w.tick()
    expect(game.battle.turn).toBe(2)
    game.timeline.log('boss', 'TEMP-BOOK')
    await expect(use('manage_notebook', { op: 'replace', content: '约好明天再一起挑战' })).resolves.toBe(
      '约好明天再一起挑战',
    )
    await expect(
      use('manage_encyclopedia', { op: 'create', title: '战术手册', content: '先保护队友', tags: ['防守'] }),
    ).resolves.toMatchObject({ entry_id: expect.any(String) })
    await expect(use('enter_idle', { activity: 'stand', summary: 'TEMP-REPORT' })).rejects.toThrow()
    save.persist()
    const data = readFileSync(file),
      db = new SQL.Database(data)
    for (const s of ['TEMP-', ARENA, GAME_CONSOLE, 'e_mob_1']) expect(data.includes(s)).toBe(false)
    expect(
      db.exec("SELECT map_id,x,y,facing FROM characters WHERE character_id='" + mage + "'")[0].values,
    ).toEqual([['bedroom', 9.125, 3.25, 'left']])
    for (const table of ['messages', 'conversations', 'minigame_records'])
      expect(db.exec('SELECT count(*) FROM ' + table)[0].values[0][0]).toBe(0)
    db.close()
    expect(save.logs({ kind: 'book', filter: 'minigame' })).toHaveLength(1)
    expect(save.memory.counts(mage, invoke.cursor)).toEqual({ mailbox: 2, messages: 0 })
    expect(save.memory.mailbox(mage, { ...invoke.cursor }, {}, true).map((e) => e.type)).toEqual([
      'task_created',
      'minigame',
    ])
    await interact('exit')
    expect(game.timeline.tempPerception.has(mage)).toBe(false)
    expect(w.snapshot(mage).actors.find((a) => a.id === mage)?.bubble).toBeUndefined()
    save.close()
    expect(game.timeline.tempBook).toHaveLength(0)
    expect(game.timeline.tempMessages).toHaveLength(0)
    expect(game.timeline.tempPerception.size).toBe(0)
    const next = store.open({ id: save.id })
    expect(next.memory.encyclopedia.manage(mage, { op: 'list' })).toMatchObject({
      entries: [{ title: '战术手册' }],
    })
    expect(next.memory.recall(mage, { op: 'search', query: 'TEMP-' })).toEqual({ results: [] })
    expect(next.memory.recall(mage, { op: 'search', query: '先保护队友' })).toMatchObject({
      results: [{ source: 'encyclopedia', title: '战术手册' }],
    })
    expect(next.logs({ kind: 'book', filter: 'minigame' })).toHaveLength(2)
    expect(next.world.actor(mage)).toMatchObject({ x: 9.125, y: 3.25, facing: 'left', mapId: 'bedroom' })
    next.close()
    const stale = new SQL.Database(readFileSync(file))
    stale.run("UPDATE characters SET x=99,y=-1,map_id='inst_legacy',following_id=? WHERE character_id=?", [
      HOST,
      mage,
    ])
    stale.run("UPDATE characters SET map_id=?,object_id='obj_living_sofa' WHERE character_id=?", [
      ARENA,
      HOST,
    ])
    writeFileSync(file, stale.export())
    stale.close()
    const restored = store.open({ id: save.id })
    for (const id of [mage, HOST]) {
      const a = restored.world.actor(id)
      expect(a.mapId).toBe('bedroom')
      expect(distance(a, rooms.bedroom.entry)).toBeLessThanOrEqual(1)
      expect(a.seat || a.partner || a.following).toBeFalsy()
      expect(floor(a.mapId, a)).toBe(true)
    }
    restored.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('全队主动离场不算阵亡：观战者留下时退回准备态，最终记录保留中途退出进度', () => {
  const { w, b, run } = fighting()
  joinAs(w, HOST, 'spectator')
  for (const id of [producer, tank, archer, mage]) run(id, 'exit')
  expect(b.phase).toBe('ready')
  expect(b.enemies).toHaveLength(0)
  run(HOST, 'exit')
  expect(w.log.entries.at(-1)?.summary).toContain('中途退出 · 抵达第 1 波')
})

it('四人协作实战：只用真实控制台和每轮 30 帧演算，守住三波，战后可重新出发', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
  const game = team(),
    { run, tick, b } = game
  run(tank, 'start')
  const batches: number[] = []
  for (let i = 0; i < 60 && b.running; i++) {
    const status = () => run(tank, 'status').battle!
    const { fighters, enemies, wave } = status()
    if (batches.length < wave) batches.push(enemies.length)
    const [m, a, t, p] = fighters
    const heal = fighters
      .filter((f) => f.hp && f.hp <= f.max / 2)
      .sort((x, y) => x.hp / x.max - y.hp / y.max)[0]
    if (p.hp && b.tokens) {
      if (heal) run(producer, 'heal ' + heal.role)
      else {
        const target = [...(t.shield < 50 ? [t] : []), m, a].find((f) => f.hp && !f.charged)
        if (target) run(producer, 'charge ' + target.role)
      }
    }
    const current = (id: string) => status().fighters.find((f) => f.id === id)!
    if (t.hp) {
      const foe = enemies.find((e) => distance(e, t) <= 2)
      if (current(tank).charged && t.shield < 50) run(tank, 'shield')
      else if (foe) run(tank, 'bash ' + foe.alias)
      else if (!t.cd.taunt && enemies.some((e) => distance(e, t) <= 5)) run(tank, 'taunt')
    }
    if (m.hp) {
      const ult = current(mage).charged,
        foes = status().enemies
      const score = (p: (typeof foes)[number]) => foes.filter((e) => inSpell(p, e, ult)).length
      const best = foes.filter((e) => distance(e, m) <= (ult ? 7 : 6)).sort((a, b) => score(b) - score(a))[0]
      if (best) run(mage, (ult ? 'ult ' : 'cast ') + best.x + ' ' + best.y)
    }
    if (a.hp) {
      const ult = current(archer).charged
      const target = status()
        .enemies.filter((e) => distance(e, a) <= (ult ? 8 : 7))
        .sort((a, b) => (ult ? b.hp - a.hp : a.hp - b.hp))[0]
      if (target) run(archer, (ult ? 'ult ' : 'attack ') + target.id)
    }
    finishTeam(game)
    tick(30)
  }
  expect(batches).toEqual([4, 6, 5])
  expect(b.status()).toMatchObject({ phase: 'victory', kills: 15, wave: 3, enemies: [] })
  run(mage, 'start')
  expect(b.status()).toMatchObject({ phase: 'player_turn', turn: 1, wave: 1, tokens: 1, kills: 0 })
  expect(b.enemies).toHaveLength(4)
})

it('回合走格保留职业移距差，不继承家园三倍速；全员进场不产生额外天气日志，重入看不到旧气泡', () => {
  const { w, run, tick } = team()
  joinAs(w, HOST, 'spectator')
  run(mage, 'start')
  w.climate.reset({ weatherMode: 'auto', weatherMinutes: 1 }, 1)
  for (const id of [mage, archer, tank, producer]) {
    const a = w.actor(id)
    run(id, 'move ' + (id === archer ? '18 ' : '1 ') + a.y)
  }
  tick(20)
  for (const [i, id] of [mage, archer, tank, producer].entries()) {
    const spec = jobs[classes[i]]
    expect(Math.abs(spec.start.x - w.actor(id).x)).toBe(spec.move)
  }
  expect(w.climate.remaining).toBe(1)
  w.send(archer, 'area', '第一场')
  expect(w.snapshot(HOST).defense?.messages).toHaveLength(1)
  run(HOST, 'exit')
  run(tank, 'exit')
  joinAs(w, tank, 'spectator')
  w.execute(HOST, { type: 'speed', multiplier: 3 })
  joinAs(w, HOST, 'tank')
  expect(w.snapshot(HOST).defense?.messages).toEqual([])
  expect(w.snapshot(HOST).actors.find((a) => a.id === archer)?.bubble).toBeUndefined()
  run(HOST, 'move 1 6')
  tick(20)
  expect(w.actor(HOST).x).toBeCloseTo(9 - 3)
  w.closeDefense()
  expect(w.log.entries.map((e) => e.type)).toEqual(['start', 'minigame', 'minigame'])
  tick(1)
  expect(w.log.entries.at(-1)?.type).toBe('weather')
})

it('临时时间线多人部分私聊：成员交集校验、旁观者不接收、退回再进不回放', () => {
  const { w, game } = team()
  const send = (target_ids: string[]) =>
    perform(w, mage, {
      tool: 'world_send_message',
      args: { scope: 'private', target_ids, content: '仅小队可见' },
    })
  expect(() => send([archer, HOST])).toThrow('副本')
  expect(game.timeline.tempMessages).toHaveLength(0)
  expect(send([tank, archer])).toMatchObject({ recipients: [tank, archer], resolved_scope: 'private' })
  expect(game.timeline.readMessages(producer)).toEqual([])
  expect(game.timeline.readMessages(archer)).toMatchObject([
    { content: '仅小队可见', recipients: expect.arrayContaining([archer, tank]) },
  ])
  expect(w.log.messages).toHaveLength(0)
  w.leaveDefense(archer)
  joinAs(w, archer, 'archer')
  expect(game.timeline.readMessages(archer, { mode: 'history' })).toEqual([])
  expect(w.snapshot(producer).actors.find((a) => a.id === mage)?.bubble).toBeUndefined()
  expect(() => w.send(HOST, 'private', '也不许越界', [mage, tank])).toThrow()
})
