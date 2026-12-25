import { beforeEach, afterEach, describe, it, expect } from 'vitest'
import { AgentRuntime } from '../src/gateway/runtime'
import type { Turn } from '../src/gateway'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { presets, rooms } from '../src/assets/home'
import { HOST, type Command } from '../src/shared/model'
import { ARENA, BED_CONSOLE, GAME_CONSOLE } from '../src/shared/defense'
import { GOMOKU, GOMOKU_TABLE, GOMOKU_BOARD, gomokuCoord } from '../src/shared/gomoku'
import { createWorld, type WorldCore } from '../src/core/world'
import { floor } from '../src/core/world/path'
import { Store, type Save } from '../src/storage'
import { GameToolExecutor } from '../src/core/tools'

const [black, white, guest, other] = presets.map((p) => p.id)
function byTable(w: WorldCore) {
  for (const a of w.state.actors) Object.assign(a, { mapId: 'study_room', x: 7, y: 9 })
}
const joinAs = (w: WorldCore, id: string, text: string) =>
  w.execute(id, { type: 'interact', target: GOMOKU_TABLE, action: 'minigame', text })
const cmd = (w: WorldCore, id: string, text: string, turnRevision?: number) =>
  w.execute(id, { type: 'interact', target: GOMOKU_BOARD, action: 'minigame', text, turnRevision })
function playing() {
  const w = createWorld(presets, 'sunny')
  byTable(w)
  joinAs(w, black, 'black')
  joinAs(w, white, 'white')
  cmd(w, white, 'start')
  return w
}

describe('五子棋 · 入场和对局', () => {
  it('书房棋桌是唯一入口，黑白各一席、多人可旁观；末人离场才撤桌', () => {
    const w = createWorld(presets, 'sunny')
    byTable(w)
    expect(rooms.study_room.props.find((p) => p.id === GOMOKU_TABLE)).toMatchObject({
      x: 7,
      y: 10,
      w: 2,
      h: 1,
      actions: ['minigame'],
    })
    expect(w.room(GOMOKU)).toMatchObject({
      width: 16,
      height: 14,
      exits: [],
      props: [{ id: GOMOKU_BOARD, actions: ['minigame'] }],
    })
    expect(w.registry.hasRoom(GOMOKU)).toBe(false)
    expect(() => joinAs(w, black, 'mage')).toThrow('座位')
    expect(w.gomoku).toBeUndefined()
    const origin = { mapId: 'study_room', x: 7.125, y: 9.25, facing: 'left' }
    Object.assign(w.actor(black), origin)
    expect(joinAs(w, black, ' BLACK ')).toMatchObject({ role: 'black', map_id: GOMOKU, phase: 'ready' })
    expect(() => cmd(w, black, 'start')).toThrow('入座')
    expect(() => joinAs(w, white, '黑棋')).toThrow('已由')
    expect(w.actor(white).mapId).toBe('study_room')
    joinAs(w, white, 'white')
    expect(() => joinAs(w, guest, 'white')).toThrow('已由')
    joinAs(w, guest, 'spectator')
    joinAs(w, other, '观战')
    const start = cmd(w, white, 'START')
    expect(start.gomoku).toMatchObject({
      spectators: 2,
      players: { black: { id: black }, white: { id: white } },
      turn: 'black',
      your_turn: false,
    })
    for (const text of ['start', 'place H8', 'resign', 'cancel', 'status'])
      expect(() => cmd(w, guest, text)).toThrow('观战')
    cmd(w, guest, 'exit')
    expect(w.gomoku?.turnRevision).toBe(start.turnRevision)
    cmd(w, black, 'place H8')
    cmd(w, black, 'exit')
    expect(w.actor(black)).toMatchObject(origin)
    expect(w.gomoku?.status(white)).toMatchObject({ phase: 'ready', reason: 'exit', moves_count: 0 })
    expect(() => cmd(w, white, 'start')).toThrow('入座')
    joinAs(w, guest, 'black')
    cmd(w, guest, 'start')
    cmd(w, white, 'exit')
    cmd(w, guest, 'exit')
    expect(w.gomoku?.ids).toEqual([other])
    cmd(w, other, 'exit')
    expect(w.gomoku).toBeUndefined()
    expect(w.log.entries.filter((e) => e.type === 'minigame').map((e) => e.payload.phase)).toEqual([
      'enter',
      'exit',
    ])
  })

  it.each(['H8', 'h8', '8 8', '8,8', '８，８'])(
    'place %s 统一映射天元，棋谱、渲染坐标与 ASCII 一致',
    (coord) => {
      const w = playing()
      const before = w.snapshot(white).gomoku!
      const move = cmd(w, black, '  PLACE  ' + coord + '  ', before.turnRevision)
      expect(move.gomoku).toMatchObject({
        last_move: 'H8',
        recent_moves: ['B:H8'],
        moves_count: 1,
        turn: 'white',
      })
      const next = cmd(w, white, 'status').gomoku!
      expect(next.your_turn).toBe(true)
      expect(next.version).toBe(before.turnRevision + 1)
      const rows = next.board.split('\n')
      expect(rows).toHaveLength(16)
      expect(rows[0]).toBe('   ABCDEFGHIJKLMNO')
      expect(rows[8]).toBe(' 8 .......X.......')
      cmd(w, white, 'place 15,1')
      expect(w.snapshot(black).gomoku?.lastMove).toEqual({ x: 14, y: 0 })
      expect(w.snapshot(black).gomoku?.board[0]).toBe('..............O')
      expect(before.board[7]).toBe('...............')
      expect(w.gomoku?.status(black).recent_moves).toEqual(['B:H8', 'W:O1'])
    },
  )

  it('越界、复合命令、错手、重复落子和过期版本均无副作用', () => {
    const w = playing()
    const game = w.gomoku!
    const before = game.view(black)
    for (const text of [
      'place 0 1',
      'place P1',
      'place A0',
      'place O16',
      'place 1,16',
      'place 1.5,2',
      'place',
      'place H8\nresign',
      'start',
      'cancel 1',
    ])
      expect(() => cmd(w, black, text)).toThrow()
    expect(() => cmd(w, white, 'place A1')).toThrow('轮到')
    expect(game.view(black)).toEqual(before)
    cmd(w, black, 'place A1')
    const after = game.view(white)
    expect(() => cmd(w, white, 'place 1,1')).toThrow('已有棋子')
    expect(() => cmd(w, white, 'place B1', before.turnRevision)).toThrow('棋局已更新')
    expect(game.view(white)).toEqual(after)
    expect(game.timeline.tempBook.map((e) => e.payload.kind)).toEqual(['start', 'move'])
  })

  it.each([
    ['横', 'A1 B1 C1 D1 E1'],
    ['竖', 'A1 A2 A3 A4 A5'],
    ['左上至右下', 'A1 B2 C3 D4 E5'],
    ['左下至右上', 'A5 B4 C3 D2 E1'],
  ])('%s五连胜，终局锁盘，重开交换先手且版本继续递增', (_, line) => {
    const w = playing()
    const points = line.split(' ')
    points.forEach((p, i) => {
      if (i) cmd(w, white, 'place O' + i)
      cmd(w, black, 'place ' + p)
    })
    const game = w.gomoku!
    const end = game.status(black)
    expect(end).toMatchObject({
      phase: 'victory',
      winner: 'black',
      reason: 'five',
      win_line: points,
      moves_count: 9,
    })
    expect(game.view(white).winLine.map(({ x, y }) => gomokuCoord(x, y))).toEqual(points)
    expect(() => cmd(w, white, 'place O5')).toThrow()
    const rematch = cmd(w, black, 'start').gomoku!
    expect(rematch).toMatchObject({
      role: 'white',
      turn: 'black',
      your_turn: false,
      moves_count: 0,
      recent_moves: [],
    })
    expect(rematch.version).toBeGreaterThan(end.version)
    expect(game.view(black).winLine).toEqual([])
    expect(() => cmd(w, white, 'place O5', end.version)).toThrow('更新')
    cmd(w, white, 'place O5', rematch.version)
  })

  it('无禁手：白棋补中间一手连成六子也胜，高亮五子包含最后一手', () => {
    const w = playing()
    const fillers = ['A1', 'A2', 'A3', 'A4', 'A6', 'A7']
    ;['A8', 'B8', 'C8', 'E8', 'F8', 'D8'].forEach((p, i) => {
      cmd(w, black, 'place ' + fillers[i])
      cmd(w, white, 'place ' + p)
    })
    const end = w.gomoku!.status(white)
    expect(end.winner).toBe('white')
    expect(end.win_line).toHaveLength(5)
    expect(end.win_line).toContain('D8')
  })

  it('真实交替填满 225 手和棋，最后一手前不提前判和', () => {
    const w = playing()
    // 每行两黑两白，下一行反色：横竖斜都没有五连。
    const moves = [[], []] as string[][]
    for (let y = 0; y < 15; y++)
      for (let x = 0; x < 15; x++) {
        moves[(x + 2 * y) % 4 < 2 ? 0 : 1].push(gomokuCoord(x, y))
      }
    for (let i = 0; i < 224; i++) cmd(w, i % 2 ? white : black, 'place ' + moves[i % 2][Math.floor(i / 2)])
    expect(w.gomoku?.phase).toBe('playing')
    const draw = cmd(w, black, 'place ' + moves[0][112]).gomoku!
    expect(draw).toMatchObject({ phase: 'draw', moves_count: 225 })
    expect(draw.winner).toBeUndefined()
    expect(draw.recent_moves).toHaveLength(6)
    expect(cmd(w, white, 'start').gomoku).toMatchObject({ role: 'black', your_turn: true, moves_count: 0 })
  })

  it('取消清盘保留座位，认输判对方胜，拒绝结算两次', () => {
    const w = playing()
    const move = cmd(w, black, 'place B3')
    const cancel = cmd(w, black, 'cancel')
    expect(cancel.gomoku).toMatchObject({ phase: 'ready', reason: 'cancel', moves_count: 0 })
    expect(cancel.turnRevision).toBeGreaterThan(move.turnRevision!)
    expect(() => cmd(w, white, 'resign')).toThrow()
    expect(cmd(w, black, 'start').role).toBe('black')
    const resign = cmd(w, white, 'resign')
    expect(resign.gomoku).toMatchObject({ phase: 'victory', reason: 'resign', winner: 'black' })
    expect(() => cmd(w, black, 'resign')).toThrow()
    expect(w.gomoku?.turnRevision).toBe(resign.turnRevision)
  })
})

describe('五子棋 · 副本边界', () => {
  it('禁带牵手关系入场；棋手不可传送、召唤、牵手、走路或被家园托管', () => {
    const w = createWorld(presets, 'sunny')
    byTable(w)
    w.execute(black, { type: 'interact', target: HOST, action: 'hold_hands' })
    expect(() => joinAs(w, black, 'black')).toThrow('松手')
    expect(() => joinAs(w, HOST, 'white')).toThrow('松手')
    w.execute(black, { type: 'interact', target: HOST, action: 'release_hands' })
    joinAs(w, black, 'black')
    const blocked: Command[] = [
      { type: 'travel', mapId: 'study_room' },
      { type: 'walk', x: 1, y: 0 },
      { type: 'goto', mapId: GOMOKU, x: 7, y: 8 },
      { type: 'visit', target: HOST },
      { type: 'summon', target: HOST },
      { type: 'interact', target: HOST, action: 'hold_hands' },
      { type: 'interact', target: 'obj_study_computer', action: 'read' },
    ]
    for (const c of blocked) expect(() => w.execute(black, c)).toThrow()
    for (const type of ['visit', 'summon'] as const)
      expect(() => w.execute(HOST, { type, target: black })).toThrow()
    expect(() => w.execute(HOST, { type: 'travel', mapId: GOMOKU })).toThrow()
    w.online.add(black)
    const before = structuredClone(w.actor(black))
    for (let i = 0; i < 780; i++) {
      w.idle.tick(black, 'sleep')
      w.tick()
    }
    expect(w.actor(black)).toEqual(before)
    expect(w.idle.effect(black)).toBeUndefined()
  })

  it('棋室和守卫战可同时开桌，不可串座、跨副本执行命令、越界私聊或收家园广播', () => {
    const w = playing()
    Object.assign(w.actor(other), { mapId: 'bedroom', x: 8, y: 3 })
    const consoleAction = (id: string, target: string, text: string) =>
      w.execute(id, { type: 'interact', target, action: 'minigame', text })
    consoleAction(other, BED_CONSOLE, 'mage')
    expect(w.actor(other).mapId).toBe(ARENA)
    expect(() => consoleAction(black, BED_CONSOLE, 'tank')).toThrow()
    expect(() => consoleAction(black, GAME_CONSOLE, 'start')).toThrow()
    expect(() => joinAs(w, other, 'spectator')).toThrow()
    expect(() => cmd(w, other, 'resign')).toThrow()
    expect(w.snapshot(other).gomoku).toBeUndefined()
    expect(w.snapshot(black).defense).toBeUndefined()
    expect(w.snapshot(HOST).gomoku).toBeUndefined()
    for (const id of [other, HOST]) {
      expect(() => w.send(black, 'private', '不能部分送达', [white, id])).toThrow()
      expect(() => w.send(id, 'private', '越界', black)).toThrow()
    }
    expect(() => w.send(black, 'broadcast', '全屋广播')).toThrow()
    w.send(HOST, 'broadcast', '家园')
    expect(w.log.messages.at(-1)?.visibleTo).not.toContain(black)
    w.send(other, 'area', '战场')
    w.send(black, 'area', '棋室')
    expect(w.defense?.timeline.tempMessages.map((m) => m.content)).toEqual(['战场'])
    expect(w.gomoku?.timeline.tempMessages.map((m) => m.content)).toEqual(['棋室'])
    cmd(w, black, 'exit')
    cmd(w, white, 'exit')
    expect(w.gomoku).toBeUndefined()
    expect(w.defense?.role(other)).toBe('mage')
    consoleAction(other, GAME_CONSOLE, 'exit')
  })

  it('观战者只能看到在场期间对自己可见的桌边消息；退场后同一人再入场不回放', () => {
    const w = playing()
    w.send(black, 'area', '入座前')
    joinAs(w, guest, 'spectator')
    joinAs(w, HOST, 'spectator')
    w.send(guest, 'area', '好棋')
    w.send(black, 'private', '悄悄话', [white, HOST])
    const messages = (id: string) => w.snapshot(id).gomoku!.messages.map((m) => m.content)
    expect(messages(HOST)).toEqual(['好棋', '悄悄话'])
    expect(messages(guest)).toEqual(['好棋'])
    expect(w.snapshot(guest).actors.find((a) => a.id === black)?.bubble).toBeUndefined()
    const timeline = w.gomoku!.timeline
    expect(timeline.readMessages(white).map((m) => m.content)).toEqual(['入座前', '好棋', '悄悄话'])
    expect(timeline.readMessages(white)).toEqual([])
    cmd(w, HOST, 'exit')
    expect(timeline.tempPerception.has(HOST)).toBe(false)
    joinAs(w, HOST, 'spectator')
    expect(messages(HOST)).toEqual([])
    expect(timeline.readMessages(HOST, { mode: 'history' })).toEqual([])
  })

  it('实库中途保存只投影书房原位；本人显式记忆落盘，临时三轨不入库，关档清空', async () => {
    const SQL = await initSQL()
    const root = mkdtempSync(join(tmpdir(), 'gomoku-unit-'))
    const store = new Store(SQL, root, () => new Uint8Array())
    let active: ReturnType<Store['open']> | undefined
    try {
      const save = (active = store.open({ name: '棋室', members: [black, white, guest] }))
      const file = join(root, 'saves', save.id, 'world.sqlite')
      const w = save.world
      byTable(w)
      const origin = { mapId: 'study_room', x: 7.125, y: 9.25, facing: 'left' }
      Object.assign(w.actor(black), origin)
      const invoke = new GameToolExecutor(save, black, new AbortController().signal, 30)
      const use = (name: string, args: unknown = {}) => invoke.execute('world_' + name, args)
      const action = (target_entity_id: string, text: string) => ({
        target_entity_id,
        action: 'minigame',
        text,
      })
      const plan = { goal: '入座', steps: [{ tool: 'world_interact', args: action(GOMOKU_TABLE, 'black') }] }
      await expect(use('submit_plan', plan)).rejects.toThrow('不放入计划')
      joinAs(w, HOST, 'white')
      expect(await use('get_status', { target_id: GOMOKU_TABLE })).toMatchObject({
        roles: expect.arrayContaining([
          { role: 'white', name: '白棋', occupied_by: { id: HOST, name: '用户' } },
        ]),
      })
      await use('interact', action(GOMOKU_TABLE, 'black'))
      joinAs(w, guest, 'spectator')
      const spectator = new GameToolExecutor(save, guest, new AbortController().signal, 30)
      expect(
        await spectator.execute('world_enter_idle', { activity: 'stand', summary: '留场' }),
      ).toMatchObject({ watching: true })
      await expect(use('enter_idle', { activity: 'stand', summary: '待机' })).rejects.toThrow()
      await expect(use('submit_plan', plan)).rejects.toThrow()
      await expect(use('inventory', { op: 'list' })).rejects.toThrow()
      await expect(use('move_to', { map_id: GOMOKU, x: 4, y: 5 })).rejects.toThrow()
      const board = (text: string) => use('interact', action(GOMOKU_BOARD, text))
      await board('start')
      await board('place h8')
      expect(await use('get_status')).toMatchObject({ gomoku: { turn: 'white', last_move: 'H8' } })
      const timeline = w.gomoku!.timeline
      w.send(HOST, 'area', 'G-TEMP-VOICE')
      w.send(HOST, 'private', 'G-TEMP-PRIVATE', guest)
      expect(await use('read_messages')).toMatchObject([{ content: 'G-TEMP-VOICE' }])
      expect(await use('read_messages')).toEqual([])
      expect(await use('read_mailbox')).toMatchObject([
        { mapId: GOMOKU, payload: { kind: 'start' } },
        { mapId: GOMOKU, payload: { kind: 'move' } },
      ])
      expect(await use('read_mailbox')).toEqual([])
      timeline.perceive(black, 'G-TEMP-SENSE')
      expect(await board('status')).toMatchObject({ _perception: ['G-TEMP-SENSE'] })
      expect(await board('status')).not.toHaveProperty('_perception')
      timeline.log('move', 'G-TEMP-BOOK')
      timeline.perceive(guest, 'G-TEMP-GUEST')
      await use('manage_notebook', { op: 'replace', content: '明天再来下棋' })
      await use('manage_diary', { op: 'add', title: '初学', content: '今天很开心' })
      await use('manage_encyclopedia', { op: 'create', title: '棋理', content: '活四两头通' })
      save.persist()
      const data = readFileSync(file)
      for (const token of ['G-TEMP-', GOMOKU, GOMOKU_BOARD]) expect(data.includes(token)).toBe(false)
      const db = new SQL.Database(data)
      try {
        expect(
          db.exec("SELECT map_id,x,y,facing FROM characters WHERE character_id='" + black + "'")[0].values,
        ).toEqual([['study_room', 7.125, 9.25, 'left']])
        for (const table of ['messages', 'conversations', 'minigame_records'])
          expect(db.exec('SELECT count(*) FROM ' + table)[0].values[0][0]).toBe(0)
      } finally {
        db.close()
      }
      expect(save.logs({ kind: 'book', filter: 'minigame' })).toHaveLength(1)
      save.close()
      active = undefined
      expect(timeline.tempBook).toHaveLength(0)
      expect(timeline.tempMessages).toHaveLength(0)
      expect(timeline.tempPerception.size).toBe(0)
      const next = (active = store.open({ id: save.id }))
      expect(next.world.gomoku).toBeUndefined()
      expect(next.world.actor(black)).toMatchObject(origin)
      expect(next.logs({ kind: 'book', filter: 'minigame' })).toHaveLength(2)
      expect(next.memory.notebook(black)).toBe('明天再来下棋')
      expect(next.memory.diary(black, { op: 'list' })).toMatchObject([
        { title: '初学', content: '今天很开心' },
      ])
      expect(next.memory.encyclopedia.manage(black, { op: 'list' })).toMatchObject({
        entries: [{ title: '棋理' }],
      })
      expect(next.memory.recall(black, { op: 'search', query: 'G-TEMP-' })).toEqual({ results: [] })
    } finally {
      active?.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('旧档补桌并避让占地两格；异常残留的棋手回书房且清理座位和跟随', async () => {
    const SQL = await initSQL()
    const root = mkdtempSync(join(tmpdir(), 'gomoku-legacy-'))
    try {
      const store = new Store(SQL, root, () => new Uint8Array())
      const save = store.open({ name: '旧档', members: [black, white] })
      const file = join(root, 'saves', save.id, 'world.sqlite')
      save.close()
      const db = new SQL.Database(readFileSync(file))
      try {
        db.run('DELETE FROM object_states WHERE object_id=?', [GOMOKU_TABLE])
        for (const [i, id] of [black, white].entries())
          db.run("UPDATE characters SET map_id='study_room',x=?,y=10 WHERE character_id=?", [7 + i, id])
        db.run(
          "UPDATE characters SET map_id=?,x=-1,y=88,object_id='obj_living_sofa',following_id=? WHERE character_id=?",
          [GOMOKU, black, HOST],
        )
        writeFileSync(file, db.export())
      } finally {
        db.close()
      }
      const next = store.open({ id: save.id })
      try {
        expect(next.world.gomoku).toBeUndefined()
        expect(next.world.state.objects[GOMOKU_TABLE]).toBeDefined()
        for (const id of [black, white, HOST]) {
          const a = next.world.actor(id)
          expect(a.mapId).toBe('study_room')
          expect(floor('study_room', a)).toBe(true)
          expect(a.seat || a.following || a.partner).toBeFalsy()
          expect(a.y === 10 && (a.x === 7 || a.x === 8)).toBe(false)
        }
      } finally {
        next.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('五子棋 · 专注、版本与自动等待', () => {
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  let directory: string, gameSave: Save, runtime: AgentRuntime, w: WorldCore, turn: Turn
  let complete: (result: { text: string }) => void, lease: number, runs: number
  const tool = (name: string, data: unknown = {}) => turn.invoke('world_' + name, data)
  const play = (text: string, after?: 'continue' | 'wait') =>
    tool('interact', { target_entity_id: GOMOKU_BOARD, action: 'minigame', text, after })
  const say = (content: string) => tool('send_message', { scope: 'area', content, after: 'wait' })
  const state = () => runtime.snapshot().agents.find((v) => v.id === black)!
  const entered = async (role: string) => {
    await runtime.control({ op: 'wake', id: black })
    return tool('interact', { target_entity_id: GOMOKU_TABLE, action: 'minigame', text: role, after: 'wait' })
  }
  const checkWaiting = async () => {
    await flush()
    expect(state()).toMatchObject({
      focus: { waiting: true, turn_driven: true },
      autoWait: { source: '等对手落子' },
    })
    expect(runs).toBe(1)
  }
  const opponent = (text: string) => {
    cmd(w, HOST, text)
    runtime.tick()
  }
  const board = () => ({
    providers_diff: [
      { id: 'gomoku', version: w.gomoku!.turnRevision, body: expect.stringContaining('"your_turn":true') },
    ],
  })
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'gomoku-focus-'))
    const store = new Store(await initSQL(), directory, () => new Uint8Array())
    gameSave = store.open({ name: '棋室专注', members: [black] })
    w = gameSave.world
    byTable(w)
    lease = 310000
    runs = 0
    runtime = new AgentRuntime(gameSave, store, directory, {
      bind: async () => {},
      autoWaitMs: () => lease,
      run: (t) =>
        new Promise((resolve, reject) => {
          turn = t
          complete = resolve
          runs++
          t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true })
        }),
    })
    await runtime.control({ op: 'online', id: black })
  })
  afterEach(() => {
    runtime.dispose()
    gameSave.close()
    rmSync(directory, { recursive: true, force: true })
  })
  it('首帧规则只注入一次；先手开局/当手发言立即返回，落子等对手，同轮处理桌边插话', async () => {
    const first = await entered('black')
    expect(first).not.toHaveProperty('_wait')
    expect(first).toMatchObject({
      baseline: { providers: [{ id: 'gomoku', skill: expect.stringContaining('place H8'), version: 0 }] },
    })
    joinAs(w, HOST, 'white')
    expect(await play('start', 'wait')).toMatchObject({
      gomoku: { your_turn: true, moves_count: 0, board: expect.stringContaining('ABCDEFGHIJKLMNO') },
    })
    expect(await say('请赐教')).not.toHaveProperty('_wait')
    const move = play('place H8')
    await checkWaiting()
    expect(w.gomoku!.status(black).last_move).toBe('H8')
    w.send(HOST, 'area', '等等我')
    runtime.tick()
    expect(await move).toMatchObject({
      command: 'place',
      _wait: { frame: { messages: [{ content: '等等我' }] } },
    })
    const chat = say('好')
    await checkWaiting()
    opponent('place h9')
    const answer = await chat
    expect(answer).toMatchObject({ _wait: { frame: board() } })
    expect(JSON.stringify(answer)).not.toMatch(/place H8|等等我/)
    expect(runtime.focus.boardVersion(black)).toBe(w.gomoku!.turnRevision)
    expect(await play('status', 'wait')).not.toHaveProperty('_wait')
    await expect(play('place H9', 'wait')).rejects.toThrow('已有棋子')
    const next = play('place I8')
    await checkWaiting()
    opponent('resign')
    expect(await next).toMatchObject({
      _wait: {
        frame: {
          events: [{ kind: 'resign' }],
          providers_diff: [{ body: expect.stringContaining('"winner":"black"') }],
        },
      },
    })
    expect(await play('exit')).not.toHaveProperty('_wait')
    expect(runtime.focus.has(black)).toBe(false)
    expect(w.actor(black).mapId).toBe('study_room')
  })
  it('后手开局自动等；认输后重开交换先手，旧命令不消耗新局，取消打断等待', async () => {
    await entered('white')
    joinAs(w, HOST, 'black')
    const start = play('start')
    await checkWaiting()
    opponent('place A1')
    expect(await start).toMatchObject({
      gomoku: { role: 'white', moves_count: 0 },
      _wait: { frame: board() },
    })
    expect(await play('resign', 'wait')).not.toHaveProperty('_wait')
    const rematch = await play('start', 'wait')
    expect(rematch).toMatchObject({ gomoku: { role: 'black', your_turn: true, moves_count: 0 } })
    expect(rematch).not.toHaveProperty('_wait')
    opponent('cancel')
    opponent('start')
    await tool('read_mailbox')
    await expect(play('place A1')).rejects.toThrow('status')
    expect(w.gomoku!.status(black).moves_count).toBe(0)
    expect(await play('status')).toMatchObject({ gomoku: { your_turn: true } })
    const move = play('place B2')
    await checkWaiting()
    opponent('cancel')
    expect(await move).toMatchObject({ _wait: { frame: { events: [{ kind: 'cancel' }] } } })
    expect(await play('status')).toMatchObject({ gomoku: { phase: 'ready' } })
  })
  it('continue 原样交棒，读过临时战报仍由版本推新棋盘，对方退场解除等待', async () => {
    await entered('black')
    joinAs(w, HOST, 'white')
    await play('start')
    expect(await play('place H8', 'continue')).not.toHaveProperty('_wait')
    opponent('place A1')
    await tool('read_mailbox')
    expect(await tool('focus_wait')).toMatchObject(board())
    const move = play('place I8')
    await checkWaiting()
    opponent('exit')
    expect(await move).toMatchObject({ _wait: { frame: { events: [{ kind: 'exit' }] } } })
    expect(w.gomoku!.phase).toBe('ready')
  })
  it('旧宿主显式等：开局版本检查、首帧兜底文案和对手落子增量都有效', async () => {
    lease = 0
    const baseline = await entered('black')
    expect(baseline).toMatchObject({
      baseline: { providers: [{ skill: expect.stringContaining('world_focus_wait') }] },
    })
    joinAs(w, HOST, 'white')
    opponent('start')
    await expect(play('place H8')).rejects.toThrow('status')
    await play('status')
    expect(await play('place H8', 'wait')).not.toHaveProperty('_wait')
    const waiting = tool('focus_wait')
    await flush()
    expect(state().focus?.waiting).toBe(true)
    expect(state().autoWait).toBeUndefined()
    opponent('place 4,4')
    expect(await waiting).toMatchObject(board())
    expect(runs).toBe(1)
  })
  it('观战可静默留场，不挂巡检、无家园回合摘要，下线销毁棋室', async () => {
    await entered('spectator')
    expect(state().focus).toBeUndefined()
    expect(await say('加油')).not.toHaveProperty('_wait')
    expect(
      await tool('enter_idle', { activity: 'stand', summary: '在看棋', wake_after_seconds: 30 }),
    ).toMatchObject({ watching: true })
    complete({ text: '' })
    await flush()
    expect(w.gomoku?.role(black)).toBe('spectator')
    expect(runtime.scheduler.slot(black).alarm).toBeUndefined()
    expect(gameSave.memory.inspect(black).logs).toHaveLength(0)
    await runtime.control({ op: 'offline', id: black })
    expect(w.gomoku).toBeUndefined()
    expect(w.actor(black).mapId).toBe('study_room')
  })
  it('离档打断挂起，三轨、等待和座位释放，不把落子写入日志', async () => {
    await entered('black')
    joinAs(w, HOST, 'white')
    await play('start')
    const move = play('place D4')
    await checkWaiting()
    const game = w.gomoku!
    const abort = expect(move).rejects.toThrow()
    runtime.dispose()
    await abort
    expect(runtime.focus.has(black)).toBe(false)
    expect(game.role(black)).toBeUndefined()
    expect(gameSave.memory.inspect(black).logs).toHaveLength(0)
    w.closeInstances()
    expect(game.timeline.tempBook).toHaveLength(0)
    expect(game.timeline.tempMessages).toHaveLength(0)
    expect(game.timeline.tempPerception.size).toBe(0)
  })
})
