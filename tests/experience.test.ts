import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL, { type SqlJsStatic } from 'sql.js'
import { defaults, presets } from '../src/assets/home'
import { HOST } from '../src/shared/model'
import { change } from '../src/shared/commands'
import { Store, type Save } from '../src/storage'
import { globalSchema } from '../src/storage/schema'
import { GameToolExecutor } from '../src/core/tools'
import { AgentRuntime } from '../src/gateway/runtime'
import { PerceptionBuffer } from '../src/gateway/perception'
import { WakeupScheduler } from '../src/gateway/wakeup'
import { bubbleLimits, placeBubble, measureBubble } from '../src/renderer/game/bubbles'

const [speaker, first, second, other] = presets.map((t) => t.id)
const adapter = { bind: async () => {}, run: async () => ({ text: '收到' }) }
let root: string, SQL: SqlJsStatic, store: Store, save: Save
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'experience-'))
  store = new Store(SQL, root, () => new Uint8Array())
  save = store.open({ name: '测试', members: [speaker, first, second, other] })
})
afterEach(() => {
  save.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})
const tools = (id = speaker) => new GameToolExecutor(save, id, new AbortController().signal, 60)
function locate(id: string, x: number, y = 6, mapId = 'living_room') {
  Object.assign(save.world.actor(id), { x, y, mapId })
}
function layout() {
  locate(speaker, 6)
  locate(first, 7.5)
  locate(second, 6, 8)
  locate(other, 9.5, 9.5)
  locate(HOST, 6, 6, 'study_room')
}

it('自动发言采用同房欧氏距离：1.5 格最近单人、4.5 格全组、空邻域转同区；area 不走私聊', async () => {
  layout()
  const t = tools()
  const say = (scope?: string) => t.execute('world_send_message', { scope, content: '问好' })
  expect(await say()).toMatchObject({ resolved_scope: 'private', recipients: [first], msg_seq: 1 })
  locate(first, 10.5)
  expect(await say('auto')).toMatchObject({ resolved_scope: 'private', recipients: [second, first] })
  expect(save.logs({ kind: 'messages', viewer: other })).toHaveLength(0)
  locate(first, 10.51)
  locate(second, 12)
  expect(await say()).toMatchObject({ resolved_scope: 'area', recipients: [first, second, other] })
  locate(second, 6.5)
  expect(await say('area')).toMatchObject({ resolved_scope: 'area', recipients: [first, second, other] })
  expect(save.logs({ kind: 'messages', viewer: HOST })).toHaveLength(0)
  expect(save.logs({ kind: 'messages', viewer: first })).toHaveLength(4)
  expect(save.logs({ kind: 'messages', viewer: second })).toHaveLength(3)
  expect(save.logs({ kind: 'messages', viewer: other })).toHaveLength(2)
})
it('明确私聊原子校验，单人兼容、数组去重，错误输入不降级到公聊、不留下部分投递', async () => {
  layout()
  const x = tools(),
    say = (opts: unknown) => x.execute('world_send_message', { ...(opts as object), content: '别发错' })
  for (const input of [
    { target_id: first },
    { scope: 'area', target_ids: [first] },
    { scope: 'auto', target_id: first },
    { scope: 'private' },
    { scope: 'private', target_ids: [] },
    { scope: 'private', target_ids: [first, speaker] },
    { scope: 'private', target_ids: [first, 'missing'] },
    { scope: 'private', target_id: first, target_ids: [first] },
  ]) {
    await expect(say(input)).rejects.toThrow()
  }
  expect(save.world.state.msgSeq).toBe(0)
  expect(save.world.log.mailbox.pending).toEqual([])
  expect(await say({ scope: 'private', target_id: HOST })).toMatchObject({
    resolved_scope: 'private',
    recipients: [HOST],
  })
  expect(await say({ scope: 'private', target_ids: [HOST, first, HOST] })).toMatchObject({
    recipients: [HOST, first],
  })
  expect(save.world.snapshot(HOST).banner).toContain('私聊')
  expect(save.world.snapshot(other).actors.find((a) => a.id === speaker)?.bubble).toBeUndefined()
  expect(save.world.snapshot(first).actors.find((a) => a.id === speaker)?.bubble).toBe('别发错')
  expect(save.logs({ kind: 'messages', viewer: HOST })).toHaveLength(2)
})
it('多人私聊：跨房后仍按发送时名单，原三人的上下文、消息和回忆可见，局外人猜序号无效', async () => {
  layout()
  const send = (from: string, target_ids: string[], content: string) =>
    tools(from).execute('world_send_message', { scope: 'private', target_ids, content })
  await send(speaker, [first, second], '三人星图·起')
  await send(second, [first], '两人秘密')
  await send(first, [speaker, second], '三人星图·承')
  await send(first, [other], '另一个话题')
  await send(speaker, [second, first], '三人星图·合')
  locate(other, 6.2)
  locate(second, 1, 1, 'courtyard')
  save.close()
  save = store.open({ id: save.id })
  const member = tools(second),
    outsider = tools(other)
  const quest = { op: 'search', query: '三人星图', sources: ['message'], actor_id: second }
  const before = { ...member.cursor }
  expect(await member.execute('world_recall', quest)).toMatchObject({
    results: Array(3).fill({ scope: 'private' }),
  })
  expect(await outsider.execute('world_recall', quest)).toEqual({ results: [] })
  const read = { op: 'read', record_id: 'msg:3', before: 4, after: 4 }
  const doc = await member.execute('world_recall', read)
  expect(doc).toMatchObject({
    content: '三人星图·承',
    recipients: expect.arrayContaining([speaker, second]),
    before: [{ content: '三人星图·起' }],
    after: [{ content: '三人星图·合' }],
  })
  expect(JSON.stringify(doc)).not.toMatch(/秘密|另一个话题|visible_to|conversation_id|map_id/)
  await expect(outsider.execute('world_recall', read)).rejects.toThrow('未找到可见记录')
  expect(member.cursor).toEqual(before)
  const messages = (await member.execute('world_read_messages', {})) as { conversation_id: string }[]
  expect(messages).toHaveLength(3)
  expect(new Set(messages.map((m) => m.conversation_id)).size).toBe(1)
  expect(messages[1]).toMatchObject({
    sender_id: first,
    recipients: expect.arrayContaining([speaker, second]),
  })
  expect(
    await outsider.execute('world_read_messages', { conversation_id: messages[0].conversation_id }),
  ).toEqual([])
  expect(await outsider.execute('world_read_messages', {})).toMatchObject([{ content: '另一个话题' }])
  expect(JSON.stringify(await member.execute('world_read_mailbox', {}))).not.toMatch(/三人星图|两人秘密/)
})
it('计划与单步同一路由：行动时按最新距离判断，回执带真实收件人', async () => {
  layout()
  const executor = tools()
  const pending = executor.execute('world_submit_plan', {
    goal: '叫伙伴',
    steps: [
      { tool: 'world_send_message', args: { content: '来玩' } },
      {
        tool: 'world_send_message',
        args: { content: '就我们', scope: 'private', target_ids: [first, other] },
      },
    ],
  })
  locate(first, 13)
  // The same 20 Hz world clock as the live runner, including the 12-tick inter-step gap.
  for (let i = 0; i < 20 && executor.planning; i++) {
    save.world.tick()
    executor.tickPlan()
  }
  expect(executor.planning).toBe(false)
  expect(await pending).toMatchObject({
    status: 'completed',
    results: [
      { resolved_scope: 'private', recipients: [second], msg_seq: 1 },
      { resolved_scope: 'private', recipients: [first, other], msg_seq: 2 },
    ],
  })
})
it('感知短窗只存按身份去重的序号，已读部分扣除、同名不合并、已消费后新消息可立即出现', () => {
  const p = new PerceptionBuffer()
  p.message('a', '星辉', 2, 100)
  p.message('b', '星辉', 3, 200)
  p.message('a', '星辉', 4, 300)
  p.message('a', '星辉', 4, 400)
  expect(p.consume(undefined, 500)).toEqual(['新增 星辉 的 1 条对话', '新增 星辉 的 2 条对话'])
  p.message('a', '星辉', 5, 600)
  p.message('a', '星辉', 8, 700)
  p.acknowledge(5)
  expect(p.consume(undefined, 800)).toEqual(['新增 星辉 的 1 条对话'])
  p.message('a', '星辉', 9, 1000)
  p.message('a', '星辉', 10, 11001)
  expect(p.consume(undefined, 11002)).toHaveLength(2)
  p.message('a', '星辉', 11, 12000)
  expect(p.consume(undefined, 57000)).toEqual([])
})
it('兼容老配置：混合巡检不擅自开启，统一后所有人使用全局分钟，0 可全关；熔断默认为 5 分钟', async () => {
  const path = mkdtempSync(join(root, 'legacy-'))
  const legacy = new SQL.Database()
  legacy.run(globalSchema)
  legacy.run("INSERT INTO app_settings VALUES (1,'{}')")
  for (const [i, t] of presets.slice(0, 2).entries()) {
    const data = { ...t, adapter: 'dsh', patrolMinutes: i ? 0 : 7 }
    legacy.run('INSERT INTO character_templates VALUES(?,?)', [data.id, JSON.stringify(data)])
  }
  writeFileSync(join(path, 'global.sqlite'), legacy.export())
  legacy.close()
  const old = new Store(SQL, path, () => new Uint8Array())
  expect(old.settings().fuseMinutes).toBe(5)
  expect(old.settings().patrolMinutes).toBeUndefined()
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const home = old.open({ name: '旧小屋', members: [speaker, first] })
  try {
    for (const minutes of [undefined, 12, 0]) {
      if (minutes !== undefined)
        old.change({ type: 'settings', data: { ...old.settings(), patrolMinutes: minutes } })
      const rt = new AgentRuntime(home, old, path, adapter)
      try {
        for (const [id, expected] of [
          [speaker, minutes ?? 7],
          [first, minutes ?? 0],
        ] as const) {
          await rt.control({ op: 'online', id })
          expect(rt.scheduler.slot(id).alarm?.due).toBe(expected ? now + expected * 60000 : undefined)
        }
      } finally {
        rt.dispose()
      }
    }
  } finally {
    home.close()
  }
  for (const values of [
    { patrolMinutes: 1 },
    { patrolMinutes: 121 },
    { fuseMinutes: 0 },
    { fuseMinutes: 121 },
  ])
    expect(change.safeParse({ type: 'settings', data: { ...defaults, ...values } }).success).toBe(false)
})
it('熔断拒绝刷新冷却时钟；无事件 tick 后按配置自动恢复，不重放旧来信，用户与手动操作可提前解除', async () => {
  const now = Date.now()
  const time = vi.spyOn(Date, 'now').mockReturnValue(now)
  store.change({ type: 'settings', data: { ...store.settings(), fuseMinutes: 2, limit: 1, cooldown: 1 } })
  const rt = new AgentRuntime(save, store, root, adapter)
  try {
    await rt.control({ op: 'online', id: speaker })
    const slot = rt.scheduler.slot(speaker)
    const peerMessage = () => {
      save.world.send(first, 'private', '想聊天', speaker)
      save.persist()
    }
    slot.streak = 1
    peerMessage()
    const until = now + 120000
    expect(rt.snapshot().agents.find((a) => a.id === speaker)).toMatchObject({
      fused: true,
      fusedUntil: until,
    })
    time.mockReturnValue(until - 1)
    peerMessage()
    rt.tick(false)
    expect(slot.fusedUntil).toBe(until)
    expect(slot.pending).toBeUndefined()
    time.mockReturnValue(until)
    rt.tick(false)
    expect(slot).toMatchObject({ streak: 0, fused: false })
    expect(slot.fusedUntil).toBeUndefined()
    expect(save.memory.inspect(speaker).logs).toHaveLength(0)
    peerMessage()
    expect(slot.pending?.reason).toBe('收到私聊')
    rt.scheduler.clear(speaker)
    slot.streak = 1
    peerMessage()
    await rt.control({ op: 'reset', id: speaker })
    expect(slot.fused).toBe(false)
    slot.streak = 1
    peerMessage()
    save.world.send(HOST, 'private', '来一下', speaker)
    save.persist()
    expect(slot).toMatchObject({ fused: false, streak: 0, pending: { player: true } })
  } finally {
    rt.dispose()
  }
})
it('冷却后巡检恢复，禁互聊、暂停时既不补发旧请求也不越过开关', () => {
  const t = { ...presets[0], limit: 1, patrolMinutes: 3 }
  const scheduler = new WakeupScheduler()
  const slot = scheduler.slot(speaker)
  const now = Date.now()
  slot.streak = 1
  scheduler.perceive(speaker, t, first, 'S0', now)
  expect(slot.fusedUntil).toBe(now + 300000)
  scheduler.paused = true
  expect(scheduler.take(speaker, t, now + 300000)).toBeUndefined()
  scheduler.paused = false
  expect(scheduler.take(speaker, t, now + 300000)).toBeUndefined()
  expect(slot.alarm?.due).toBe(now + 480000)
  scheduler.playerOnly = true
  expect(scheduler.take(speaker, t, now + 480000)).toBeUndefined()
  scheduler.playerOnly = false
  expect(scheduler.take(speaker, t, now + 480000)?.priority).toBe(3)
})
it('气泡视口限宽和行数随尺寸变化；实际测量按文本和视口缓存，边缘避让有界', () => {
  const view = { width: 720, height: 442 }
  expect(bubbleLimits(view)).toMatchObject({ width: 372, lines: 14 })
  expect(bubbleLimits({ width: 180, height: 140 })).toMatchObject({ width: 164, lines: 5 })
  let reads = 0
  const node = {
    textContent: '',
    style: {},
    get offsetWidth() {
      reads++
      return 210
    },
    get offsetHeight() {
      return 120
    },
  } as HTMLElement
  const size = measureBubble(node, '长对话'.repeat(40), view)
  expect(measureBubble(node, '长对话'.repeat(40), view)).toBe(size)
  expect(reads).toBe(1)
  measureBubble(node, '短句', view)
  measureBubble(node, '短句', { ...view, height: 300 })
  expect(reads).toBe(3)
  const one = placeBubble(view, size, 3, 1, 52, [])
  const two = placeBubble(view, size, 3, 1, 52, [one])
  expect(one.top).toBeGreaterThan(52)
  expect(two.left >= one.left + one.width || two.top >= one.top + one.height).toBe(true)
  const corner = placeBubble(view, { width: 372, height: 300 }, 900, 448, 499, [one, two])
  expect(corner.top).toBeGreaterThanOrEqual(8)
  expect(corner.left + corner.width).toBeLessThanOrEqual(view.width - 8)
  expect(corner.top + corner.height).toBeLessThanOrEqual(view.height - 8)
})
