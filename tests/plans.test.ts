import { beforeAll, beforeEach, afterEach, it, expect, vi } from 'vitest'
import initSQL, { type SqlJsStatic } from 'sql.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, type Save } from '../src/storage'
import { HOST } from '../src/shared/model'
import { defaults, presets } from '../src/assets/home'
import { GameToolExecutor } from '../src/core/tools'
import { AgentRuntime } from '../src/gateway/runtime'
import { WakeupScheduler } from '../src/gateway/wakeup'
import type { Turn } from '../src/gateway'
import type { PlanReceipt } from '../src/core/planner'
import { tools, type Plan } from '../src/core/tools/schema'
const id = presets[0].id
let SQL: SqlJsStatic, root: string, store: Store, save: Save, rt: AgentRuntime
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'home-plan-'))
  store = new Store(SQL, root, () => new Uint8Array())
  save = store.open({ name: '散步', members: [id] })
})
afterEach(() => {
  rt?.dispose()
  save.close()
  rmSync(root, { recursive: true, force: true })
})
const jump = { tool: 'world_perform_action', args: { action: 'jump' } } as const
const move = { tool: 'world_move_to', args: { target_entity_id: 'obj_yard_bench' } } as const
const sit = { tool: 'world_interact', args: { target_entity_id: 'obj_yard_bench', action: 'sit' } } as const
const idle = { activity: 'stand', summary: '完成', wake_after_seconds: 30, next_intent: '散步' } as const
let last: PlanReceipt
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
async function begin(plan: Plan, activity = 'stand') {
  const run = vi.fn(async (t: Turn) => {
    await t.invoke('world_read_messages', {})
    last = (await t.invoke('world_submit_plan', plan)) as PlanReceipt
    await t.invoke('world_enter_idle', { activity, summary: '本轮已整理' })
    return { text: '' }
  })
  rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
  await rt.control({ op: 'online', id })
  save.world.send(HOST, 'private', '出发', id)
  save.persist()
  rt.tick()
  await vi.waitFor(() => expect(rt.snapshot().agents[0].state).toBe('executing_plan'))
  expect(save.memory.inspect(id).counts.messages).toBeGreaterThan(0) // 临时游标尚未提交
  expect(rt.scheduler.slot(id).busy).toBe(true)
  return run
}
function advance(n = 1) {
  for (let i = 0; i < n; i++) {
    save.world.tick()
    rt.tick()
    if (save.world.log.entries.length) save.persist()
  }
}
it('用户加速只推进移动子步；基础动作无事件，无投信', () => {
  const w = save.world
  w.execute(HOST, { type: 'speed', multiplier: 3 })
  w.execute(HOST, { type: 'walk', x: 1, y: 0 })
  w.execute(HOST, { type: 'jump' })
  w.tick()
  expect(w.actor(HOST).x).toBeCloseTo(11 + 0.225 * 3)
  expect(w.motion.of(w.actor(HOST)).jump).toBe(9)
  w.execute(HOST, { type: 'goto', mapId: 'living_room', x: 14, y: 10 })
  for (let i = 0; i < 6; i++) w.tick()
  expect(w.actor(HOST).x).toBeCloseTo(14)
  expect(w.log.entries).toHaveLength(0)
  expect(w.log.mailbox.pending).toHaveLength(0)
})
it('预算耗尽只多放行一次挂机；计划白名单、严格参数和非封口', async () => {
  const x = new GameToolExecutor(save, id, new AbortController().signal, 1)
  await x.execute('world_read_mailbox', {})
  await expect(x.execute('world_submit_plan', { goal: '跳', steps: [jump] })).rejects.toThrow()
  await x.execute('world_enter_idle', idle)
  expect(x.calls).toBe(2)
  await expect(x.execute('world_enter_idle', idle)).rejects.toThrow()
  for (const steps of [
    [],
    Array(11).fill(jump),
    [{ tool: 'world_submit_plan', args: {} }],
    [{ tool: 'world_move_to', args: { x: 1 } }],
    [{ tool: 'world_send_message', args: { scope: 'broadcast', content: '!' } }],
    [{ ...jump, args: { action: 'jump', actor: HOST } }],
  ]) {
    expect(tools.world_submit_plan.safeParse({ goal: '跳', steps }).success).toBe(false)
  }
  const y = new GameToolExecutor(save, id, new AbortController().signal, 2)
  for (const extra of [
    { idle_after: 'stand' },
    { mode: 'background' },
    { mode: 'wait' },
    { timeout_seconds: 4 },
    { timeout_seconds: 181 },
    { timeout_seconds: 6.1 },
  ])
    expect(tools.world_submit_plan.safeParse({ goal: '跳', steps: [jump], ...extra }).success).toBe(false)
  const pending = y.execute('world_submit_plan', { goal: '跳', steps: [jump] })
  await expect(y.execute('world_enter_idle', idle)).rejects.toThrow('串行')
  y.tickPlan()
  expect(await pending).toMatchObject({ status: 'completed', remaining_steps: 0 })
  expect(y.sealed).toBe(false)
  await y.execute('world_get_status', {})
  await y.execute('world_enter_idle', idle)
  expect(y.calls).toBe(3)
  expect(y.sealed).toBe(true)
})
it('world_submit_plan 跨区移动后在池边执行 fish，收获写入图鉴和世界书', async () => {
  const target_entity_id = 'obj_yard_pond'
  const rng = vi.spyOn(Math, 'random').mockReturnValue(0.2)
  try {
    await begin({
      goal: '钓鱼',
      steps: [
        { tool: 'world_move_to', args: { target_entity_id } },
        { tool: 'world_interact', args: { target_entity_id, action: 'fish' } },
      ],
    })
    advance(400)
    await settle()
    expect(last).toMatchObject({
      status: 'completed',
      completed_steps: 2,
      results: [
        { arrived: true, map_id: 'courtyard' },
        { caught: true, stored: true, item_id: expect.any(String) },
      ],
    })
    expect(save.world.snapshot(HOST).pond.scores[id].caught).toBe(1)
    expect(save.logs({ kind: 'book', filter: 'fish' })).toHaveLength(1)
  } finally {
    rng.mockRestore()
  }
})
it('监听应用默认时长、单次上限和每轮次数', async () => {
  vi.useFakeTimers()
  try {
    const exec = new GameToolExecutor(save, id, new AbortController().signal, 10, undefined, {
      ...defaults,
      listenDefault: 60,
      listenMax: 90,
      listenLimit: 2,
    })
    for (const [args, wait] of [
      [{}, 60000],
      [{ timeout_seconds: 200 }, 90000],
    ] as const) {
      const pending = exec.execute('world_listen_messages', args)
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(exec.listening).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(exec.listening).toBe(false)
      expect(await pending).toMatchObject({ status: 'timeout' })
    }
    await expect(exec.execute('world_listen_messages', {})).rejects.toThrow('上限')
  } finally {
    vi.useRealTimers()
  }
})
it('跨两扇门、落座、说话，静默挂机，纯工具计划提交游标', async () => {
  const run = await begin(
    {
      goal: '去院子',
      steps: [move, sit, { tool: 'world_send_message', args: { content: '真舒服' } }],
    },
    'sit_rest',
  )
  advance(400)
  await settle()
  expect(save.world.actor(id)).toMatchObject({ seat: 'obj_yard_bench', mapId: 'courtyard' })
  expect(rt.snapshot().agents[0]).toMatchObject({ state: 'idle', idle: 'sit_rest' })
  expect(last.results[2]).toMatchObject({
    tool: 'world_send_message',
    msg_seq: expect.any(Number),
    executed: true,
  })
  expect(save.memory.inspect(id).counts.messages).toBe(0)
  expect(run).toHaveBeenCalledOnce()
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
})
it('用户同区未点名公聊穿透熔断；计划中断随原调用返回，不另排唤醒', async () => {
  await begin({ goal: '去院子', steps: [move, sit] })
  advance(2)
  const w = save.world
  w.execute(HOST, { type: 'travel', mapId: 'study_room' })
  const slot = rt.scheduler.slot(id)
  slot.fused = true
  slot.streak = 100
  w.send(HOST, 'area', '等一下')
  save.persist()
  expect(w.motion.of(w.actor(id)).path).toHaveLength(0)
  await settle()
  expect(slot.pending).toBeUndefined()
  expect(last).toMatchObject({
    status: 'interrupted',
    completed_steps: 0,
    remaining_steps: 1,
    interrupt_messages: [{ content: '等一下' }],
  })
  expect(save.memory.inspect(id).counts.messages).toBe(0)
  expect(slot.fused).toBe(false)
  expect(slot.streak).toBe(0)
  expect(save.memory.inspect(id, false).mailbox[0].priority).toBe(1)
})
it('计划失败与正常完成不额外唤醒；手动停止不会重启', async () => {
  await begin({
    goal: '坐下',
    steps: [jump, { tool: 'world_interact', args: { action: 'sit', target_entity_id: 'obj_study_lamp' } }],
  })
  advance(16)
  await settle()
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
  expect(last).toMatchObject({
    status: 'interrupted',
    completed_steps: 1,
    remaining_steps: 0,
    results: [
      { status: 'success' },
      {
        step: 2,
        executed: false,
        error_code: 'ACTION_UNAVAILABLE',
        error: expect.stringContaining('不支持'),
      },
    ],
  })
  rt.dispose()
  await begin({ goal: '跳', steps: [jump] })
  advance()
  await settle()
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
  expect(last.status).toBe('completed')
  rt.dispose()
  await begin({ goal: '出发', steps: [move] })
  advance()
  await rt.control({ op: 'stop', id })
  advance(200)
  expect(save.world.actor(id).mapId).toBe('study_room')
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
})
it('定时闹钟、巡检、手动覆盖、暂停、禁互聊和自动连击上限', () => {
  const w = new WakeupScheduler(),
    t = { ...presets[0], patrolMinutes: 2, limit: 1 }
  for (const seconds of [29, 3601, 30.1])
    expect(tools.world_enter_idle.safeParse({ ...idle, wake_after_seconds: seconds }).success).toBe(false)
  w.idle(id, t, idle, 0)
  expect(w.slot(id).alarm?.due).toBe(30000)
  expect(w.take(id, t, 29999)).toBeUndefined()
  w.paused = true
  expect(w.take(id, t, 30000)).toBeUndefined()
  w.paused = false
  w.playerOnly = true
  expect(w.take(id, t, 30000)).toBeUndefined()
  w.playerOnly = false
  expect(w.take(id, t, 30000)).toMatchObject({ priority: 3, reason: expect.stringContaining('散步') })
  expect(w.slot(id).streak).toBe(1)
  w.finish(id, 30000)
  w.idle(id, t, undefined, 30000)
  expect(w.slot(id).alarm?.due).toBe(150000)
  expect(w.take(id, t, 150000)).toBeUndefined()
  expect(w.slot(id).fused).toBe(true)
  w.reset(id)
  w.idle(id, t, idle, 151000)
  w.manual(id, t, 152000)
  expect(w.slot(id).alarm).toBeUndefined()
  expect(w.take(id, t, 152000)?.priority).toBe(0)
})
it('纯工具挂机预约 P3；用户公聊取消预约，暂停清空待处理', async () => {
  rt = new AgentRuntime(save, store, root, {
    bind: async () => {},
    run: async (t) => {
      await t.invoke('world_enter_idle', idle)
      return { text: '' }
    },
  })
  await rt.control({ op: 'online', id })
  await rt.control({ op: 'wake', id })
  await vi.waitFor(() => expect(rt.snapshot().agents[0].dueAt).toBeTruthy())
  save.world.execute(HOST, { type: 'travel', mapId: 'study_room' })
  save.world.send(HOST, 'area', '你好')
  save.persist()
  expect(rt.scheduler.slot(id).pending?.priority).toBe(1)
  expect(rt.scheduler.slot(id).alarm).toBeUndefined()
  await rt.control({ op: 'pause', value: true })
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
})
it('空文本且未收尾的回合保留未读', async () => {
  rt = new AgentRuntime(save, store, root, {
    bind: async () => {},
    run: async (t) => {
      await t.invoke('world_read_messages', {})
      return { text: '' }
    },
  })
  await rt.control({ op: 'online', id })
  save.world.send(HOST, 'private', '你好', id)
  save.persist()
  rt.tick()
  await vi.waitFor(() => expect(rt.snapshot().agents[0].state).toBe('error'))
  expect(save.memory.inspect(id).counts.messages).toBe(1)
})

it('远距离互动在计划中占一步，跨区走近落座；停止后不会延迟执行', async () => {
  await begin({ goal: '坐下', steps: [sit] }, 'sit_rest')
  advance(5)
  expect(save.world.motion.of(save.world.actor(id)).path.length).toBeGreaterThan(0)
  await rt.control({ op: 'stop', id })
  advance(400)
  expect(save.world.actor(id).seat).toBeUndefined()
  expect(save.logs({ kind: 'book', filter: 'sit' })).toHaveLength(0)
  rt.dispose()
  const run = await begin({ goal: '坐下', steps: [sit] }, 'sit_rest')
  advance(400)
  await settle()
  expect(save.world.actor(id)).toMatchObject({ mapId: 'courtyard', seat: 'obj_yard_bench' })
  expect(save.logs({ kind: 'book', filter: 'sit' })).toHaveLength(1)
  expect(save.memory.inspect(id).logs.find((l) => l.state === 'plan_completed')).toMatchObject({
    state: 'plan_completed',
    summary: expect.stringContaining('1/1'),
  })
  expect(run).toHaveBeenCalledOnce()
})

it('计划自动走近时用户在同房移开，修正一次目的地，仍只互动一次', async () => {
  const w = save.world
  Object.assign(w.actor(id), { mapId: 'living_room', x: 7, y: 10 })
  await begin({
    goal: '拍拍用户',
    steps: [{ tool: 'world_interact', args: { action: 'poke', target_entity_id: HOST } }],
  })
  advance()
  const first = w.motion.of(w.actor(id)).path
  expect(first.length).toBeGreaterThan(0)
  w.execute(HOST, { type: 'goto', mapId: 'living_room', x: 14, y: 10 })
  advance(100)
  expect(w.actor(HOST).x).toBeCloseTo(14)
  expect(w.nearby(w.actor(id)).some((t) => t.id === HOST)).toBe(true)
  expect(save.logs({ kind: 'book', filter: 'poke' })).toHaveLength(1)
  await settle()
  expect(last.status).toBe('completed')
})

it('同回合 20Hz 计划不阻塞同伴；已取一次的拿铁在赠礼失败后保留，剩余只数未尝试步骤', async () => {
  const w = save.world
  const plan: Plan = {
    goal: '拿一杯拿铁送给用户',
    steps: [
      {
        tool: 'world_interact',
        args: { action: 'take_item', target_entity_id: 'obj_kitchen_coffee', item_id: 'item_latte' },
      },
      {
        tool: 'world_interact',
        args: { action: 'give_item', target_entity_id: HOST, item_id: 'item_latte' },
      },
      { tool: 'world_send_message', args: { content: '送到了' } },
    ],
  }
  const run = await begin(plan)
  w.execute(HOST, { type: 'goto', mapId: 'living_room', x: 14, y: 10 })
  advance(16)
  expect(w.actor(HOST).x).toBeCloseTo(14)
  expect(rt.snapshot().agents[0].state).toBe('executing_plan')
  advance(450)
  await settle()
  expect(run).toHaveBeenCalledOnce()
  expect(last).toMatchObject({
    plan_id: expect.any(String),
    status: 'interrupted',
    completed_steps: 1,
    total_steps: 3,
    remaining_steps: 1,
    results: [
      {
        step: 1,
        status: 'success',
        item_id: 'item_latte',
        count: 1,
        executed: true,
        event_seq: expect.any(Number),
      },
      { step: 2, status: 'failed', error_code: 'TARGET_NOT_VISIBLE', executed: false, retryable: false },
    ],
  })
  expect(w.inventory.count(id, 'item_latte')).toBe(1)
  expect(save.logs({ kind: 'book', filter: 'take_item' })).toHaveLength(1)
  expect(w.state.msgSeq).toBe(1)
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
})
it('空竿也消耗机会，下一步返回真实冷却秒数', async () => {
  const fish = {
    tool: 'world_interact',
    args: { action: 'fish', target_entity_id: 'obj_yard_pond' },
  } as const
  const rng = vi.spyOn(Math, 'random').mockReturnValue(0.99)
  try {
    await begin({ goal: '两竿', steps: [fish, fish] })
    advance(500)
    await settle()
    expect(last).toMatchObject({
      status: 'interrupted',
      remaining_steps: 0,
      results: [
        { status: 'success', executed: true, caught: false, stored: false, item: null },
        { status: 'failed', executed: false, retryable: true, error_code: 'COOLDOWN', cooldown_left: 15 },
      ],
    })
    expect(save.world.snapshot(HOST).pond.scores[id].attempts).toBe(1)
  } finally {
    rng.mockRestore()
  }
})
it('超时只结算一次，先前发言保留，余下路线与发言不执行', async () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    const say = { tool: 'world_send_message', args: { content: '在路上' } } as const
    await begin({ goal: '走路', steps: [say, move, say], timeout_seconds: 5 })
    advance(15)
    expect(save.world.motion.of(save.world.actor(id)).path.length).toBeGreaterThan(0)
    clock.mockReturnValue(now + 5001)
    advance(500)
    await settle()
    expect(last).toMatchObject({
      status: 'timeout',
      error_code: 'TIMEOUT',
      completed_steps: 1,
      remaining_steps: 1,
    })
    expect(save.world.motion.of(save.world.actor(id)).path).toHaveLength(0)
    expect(save.world.state.msgSeq).toBe(2)
    expect(save.memory.inspect(id).logs.filter((l) => l.state === 'plan_timeout')).toHaveLength(1)
  } finally {
    clock.mockRestore()
  }
})
it.each(['stop', 'offline', 'pause', 'dispose'])(
  '等待中 %s：立即中止，已发生的发言和回执可查，不提交临时已读或重放',
  async (op) => {
    const say = { tool: 'world_send_message', args: { content: '收到' } } as const
    await begin({ goal: '出发', steps: [say, move, say] })
    advance(16)
    if (op === 'dispose') rt.dispose()
    else if (op === 'pause') await rt.control({ op: 'pause', value: true })
    else await rt.control({ op: op === 'stop' ? 'stop' : 'offline', id })
    await settle()
    advance(400)
    expect(save.world.motion.of(save.world.actor(id)).path).toHaveLength(0)
    expect(save.world.state.msgSeq).toBe(2)
    expect(save.memory.inspect(id).counts.messages).toBe(1)
    expect(save.memory.inspect(id).logs.filter((l) => l.state === 'plan_interrupted')).toHaveLength(1)
  },
)
it('投画、游戏机与专注收尾时限：整批拒绝后不执行前置步骤', async () => {
  const exec = new GameToolExecutor(save, id, new AbortController().signal, 8)
  for (const [target_entity_id, action] of [
    ['obj_study_easel', 'write_note'],
    ['obj_bed_console', 'minigame'],
    ['obj_game_console', 'minigame'],
  ]) {
    await expect(
      exec.execute('world_submit_plan', {
        goal: '复合',
        steps: [jump, { tool: 'world_interact', args: { target_entity_id, action, text: 'test' } }],
      }),
    ).rejects.toThrow('直接调用')
  }
  exec.grace()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 80000)
  try {
    await expect(exec.execute('world_submit_plan', { goal: '跳', steps: [jump] })).rejects.toThrow('剩余时间')
  } finally {
    clock.mockRestore()
  }
  expect(save.world.motion.of(save.world.actor(id)).jump).toBe(0)
})

it('来信前有未读空档只交引用，计划回执不复制正文；两条仍可按原顺序收取', async () => {
  const run = await begin({ goal: '去院子', steps: [move, sit] })
  advance(2)
  const w = save.world
  w.send(HOST, 'broadcast', '一条静默广播')
  const seq = w.send(HOST, 'private', '来信完整正文', id)
  save.persist()
  await settle()
  const refs = [{ msg_seq: seq, record_id: 'msg:' + seq }]
  expect(last.interrupt_messages).toEqual(refs)
  expect(run).toHaveBeenCalledOnce()
  expect(rt.scheduler.slot(id).pending).toBeUndefined()
  const x = new GameToolExecutor(save, id, new AbortController().signal, 4)
  const receipt = (await x.execute('world_recall', { op: 'read', record_id: 'plan:' + last.plan_id })) as {
    content: string
  }
  expect(JSON.parse(receipt.content)).toMatchObject({
    interrupt_event: { type: 'message', actor: HOST },
    interrupt_messages: refs,
  })
  expect(receipt.content).not.toContain('来信完整正文')
  expect(await x.execute('world_recall', { op: 'read', record_id: 'msg:' + seq })).toMatchObject({
    content: '来信完整正文',
  })
  expect(save.memory.inspect(id).counts.messages).toBe(2)
  expect(await x.execute('world_read_messages', {})).toMatchObject([
    { content: '一条静默广播' },
    { content: '来信完整正文' },
  ])
})
