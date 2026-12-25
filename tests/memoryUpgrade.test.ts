import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { Store, type Save } from '../src/storage'
import { HOST } from '../src/shared/model'
import { presets } from '../src/assets/home'
import { GameToolExecutor } from '../src/core/tools'
import { buildPrompt } from '../src/gateway/prompts'
import type { EncyclopediaMeta } from '../src/shared/agents'

const sql = initSQL()
const [id, peer, other] = presets.map((p) => p.id)
let root: string, store: Store, save: Save, exec: GameToolExecutor
function tool(who = id) {
  return new GameToolExecutor(save, who, new AbortController().signal, 100)
}
const book = (input: unknown, x = exec) => x.execute('world_manage_encyclopedia', input)
const create = async (title = '小树', content = '秘密全文', tags = ['经验']) =>
  (await book({ op: 'create', title, content, tags })) as EncyclopediaMeta
const reload = () => {
  save.close()
  save = store.open({ id: save.id })
  exec = tool()
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'home-memory-'))
  store = new Store(await sql, root, () => new Uint8Array())
  save = store.open({ name: '星星', members: [id, peer, other] })
  exec = tool()
})
afterEach(() => {
  save.close()
  rmSync(root, { recursive: true, force: true })
})
it('真实 v6→v7：保留旧日记、背包、消息和信箱，丢弃旧 active_plans，重开幂等', async () => {
  const SQL = await sql
  save.memory.diary(id, { op: 'add', title: '旧档', content: '旧日记' }, 55)
  save.world.inventory.add(id, 'item_latte')
  save.world.send(HOST, 'private', '旧消息', id)
  save.world.execute(HOST, { type: 'weather', weather: 'cloudy' })
  const file = join(root, 'saves', save.id, 'world.sqlite')
  save.close()
  const legacy = new SQL.Database(readFileSync(file))
  legacy.run(
    'DROP TABLE character_encyclopedia; ALTER TABLE agent_turn_logs DROP COLUMN plan_receipt_json; PRAGMA user_version=6',
  )
  legacy.run("INSERT INTO active_plans VALUES(?, 'old incompatible script',0,'[]')", [id])
  writeFileSync(file, legacy.export())
  legacy.close()
  save = store.open({ id: save.id })
  exec = tool()
  expect(save.memory.inspect(id)).toMatchObject({
    counts: { messages: 1, mailbox: 4 },
    mailbox: [
      { type: 'weather' },
      { type: 'task_created' },
      { type: 'task_completed' },
      { type: 'task_created' },
    ],
    diary: [{ content: '旧日记', game_time: 55 }],
  })
  expect(save.world.inventory.count(id, 'item_latte')).toBe(1)
  await create()
  reload()
  const db = new SQL.Database(readFileSync(file))
  expect(db.exec('PRAGMA user_version')[0].values).toEqual([[7]])
  expect(db.exec('SELECT count(*) FROM active_plans')[0].values).toEqual([[0]])
  expect(db.exec('SELECT count(*) FROM character_encyclopedia')[0].values).toEqual([[1]])
  db.close()
  expect(await exec.execute('world_read_messages', {})).toMatchObject([{ content: '旧消息' }])
})
it('百科目录只给元数据，标签自由去空去重、按标签筛选及两种目录分页', async () => {
  const a = await create(' 分享野餐 ', '给大家分好点心', [' 朋友 ', '  ', '朋友', '草地'])
  expect(a).toMatchObject({
    title: '分享野餐',
    tags: ['朋友', '草地'],
    entry_id: expect.any(String),
    created_at: expect.any(Number),
  })
  expect(a).not.toHaveProperty('content')
  await create('手记', '只在正文出现', ['草地'])
  const page = (await book({ op: 'list', limit: 1 })) as { entries: EncyclopediaMeta[]; next_cursor: number }
  expect(page.next_cursor).toBe(1)
  expect(page.entries[0]).not.toHaveProperty('content')
  const next = (await book({ op: 'list', cursor: page.next_cursor, limit: 1 })) as typeof page
  expect(next.next_cursor).toBeUndefined()
  expect(next.entries[0].entry_id).not.toBe(page.entries[0].entry_id)
  expect(await book({ op: 'list', tag: '朋友' })).toEqual({ entries: [a] })
  expect(await book({ op: 'list_tags', limit: 1 })).toEqual({
    tags: [{ tag: '草地', count: 2 }],
    next_cursor: 1,
  })
  expect(await book({ op: 'list_tags', cursor: 1 })).toEqual({ tags: [{ tag: '朋友', count: 1 }] })
  expect(JSON.stringify(save.memory.encyclopedia.inspect(id, { cursor: 0 }))).not.toContain('给大家分好点心')
  expect(save.memory.encyclopedia.inspect(id, { cursor: 0, entry_id: a.entry_id }).selected?.content).toBe(
    '给大家分好点心',
  )
})
it('稳定 ID 修订、追加、删除；其他角色逐操作隔离，重建会话保留但不注入百科', async () => {
  const first = await create()
  const { entry_id } = first
  const alt = tool(peer)
  expect(await book({ op: 'list' }, alt)).toEqual({ entries: [] })
  expect(await book({ op: 'list_tags' }, alt)).toEqual({ tags: [] })
  for (const args of [
    { op: 'read' },
    { op: 'update', title: '更换' },
    { op: 'append', content: '越界' },
    { op: 'delete' },
  ])
    await expect(book({ ...args, entry_id }, alt)).rejects.toThrow('未找到')
  const edit = (await book({
    op: 'update',
    entry_id,
    title: '小树长高了',
    tags: ['日常', '日常'],
  })) as EncyclopediaMeta
  expect(edit).toMatchObject({ entry_id, created_at: first.created_at, tags: ['日常'] })
  expect(edit.updated_at).toBeGreaterThan(first.updated_at)
  await book({ op: 'append', entry_id, content: '\n又高了一点' })
  save.memory.reset(id)
  await expect(book({ op: 'read', entry_id })).rejects.toThrow('会话')
  reload()
  const prompt = buildPrompt(save, id, presets[0], store.settings().prompt, [], {
    reason: '手动',
    priority: 0,
    due: 0,
    count: 1,
    player: true,
    previews: [],
  })
  expect(JSON.stringify(prompt)).not.toMatch(/小树长高了|秘密全文|又高了一点/)
  expect(await book({ op: 'read', entry_id })).toMatchObject({
    content: '秘密全文\n又高了一点',
    title: '小树长高了',
  })
  await book({ op: 'update', entry_id, content: '覆盖', tags: [] })
  expect(await book({ op: 'read', entry_id })).toMatchObject({ content: '覆盖', tags: [] })
  await book({ op: 'delete', entry_id })
  reload()
  await expect(book({ op: 'read', entry_id })).rejects.toThrow('未找到')
})
it('百科写入严格校验；超限追加不部分覆盖', async () => {
  const { entry_id } = await create('长文', '字'.repeat(8000))
  for (const a of [
    { op: 'create', title: ' ', content: '字' },
    { op: 'create', title: '标题' },
    { op: 'append', entry_id },
    { op: 'append', entry_id, content: '多' },
    { op: 'read', entry_id, character_id: peer },
    { op: 'delete' },
    { op: 'update', entry_id },
    { op: 'update', entry_id, tags: ['a'.repeat(33)] },
    { op: 'update', entry_id, content: '字'.repeat(8001) },
    { op: 'delete', entry_id, content: '?' },
    { op: 'list', cursor: -1 },
  ])
    await expect(book(a)).rejects.toThrow()
  expect(await book({ op: 'read', entry_id })).toMatchObject({ content: '字'.repeat(8000) })
})

type Hit = {
  source: string
  record_id: string
  time: number
  time_unit: string
  title: string
  excerpt: string
}
type Page = { results: Hit[]; next_cursor?: number }
type Document = Hit & { content: string; next_offset?: number; before?: Document[]; after?: Document[] }
const search = async (query: string, filters: Record<string, unknown> = {}, x = exec) =>
  (await x.execute('world_recall', { op: 'search', query, ...filters })) as Page
const read = async (record_id: string, params: Record<string, unknown> = {}, x = exec) =>
  (await x.execute('world_recall', { op: 'read', record_id, ...params })) as Document

it('回忆消息用发送时成员集合（含自己）；上下文不跨对话、房间或私聊，逐 ID 复核且两个游标不变', async () => {
  const w = save.world
  Object.assign(w.actor(peer), { mapId: 'study_room' })
  w.send(id, 'private', '月亮·我的上句', peer)
  const secret = w.send(peer, 'private', '月亮·他人密语', other)
  const first = w.send(peer, 'private', '月亮·收到的中句', id)
  w.send(peer, 'area', '月亮·同房')
  w.send(id, 'private', '月亮·我的下句', peer)
  const outside = w.send(HOST, 'area', '月亮·他室')
  w.send(HOST, 'broadcast', '月亮·广播')
  save.persist()
  Object.assign(w.actor(id), { mapId: 'living_room' })
  const before = save.memory.inspect(id).counts
  const cursor = { ...exec.cursor }
  expect(before.messages).toBe(3)
  const all = await search('月亮')
  expect(all.results.map((r) => r.source)).toEqual(Array(5).fill('message'))
  expect(all.next_cursor).toBeUndefined()
  expect(JSON.stringify(all)).not.toMatch(/他人密语|他室|conversation_id|visible_to|private:|peer_id/)
  const doc = await read('msg:' + first, { before: 4, after: 4 })
  expect(doc).toMatchObject({
    content: '月亮·收到的中句',
    before: [{ content: '月亮·我的上句' }],
    after: [{ content: '月亮·我的下句' }],
  })
  expect(JSON.stringify(doc)).not.toMatch(/同房|广播|密语|他室|conversation_id|visible_to/)
  for (const key of [secret, outside, 999999])
    await expect(read('msg:' + key)).rejects.toThrow('未找到可见记录')
  await expect(read('msg:' + first, {}, tool(other))).rejects.toThrow('未找到可见记录')
  expect((await search('月亮', { sources: ['message'], actor_id: peer })).results).toHaveLength(4)
  expect((await search('月亮', { map_id: 'study_room' })).results).toHaveLength(3)
  expect(exec.cursor).toEqual(cursor)
  expect(save.memory.inspect(id).counts).toEqual(before)
  expect(await exec.execute('world_read_messages', {})).toHaveLength(3)
})
it('老档发言旧摘要不能被命中或展开；伪造可见投递也必须逐消息核实，纯调试内容不入库查询', async () => {
  const w = save.world
  w.online.add(id)
  w.online.add(other)
  w.send(HOST, 'private', '原始对话', id)
  // One message can also create two main-story events. Locate the actual speech record.
  const visible = w.log.entries.find((e) => e.type === 'message' && e.payload.msgSeq === w.state.msgSeq)!.seq
  w.send(HOST, 'private', '隐秘对话', other)
  const secret = w.log.entries.find((e) => e.type === 'message' && e.payload.msgSeq === w.state.msgSeq)!.seq
  const SQL = await sql,
    file = join(root, 'saves', save.id, 'world.sqlite')
  save.close()
  const db = new SQL.Database(readFileSync(file))
  db.run("UPDATE world_book SET summary='旧版发言原文' WHERE event_type='message'")
  db.run('INSERT INTO mailbox_items VALUES(?,?,0,1)', [id, secret])
  db.run(
    "INSERT INTO agent_turn_logs(turn_id,character_id,state,summary,reason) VALUES('hidden',?,'failed','调试凭证','内部异步日志')",
    [id],
  )
  writeFileSync(file, db.export())
  db.close()
  save = store.open({ id: save.id })
  exec = tool()
  for (const word of ['旧版发言原文', '隐秘对话', '调试凭证', '内部异步日志'])
    expect(await search(word)).toEqual({ results: [] })
  const event = await read('event:' + visible)
  expect(event.content).toMatch(/用户在.*发送了私信/)
  expect(JSON.stringify(event)).not.toMatch(/原始对话|旧版发言原文/)
  expect(await search('原始对话', { sources: ['event'] })).toEqual({ results: [] })
  await expect(read('event:' + secret)).rejects.toThrow('未找到')
  await expect(read('turn:1')).rejects.toThrow('未找到')
})
it('可搜本人主动事件、已投递的同房事实和本人回合；不搜异房、他人笔记、会话内部数据与已过期感知', async () => {
  const w = save.world
  w.log.add(w.actor(id), 'toggle', '梨花·自己的动作')
  const event = w.state.eventSeq
  w.log.add(w.actor(peer), 'toggle', '梨花·异房')
  const invisible = w.state.eventSeq
  Object.assign(w.actor(peer), { mapId: 'study_room' })
  w.log.add(w.actor(peer), 'toggle', '梨花·同房')
  save.memory.notebook(peer, { op: 'replace', content: '梨花·私有' })
  const diary = save.memory.diary(peer, { op: 'add', title: '私人', content: '梨花·私有' })[0]
  const { sessionId, cursor } = save.memory.session(id)
  save.memory.finish({
    id,
    sessionId,
    cursor,
    turn: '内部请求标识',
    state: 'complete',
    started: Date.now(),
    calls: 3,
    reason: '梨花·内部唤醒',
    summary: '梨花·我的旅程',
    report: { summary: '已完成', activity: 'stand' },
  })
  save.persist()
  expect((await search('梨花')).results).toHaveLength(3)
  expect((await search('梨花', { sources: ['event'], actor_id: peer })).results).toHaveLength(1)
  expect((await read('event:' + event)).content).toBe('梨花·自己的动作')
  await expect(read('event:' + invisible)).rejects.toThrow('未找到')
  await expect(read('diary:' + diary.entry_id)).rejects.toThrow('未找到')
  const [turn] = (await search('旅程')).results
  expect(turn.source).toBe('turn')
  const text = JSON.stringify(await read(turn.record_id))
  expect(text).toContain('我的旅程')
  for (const secret of ['内部请求标识', '内部唤醒', sessionId, 'usage_json', 'session_id'])
    expect(text).not.toContain(secret)
  await expect(read(turn.record_id, {}, tool(peer))).rejects.toThrow('未找到')
  const sensor = new GameToolExecutor(
    save,
    id,
    new AbortController().signal,
    10,
    undefined,
    undefined,
    undefined,
    () => ['梨花·感知'],
  )
  expect(await search('感知', {}, sensor)).toEqual({ results: [] })
})
it('百科重建后可回忆，标题/标签优先，分页去重；区分游戏 tick 和现实时间，删除及覆盖实时生效', async () => {
  const note = '风铃'
  await exec.execute('world_manage_notebook', { op: 'replace', content: '手帐里的风铃' })
  const diary = save.memory.diary(id, { op: 'add', title: '日记', tags: ['风铃'], content: '山顶' }, 42)[0]
  const a = await create('风铃静听', '第一段'.repeat(1500), ['散步'])
  save.memory.reset(id)
  reload()
  const first = await search(note, { limit: 1 })
  expect(first.results[0]).toMatchObject({
    source: 'encyclopedia',
    record_id: 'encyclopedia:' + a.entry_id,
    time: a.created_at,
    time_unit: 'unix_ms',
  })
  expect(first.results[0].excerpt.length).toBeLessThanOrEqual(162)
  const second = await search(note, { limit: 1, cursor: first.next_cursor })
  expect(second.results[0]).toMatchObject({
    source: 'diary',
    record_id: 'diary:' + diary.entry_id,
    time: 42,
    time_unit: 'game_tick',
  })
  const third = await search(note, { limit: 1, cursor: second.next_cursor })
  expect(third.results[0].source).toBe('notebook')
  expect(third.next_cursor).toBeUndefined()
  expect(
    (await search(note, { tag: '散步', from_time: a.created_at, to_time: a.created_at })).results,
  ).toEqual(first.results)
  expect((await search(note, { from_tick: 42, to_tick: 42 })).results).toEqual(second.results)
  expect((await search(note, { sources: ['diary'], from_time: 0 })).results).toEqual([])
  const rid = first.results[0].record_id
  let part = await read(rid, { length: 511 })
  let full = part.content
  while (part.next_offset !== undefined) {
    part = await read(rid, { offset: part.next_offset, length: 511 })
    full += part.content
  }
  expect(full).toBe('第一段'.repeat(1500))
  await expect(read(rid, {}, tool(peer))).rejects.toThrow('未找到')
  await book({ op: 'delete', entry_id: a.entry_id })
  await exec.execute('world_manage_notebook', { op: 'replace', content: '覆盖' })
  await expect(read(rid)).rejects.toThrow('未找到')
  expect((await search(note)).results).toEqual(second.results)
})
it('同回合回执按人和原始计划关联，可追回失败步骤；小电脑正文与目录不会从事件、计划或 ID 泄露', async () => {
  const w = save.world
  const filename = '旧房间的密钥.md',
    content = '共享文本专有检索词'
  w.folder.save(filename, content, HOST, null)
  const target_entity_id = 'obj_study_computer'
  w.log.add(w.actor(id), 'write_note', '保存了 ' + filename, target_entity_id)
  const call = exec.execute('world_submit_plan', {
    goal: '读完再试赠礼',
    steps: [
      { tool: 'world_interact', args: { action: 'read', target_entity_id, text: filename } },
      {
        tool: 'world_interact',
        args: { action: 'give_item', target_entity_id: HOST, item_id: 'item_latte' },
      },
    ],
  })
  for (let i = 0; i < 180; i++) {
    w.tick()
    exec.tickPlan()
  }
  const live = (await call) as { plan_id: string }
  expect(JSON.stringify(live)).toContain(content)
  reload()
  const plans = await search('读完再试赠礼')
  expect(plans.results).toMatchObject([{ source: 'plan', record_id: 'plan:' + live.plan_id }])
  const receipt = await read(plans.results[0].record_id)
  expect(JSON.parse(receipt.content)).toMatchObject({
    status: 'interrupted',
    completed_steps: 1,
    remaining_steps: 0,
    results: [
      { action: 'read', executed: true },
      { error_code: 'TARGET_NOT_VISIBLE', executed: false },
    ],
  })
  await expect(read(plans.results[0].record_id, {}, tool(other))).rejects.toThrow('未找到')
  for (const key of [filename, content]) {
    expect(await search(key)).toEqual({ results: [] })
    expect(receipt.content).not.toContain(key)
  }
  for (const record of [
    'file:' + filename,
    'computer:' + filename,
    '../../world.sqlite',
    'msg:1 OR 1=1',
    'memory:all',
  ])
    await expect(read(record)).rejects.toThrow('未找到')
})
it('回忆筛选与展开有硬上限，SQL 通配符按字面量，重复来源不产生重复结果', async () => {
  const emoji = await create('图标', '🌙夜色')
  const key = 'encyclopedia:' + emoji.entry_id
  expect(await read(key, { length: 1 })).toMatchObject({ content: '🌙', next_offset: 1 })
  expect((await read(key, { offset: 1 })).content).toBe('夜色')
  await create('测试', '通配符百分号%')
  expect((await search('%', { sources: ['encyclopedia', 'encyclopedia'] })).results).toHaveLength(1)
  expect((await search('_')).results).toEqual([])
  for (const args of [
    { op: 'search', query: ' ' },
    { op: 'search', query: 'x', limit: 16 },
    { op: 'search', query: 'x', sources: ['file'] },
    { op: 'search', query: 'x', character_id: peer },
    { op: 'search', query: 'x', from_tick: 0, to_time: 10 },
    { op: 'read', record_id: 'msg:1', before: 5 },
    { op: 'read', record_id: 'notebook:self', after: 1 },
    { op: 'read', record_id: 'msg:1', length: 2001 },
    { op: 'read', record_id: 'msg:1', offset: -1 },
  ])
    await expect(exec.execute('world_recall', args)).rejects.toThrow('参数')
})
