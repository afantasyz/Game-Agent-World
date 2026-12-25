import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import initSQL, { type SqlJsStatic } from 'sql.js'
import { readFileSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { globalSchema } from '../src/storage/schema'
import { workspace, writeShot } from '../src/gateway/workspace'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, type Save } from '../src/storage'
import { HOST, worldToolsVersion } from '../src/shared/model'
import { presets, previousKeeper } from '../src/assets/home'
import { guideTopics } from '../src/assets/guide'
import { beforeNotebookPrompt, currentPrompt } from '../src/assets/text'
import { GameToolExecutor } from '../src/core/tools'
import { toolSpecs } from '../src/core/tools/schema'
import { WakeupScheduler } from '../src/gateway/wakeup'
import { AgentRuntime } from '../src/gateway/runtime'
import { buildPrompt } from '../src/gateway/prompts'
import type { Delivery } from '../src/core/mailbox'
import { openToolBridge } from '../src/gateway/adapters/bridge'
const [whale, star, ink] = presets.map((t) => t.id)
let SQL: SqlJsStatic, root: string, store: Store, save: Save
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'home-unit-'))
  store = new Store(SQL, root, () => new Uint8Array())
  save = store.open({ name: '星屿', members: [whale, star, ink] })
})
afterEach(() => {
  save.close()
  rmSync(root, { recursive: true, force: true })
})
const exec = (id = whale) => new GameToolExecutor(save, id, new AbortController().signal, 60)
it('旧全局库补齐缺失 Skill，不覆盖同名内容或复活手动删除的条目', () => {
  const dir = mkdtempSync(join(root, 'legacy-')),
    old = new SQL.Database()
  old.run(globalSchema)
  old.run("INSERT INTO app_settings VALUES (1,'{}')")
  old.run('INSERT INTO skills VALUES(?,?)', [
    'memory_keeper',
    JSON.stringify({ id: 'memory_keeper', body: '用户自定义' }),
  ])
  writeFileSync(join(dir, 'global.sqlite'), old.export())
  old.close()
  const load = () => new Store(SQL, dir, () => new Uint8Array())
  const upgraded = load()
  expect(upgraded.skills()[0].body).toBe('用户自定义')
  expect(upgraded.skills()[1].id).toBe('living_autonomy')
  upgraded.change({ type: 'deleteSkill', id: 'living_autonomy' })
  expect(load().skills()).toHaveLength(1)
})
it('工作区仅接收本地目录，截图只清理自产文件并保留十张', () => {
  expect(() => workspace(root, save.id, '../')).toThrow()
  const dir = workspace(root, save.id)
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  const images = join(dir, '.agent-world-shots')
  writeShot(dir, bytes)
  writeFileSync(join(images, 'note.txt'), 'keep')
  for (let i = 0; i < 11; i++) writeShot(dir, bytes)
  expect(readdirSync(images)).toHaveLength(11)
  expect(readFileSync(join(images, 'note.txt'), 'utf8')).toBe('keep')
})
it('环境与广播只在指定条件下唤醒；停用后恢复离线占位', async () => {
  const run = vi.fn(async () => ({ text: '已收到' }))
  const rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
  await rt.control({ op: 'online', id: whale })
  save.world.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.world.execute(HOST, { type: 'say', text: '普通广播', scope: 'broadcast' })
  save.persist()
  rt.tick()
  expect(run).not.toHaveBeenCalled()
  expect(rt.scheduler.slot(whale).pending).toBeUndefined()
  save.world.execute(HOST, { type: 'say', text: '集合', scope: 'broadcast', wake: true })
  save.persist()
  rt.tick()
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
  await rt.control({ op: 'offline', id: whale })
  save.world.send(HOST, 'private', '晚安', whale)
  expect(save.world.log.messages.at(-1)?.sender).toBe(whale)
  rt.dispose()
})
it('事件发生时投递：离开、进入、同区、公聊、私聊、天气、广播', () => {
  const w = save.world
  w.send(HOST, 'area', '客厅公聊')
  w.send(HOST, 'private', '秘密', whale)
  w.execute(HOST, { type: 'travel', mapId: 'study_room' })
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  w.send(HOST, 'broadcast', '晚餐')
  save.persist()
  const mail = (id: string) => {
    const all = save.memory.inspect(id, false).mailbox
    expect(all.filter((m) => m.category === 'task').map((m) => m.type)).toEqual([
      'task_created',
      'task_completed',
      'task_created',
    ])
    return all.filter((m) => m.category !== 'task')
  }
  expect(mail(ink).map((m) => m.summary)).toEqual(['用户在静谧书房发布了全屋广播', '天气变为绵绵细雨'])
  expect(mail(star)).toHaveLength(4)
  expect(mail(whale).map((m) => m.priority)).toEqual([0, 2, 2, 0])
  expect(save.memory.inspect(whale).counts.messages).toBe(2)
  const history = save.memory.messages(whale, { mailbox: 0, messages: 0 }, { mode: 'history' })
  expect(JSON.stringify(history)).not.toContain(ink)
  const conversation_id = String(history.find((m) => m.scope === 'private')!.conversation_id)
  expect(save.memory.messages(ink, { mailbox: 0, messages: 0 }, { conversation_id })).toEqual([])
  expect(save.memory.messages(whale, { mailbox: 0, messages: 0 }, { conversation_id })).toHaveLength(2)
})
it('分页、历史点查、失败/取消/超时保留未读，complete 原子提交', async () => {
  const m = save.memory
  for (let i = 0; i < 20; i++) {
    save.world.send(HOST, 'area', '公聊' + i)
    save.world.execute(HOST, { type: 'weather', weather: i % 2 ? 'sunny' : 'rainy' })
  }
  save.persist()
  const x = exec(star)
  await x.execute('world_read_messages', { after_seq: 2 })
  await x.execute('world_read_mailbox', { mode: 'recent' })
  expect(x.cursor).toEqual({ mailbox: 0, messages: 0 })
  expect(await x.execute('world_read_messages', {})).toHaveLength(15)
  const events = await x.execute('world_read_mailbox', {})
  expect(events).toHaveLength(15)
  expect(events).toMatchObject([
    { type: 'task_created', category: 'task' },
    { type: 'task_completed', category: 'task' },
    { type: 'task_created', category: 'task' },
    ...Array(12).fill({ type: 'weather', category: 'weather' }),
  ])
  const outcome = {
    turn: 'a',
    id: star,
    sessionId: x.session.sessionId,
    reason: '单测',
    started: 1,
    summary: '完成',
    report: { activity: 'sleep' as const, summary: '休息' },
    calls: 4,
    cursor: x.cursor,
  }
  for (const state of ['failed', 'timeout', 'stopped'] as const) {
    m.finish({ ...outcome, turn: state, state })
    expect(m.inspect(star).counts).toEqual({ mailbox: 23, messages: 20 })
    expect(m.session(star).idle).toBe('stand')
  }
  expect(() => m.finish({ ...outcome, turn: 'failed', state: 'complete' })).toThrow()
  expect(m.inspect(star).counts.messages).toBe(20)
  m.finish({ ...outcome, state: 'complete' })
  expect(m.inspect(star).counts).toEqual({ mailbox: 8, messages: 5 })
  expect(m.mailbox(star, m.session(star).cursor, {}, true)).toMatchObject(Array(8).fill({ type: 'weather' }))
  expect(m.session(star).idle).toBe('sleep')
  expect(m.session(star).bootstrap).toBe(false)
  expect(m.inspect(star).logs).toHaveLength(4)
})
it('22 个工具与发布 Schema 同步，常规工具逐项调用，房间与权限隔离', async () => {
  const specs = JSON.parse(readFileSync('dsh-plugin/world-tools.json', 'utf8'))
  expect(JSON.parse(readFileSync('dsh-plugin/package.json', 'utf8')).version).toBe(worldToolsVersion)
  expect(specs).toEqual(toolSpecs)
  expect(toolSpecs.find((s) => s.name === 'world_manage_notebook')?.description).toContain('个人主线')
  expect(specs).toHaveLength(22)
  const x = exec(),
    called = new Set<string>()
  const call = async (name: string, data: unknown = {}) => {
    const n = 'world_' + name,
      result = await x.execute(n, data)
    called.add(n)
    return result
  }
  expect(await call('get_map_graph')).toMatchObject({ current_map: 'study_room' })
  const area = (await call('observe_area', { format: 'both' })) as { ascii: string }
  expect(JSON.stringify(area)).not.toContain(ink)
  expect(area.ascii.split('\n')).toHaveLength(16)
  expect(area.ascii.split('\n')[9][12]).toBe('@')
  expect(area.ascii).toContain('>')
  expect(await call('get_status')).toMatchObject({ id: whale, map_id: 'study_room' })
  expect(await call('observe_image', { source: 'screenshot' })).toMatchObject({ available: false })
  for (const [name, data] of [
    ['observe_area', { characterId: star }],
    ['read_mailbox', { save_id: 'other' }],
    ['observe_image', { source: 'portrait', path: 'file' }],
    ['observe_image', { source: 'portrait', scope: 'local' }],
    ['observe_image', { source: 'easel', target_id: star }],
    ['observe_image', {}],
    ['observe_screenshot', {}],
    ['send_message', { scope: 'broadcast', content: '越权' }],
    ['interact', { action: 'talk', target_entity_id: HOST }],
    ['perform_action', { action: 'travel' }],
    ['move_to', { target_entity_id: ink, wait: false }],
    ['read_messages', { limit: 31 }],
    ['weather', {}],
    ['summon', {}],
    ['visit', {}],
    ['submit_plan', {}],
    ['interact', { action: 'poke', target_entity_id: HOST }],
  ] as const)
    await expect(call(name, data)).rejects.toThrow()
  await call('move_to', { target_entity_id: 'obj_living_board', wait: false })
  for (let i = 0; i < 220; i++) save.world.tick()
  expect(await call('get_status', { target_id: 'nearby' })).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: 'obj_living_board' })]),
  )
  await call('interact', { action: 'write_note', target_entity_id: 'obj_living_board', text: '书房见' })
  await call('perform_action', { action: 'face', direction: 'left' })
  await call('send_message', { scope: 'private', target_id: HOST, content: '晚安' })
  save.world.send(HOST, 'private', '继续说', whale)
  save.persist()
  await call('listen_messages')
  await call('read_messages')
  await call('read_mailbox')
  expect(await call('inventory', { op: 'list' })).toEqual({ capacity: 12, free_slots: 12, items: [] })
  await call('manage_notebook', { op: 'read' })
  await call('manage_diary', { op: 'list' })
  await call('manage_encyclopedia', { op: 'list' })
  await call('recall', { op: 'search', query: '书房' })
  expect(await call('read_guide', { topic: 'communication' })).toContain('target_id')
  await call('enter_idle', { activity: 'read_book', summary: '继续看书' })
  const actor = exec()
  const planned = actor.execute('world_submit_plan', {
    goal: '跳跃',
    steps: [{ tool: 'world_perform_action', args: { action: 'jump' } }],
  })
  actor.tickPlan()
  expect(await planned).toMatchObject({ status: 'completed' })
  called.add('world_submit_plan')
  expect([...called].sort()).toEqual(
    toolSpecs
      .filter((t, i) => i < 16 || i >= 19)
      .map((s) => s.name)
      .sort(),
  )
  await expect(call('send_message', { content: '重复' })).rejects.toThrow()
})
it('个人主线定位：L1、攻略、工具和默认 Skill 同步；只升级未修改的旧文案，仍可清空自己的约定', () => {
  const wake = { priority: 0 as const, due: 0, reason: '检查', count: 1, previews: [], player: true }
  const { rules } = buildPrompt(save, whale, { ...presets[0], skills: [] }, beforeNotebookPrompt, [], wake)
  const keeper = store.skills().find((s) => s.id === 'memory_keeper')!
  for (const text of [
    rules,
    guideTopics.memory_and_idle,
    keeper.body,
    toolSpecs.find((s) => s.name === 'world_manage_notebook')!.description,
  ]) {
    expect(text).toContain('个人主线')
    expect(text).toContain('约定')
    expect(text).toContain('中长期计划')
    expect(text).toContain('world_recall')
    expect(text).not.toMatch(/近期摘要|短期便签|最近一两轮/)
  }
  expect(rules).toMatch(/家园主线.*tasks.*日记.*百科/)
  expect(currentPrompt(beforeNotebookPrompt + '自定义')).toBe(beforeNotebookPrompt + '自定义')
  store.change({ type: 'skill', data: { ...keeper, enabled: false, body: previousKeeper } })
  expect(store.skills().find((s) => s.id === keeper.id)).toMatchObject({ enabled: false, body: keeper.body })
  store.change({ type: 'skill', data: { ...keeper, body: previousKeeper + '自定义' } })
  expect(store.skills().find((s) => s.id === keeper.id)?.body).toBe(previousKeeper + '自定义')
  save.memory.notebook(whale, { op: 'replace', content: '周末一起钓鱼' })
  expect(save.memory.notebook(whale, { op: 'replace', content: '' })).toBe('')
})
it('记事本长度、日记隔离与更新、重建注入全文和最近五篇索引', () => {
  const m = save.memory
  m.notebook(whale, { op: 'replace', content: '字'.repeat(3998) })
  m.notebook(whale, { op: 'append', content: '尾页' })
  expect(() => m.notebook(whale, { op: 'append', content: 'a' })).toThrow()
  expect(m.notebook(star)).toBe('')
  for (let i = 0; i < 6; i++)
    m.diary(whale, { op: 'add', title: '回忆' + i, content: '私人正文', tags: ['秋天'] }, i)
  const [d] = m.diary(whale, { op: 'search', query: '回忆4', tags: ['秋天'] })
  expect(() => m.diary(star, { op: 'update', entry_id: d.entry_id, title: '修改' })).toThrow()
  m.diary(whale, { op: 'update', entry_id: d.entry_id, title: '新标题' })
  const wake = { priority: 0 as const, due: 0, reason: '测试', count: 1, previews: [], player: true }
  const { rules, warning } = buildPrompt(save, whale, presets[0], '长'.repeat(16000), store.skills(), wake)
  expect(warning).toBeTruthy()
  expect(rules.length).toBeLessThanOrEqual(9000)
  expect(rules).toContain('尾页')
  expect(rules).toContain('新标题')
  expect(rules).not.toContain('私人正文')
  expect(rules).not.toContain('回忆0')
})
it('P1 防抖、冷却、串行与熔断，P0 介入，P2 敏感度和禁互聊', () => {
  const w = new WakeupScheduler(),
    t = { ...presets[0], limit: 1 }
  save.world.send(star, 'private', '在吗', whale)
  const d: Delivery = save.world.log.mailbox.pending[0]
  expect(d.priority).toBe(1)
  w.receive(d, t, 0)
  w.receive(d, t, 500)
  expect(w.take(whale, t, 2100)).toBeUndefined()
  expect(w.take(whale, t, 2500)?.count).toBe(2)
  w.receive(d, t, 2800)
  expect(w.slot(whale).fused).toBe(true)
  w.manual(whale, t, 2900)
  expect(w.take(whale, t, 2900)).toBeUndefined()
  w.finish(whale, 3000)
  expect(w.take(whale, t, 3000)?.priority).toBe(0)
  w.finish(whale, 3100)
  expect(w.slot(whale).fused).toBe(false)
  w.receive(d, t, 3200)
  expect(w.take(whale, t, 10000)).toBeUndefined()
  expect(w.take(whale, t, 11100)?.priority).toBe(1)
  w.finish(whale, 12000)
  w.reset(whale)
  w.receive({ ...d, priority: 2 }, t, 13000)
  expect(w.slot(whale).pending).toBeUndefined()
  w.receive({ ...d, priority: 2 }, { ...t, sensitive: true }, 13000)
  expect(w.take(whale, t, 31000)).toBeUndefined()
  expect(w.take(whale, t, 32000)?.priority).toBe(2)
  w.finish(whale)
  w.playerOnly = true
  w.receive(d, t)
  expect(w.slot(whale).pending).toBeUndefined()
})
it('删除模板后离线重绑，不动旧存档角色及记忆，未主动挂机时兜底', async () => {
  const m = save.memory,
    old = m.session(whale)
  m.notebook(whale, { op: 'replace', content: '重要' })
  store.change({ type: 'deleteTemplate', id: whale })
  store.change({ type: 'template', data: { ...presets[1], adapter: 'dsh' } })
  const rt = new AgentRuntime(save, store, root, {
    bind: async () => {},
    run: async () => ({ text: '自然结束' }),
  })
  expect(rt.snapshot().agents[0].missing).toBe(true)
  await expect(rt.control({ op: 'online', id: whale })).rejects.toThrow()
  await rt.control({ op: 'rebind', id: whale, templateId: star })
  expect(m.session(whale).sessionId).not.toBe(old.sessionId)
  expect(save.world.actor(whale)).toMatchObject({
    name: '小鲸',
    skinId: star,
    hair: presets[1].hair,
    clothes: presets[1].clothes,
    accent: presets[1].accent,
  })
  await rt.control({ op: 'online', id: whale })
  await rt.control({ op: 'wake', id: whale })
  await vi.waitFor(() => expect(m.session(whale).remind).toBe(true))
  expect(m.inspect(whale).logs[0].report?.fallback).toBe(true)
  const prior = m.session(whale)
  await rt.control({ op: 'rebuild', id: whale })
  expect(m.session(whale).sessionId).not.toBe(prior.sessionId)
  expect(m.notebook(whale)).toBe('重要')
  expect(m.session(whale).bootstrap).toBe(true)
  rt.dispose()
})
it('工具桥核对令牌与双 ID，停止后端口关闭', async () => {
  const ac = new AbortController(),
    invoke = vi.fn(async () => 1)
  const identity = { sessionId: 'one', requestId: 'two' }
  const bridge = await openToolBridge(identity, ac.signal, invoke)
  const { port, token } = bridge.credentials
  const post = (key: string, requestId = 'two') =>
    fetch('http://127.0.0.1:' + port + '/tools', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key },
      body: JSON.stringify({ ...identity, requestId, name: 'world_read_guide', args: {} }),
    })
  try {
    expect((await post('bad')).status).toBe(403)
    expect((await post(token, 'other')).status).toBe(403)
    expect((await post(token)).status).toBe(200)
    expect(invoke).toHaveBeenCalledTimes(1)
    ac.abort()
    await expect(post(token)).rejects.toThrow()
  } finally {
    bridge.close()
  }
})

it('两条未读池独立截断到最近 30 条，旧档按新容量收窄，历史与私聊隔离不变', async () => {
  save.world.online.add(star) // 排除离线占位自动回复
  const x = exec(star)
  for (let i = 0; i < 40; i++) {
    save.world.send(HOST, 'private', '信' + i, star)
    save.world.execute(HOST, { type: 'weather', weather: i % 2 ? 'sunny' : 'rainy' })
  }
  save.world.send(HOST, 'private', '秘密', whale)
  save.persist()
  expect(save.memory.inspect(star).counts).toEqual({ mailbox: 30, messages: 30 })
  expect(save.memory.session(star).cursor.mailbox).toBeGreaterThan(0)
  const history = save.logs({ kind: 'messages', viewer: star, filter: 'private' })
  expect(save.memory.session(star).cursor.messages).toBe(history[30].seq)
  expect(await x.execute('world_read_messages', { limit: 1 })).toMatchObject([{ content: '信10' }])
  const id = save.id
  save.close()
  store.change({ type: 'settings', data: { ...store.settings(), mailboxCapacity: 4, messageCapacity: 7 } })
  save = store.open({ id })
  expect(save.memory.inspect(star).counts).toEqual({ mailbox: 4, messages: 7 })
  expect(save.logs({ kind: 'book', filter: 'weather' })).toHaveLength(40)
  expect(save.logs({ kind: 'messages', viewer: star, filter: 'private' })).toHaveLength(40)
  expect(await exec(star).execute('world_read_messages', { after_seq: 0, limit: 1 })).toMatchObject([
    { content: '信0' },
  ])
})

it('自动走到可达的家具边再互动，按一次工具预算结算，过程中取消不触发开关', async () => {
  const w = save.world,
    x = exec(),
    a = w.actor(whale)
  const lamp = { target_entity_id: 'obj_study_lamp', action: 'toggle' }
  expect(w.nearby(a).some((t) => t.id === lamp.target_entity_id)).toBe(false)
  const pending = x.execute('world_interact', lamp)
  expect(w.motion.of(a).path.length).toBeGreaterThan(0)
  expect(w.state.objects[lamp.target_entity_id].on).toBe(true)
  for (let i = 0; i < 80; i++) w.tick()
  await expect(pending).resolves.toMatchObject({ notice: expect.stringContaining('熄灭') })
  expect(x.calls).toBe(1)
  expect(save.logs({ kind: 'book', filter: 'toggle' })).toHaveLength(1)
  const ac = new AbortController()
  const tool = new GameToolExecutor(save, whale, ac.signal, 3)
  const walk = tool.execute('world_interact', { target_entity_id: 'obj_living_tv', action: 'toggle' })
  ac.abort()
  await expect(walk).rejects.toThrow()
  expect(w.motion.of(a).path).toHaveLength(0)
  expect(w.state.objects.obj_living_tv.on).toBe(true)
  const note = x.execute('world_interact', {
    target_entity_id: 'obj_living_board',
    action: 'write_note',
    text: '等你',
  })
  for (let i = 0; i < 300; i++) w.tick()
  await note
  expect(a.mapId).toBe('living_room')
  expect(w.state.objects.obj_living_board.notes).toHaveLength(1)
  expect(x.calls).toBe(2)
})
it('自动靠近仅追踪同房角色；路径被替换时不抢回控制或误拍目标', async () => {
  const w = save.world,
    x = exec(star),
    a = w.actor(star)
  const poke = (target_entity_id: string) => x.execute('world_interact', { target_entity_id, action: 'poke' })
  await expect(poke(whale)).rejects.toThrow('视野')
  expect(w.motion.of(a).path).toHaveLength(0)
  const interrupted = poke(HOST)
  w.execute(star, { type: 'goto', mapId: 'living_room', x: 7, y: 10 })
  const replacement = w.motion.of(a).path
  await expect(interrupted).rejects.toThrow('打断')
  expect(w.motion.of(a).path).toBe(replacement)
  expect(save.logs({ kind: 'book', filter: 'poke' })).toHaveLength(0)
  const done = poke(HOST)
  for (let i = 0; i < 120; i++) w.tick()
  expect(await done).toMatchObject({ interaction_role: 'active', target: HOST })
  expect(save.logs({ kind: 'book', filter: 'poke' })).toHaveLength(1)
})
it('查询他人状态：同房公开姿态，跨房只返回身份与在线状态，自己的隐私字段不外借', async () => {
  const x = exec(star)
  const query = (target_id: string) => x.execute('world_get_status', { target_id })
  expect(await query(HOST)).toMatchObject({
    id: HOST,
    online: true,
    same_room: true,
    map_id: 'living_room',
    pose: 'stand',
  })
  expect(await query(whale)).toEqual({
    id: whale,
    name: '小鲸',
    online: false,
    state: 'offline',
    same_room: false,
  })
  save.world.online.add(whale)
  expect(await query(whale)).toMatchObject({ online: true })
  save.world.execute(HOST, { type: 'summon', target: whale })
  const visible = await query(whale)
  expect(visible).toMatchObject({
    same_room: true,
    map_id: 'living_room',
    online: true,
    x: expect.any(Number),
  })
  for (const key of ['idle', 'unread', 'remaining', 'focus', 'activity', 'sessionId'])
    expect(visible).not.toHaveProperty(key)
  expect(await query(star)).toHaveProperty('unread')
  await expect(query('unknown')).rejects.toThrow()
  expect(await x.execute('world_observe_area', {})).toMatchObject({
    actors: expect.arrayContaining([expect.objectContaining({ id: whale, online: true })]),
  })
})
