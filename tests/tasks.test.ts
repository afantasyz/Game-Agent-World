import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import initSql, { type SqlJsStatic } from 'sql.js'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, type Save } from '../src/storage'
import { GameToolExecutor } from '../src/core/tools'
import { homeStory, TaskRegistry } from '../src/core/tasks'
import { tools, toolSpecs } from '../src/core/tools/schema'
import { presets } from '../src/assets/home'
import { HOST, type Action, type Entry } from '../src/shared/model'
import { EASEL, COMPUTER, FRIDGE } from '../src/shared/furniture'
import { BED_CONSOLE } from '../src/shared/defense'
import { pond } from '../src/core/minigames/fishing'
import { AgentRuntime } from '../src/gateway/runtime'

const [whale, star, ink] = presets.map((p) => p.id)
const coffee = 'obj_kitchen_coffee',
  latte = 'item_latte',
  table = 'obj_living_table'
let root: string, SQL: SqlJsStatic, store: Store, save: Save
beforeAll(async () => {
  SQL = await initSql()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'home-tasks-'))
  store = new Store(SQL, root, () => new Uint8Array())
  save = store.open({ name: '主线', members: [whale, star, ink] })
})
afterEach(() => {
  save.close()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})
const file = () => join(root, 'saves', save.id, 'world.sqlite')
const reload = () => {
  save.close()
  save = store.open({ id: save.id })
}
const agent = (id = whale) => new GameToolExecutor(save, id, new AbortController().signal, 60)
const book = () => save.logs({ kind: 'book', filter: 'task' }).reverse() as Entry[]
function near(target: string, id: string = HOST) {
  for (const [mapId, room] of Object.entries(save.world.rooms)) {
    const p = room.props.find((o) => o.id === target)
    if (!p) continue
    Object.assign(save.world.actor(id), { mapId, x: p.x, y: p.y + p.h })
    return
  }
  throw Error(target)
}
function use(target: string, action: Action, item_id?: string, id: string = HOST) {
  near(target, id)
  return save.world.execute(id, { type: 'interact', target, action, item_id })
}

it('初次派发只投递一次：异房也收到 P2，重启不重发，任务快照不能改写真实状态', async () => {
  expect(book().map((e) => e.type)).toEqual(['task_created'])
  const t = save.tasks.list()
  expect(t.ongoing).toMatchObject([
    { task_id: 'home_hello', order_index: 1, status: 'ongoing', completed_at: null },
  ])
  t.ongoing[0].progress.current = 50
  for (const id of [whale, star, ink]) {
    expect(save.memory.inspect(id, true).mailbox).toMatchObject([
      { type: 'task_created', category: 'task', priority: 2 },
    ])
    expect(await agent(id).execute('world_read_mailbox', { mode: 'tasks' })).toMatchObject({
      ongoing: [{ progress: { current: 0, total: 1 } }],
      done: [],
    })
  }
  reload()
  reload()
  expect(book()).toHaveLength(1)
  expect(save.tasks.list().ongoing[0].created_at).toBe(t.ongoing[0].created_at)
  expect(toolSpecs.map((t) => t.name)[6]).toBe('world_read_mailbox')
  expect(toolSpecs).toHaveLength(22)
  expect(tools.world_read_mailbox.safeParse({ mode: 'tasks', actor: star }).success).toBe(false)
})
it('五环按真实成功事实依次推进，未接先做、动作失败、重复取物或冷藏都不误完成；部分进度跨重开', () => {
  use(EASEL, 'read')
  expect(() =>
    save.world.execute(HOST, { type: 'say', scope: 'private', target_ids: [], text: '未发送' }),
  ).toThrow()
  expect(save.tasks.list().done).toHaveLength(0)
  save.world.send(HOST, 'area', '开门啦')
  save.world.send(HOST, 'area', '再说一句')
  expect(save.tasks.list().ongoing[0].task_id).toBe('home_drinks')
  expect(() => use(table, 'place_item', latte)).toThrow()
  use(coffee, 'take_item', latte)
  use(coffee, 'take_item', latte)
  use(FRIDGE, 'place_item', latte)
  reload()
  expect(save.tasks.list().ongoing[0].progress).toEqual({ current: 1, total: 2 })
  use(table, 'place_item', latte)
  use(COMPUTER, 'read', undefined, whale)
  expect(save.tasks.list().ongoing[0].task_id).toBe('home_pond')
  use(pond.objectId, 'observe_fish')
  expect(save.tasks.list().done).toHaveLength(3)
  use(pond.objectId, 'fish')
  expect(save.world.execute(HOST, { type: 'reel' }).caught).toBe(false)
  expect(save.tasks.list().done).toHaveLength(3)
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.1)
  expect(use(pond.objectId, 'fish', undefined, star).caught).toBe(true)
  expect(save.tasks.list().ongoing[0].task_id).toBe('home_defense')
  near(BED_CONSOLE)
  save.world.execute(HOST, { type: 'interact', target: BED_CONSOLE, action: 'minigame', text: 'spectator' })
  save.world.send(HOST, 'area', '临时战局秘密')
  save.persist()
  const all = save.tasks.list()
  expect(all.ongoing).toEqual([])
  expect(all.done.map((t) => t.task_id)).toEqual(homeStory.map((d) => d.task_id))
  expect(
    all.done.every((t) => t.completed_at! >= t.created_at && t.progress.current === t.progress.total),
  ).toBe(true)
  const events = book()
  expect(events.map((e) => [e.type, e.target])).toEqual(
    homeStory.flatMap((d) => [
      ['task_created', d.task_id],
      ['task_completed', d.task_id],
    ]),
  )
  expect(JSON.stringify(events)).not.toMatch(/临时战局秘密|开门啦|\.md|inst_/)
  reload()
  expect(save.tasks.list()).toEqual(all)
  expect(book()).toEqual(events)
  const db = new SQL.Database(readFileSync(file()))
  expect(db.exec('SELECT status,count(*) FROM world_tasks GROUP BY status')[0].values).toEqual([['done', 5]])
  db.close()
})
it('伙伴也能协作完成：真实赠礼、画架达标；任务里没有发言者、私聊或文件正文，不额外唤醒', async () => {
  const run = vi.fn(async () => ({ text: '收到' }))
  const rt = new AgentRuntime(save, store, root, { bind: async () => {}, run })
  try {
    await rt.control({ op: 'online', id: ink })
    save.world.send(whale, 'private', '秘密第一句', star)
    save.persist()
    rt.tick()
    expect(rt.scheduler.slot(ink).pending).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
    use(coffee, 'take_item', 'item_cocoa', star)
    near(coffee, whale)
    save.world.execute(star, { type: 'interact', action: 'give_item', target: whale, item_id: 'item_cocoa' })
    use(EASEL, 'read', undefined, star)
    save.persist()
    const x = agent(ink)
    const tasks = await x.execute('world_read_mailbox', { mode: 'tasks' })
    expect(tasks).toMatchObject({ ongoing: [{ task_id: 'home_pond' }] })
    const recall = await x.execute('world_recall', { op: 'search', query: '主线', sources: ['event'] })
    expect(recall).toMatchObject({
      results: expect.arrayContaining([expect.objectContaining({ source: 'event' })]),
    })
    expect(JSON.stringify([tasks, recall])).not.toContain('秘密第一句')
    expect(await x.execute('world_recall', { op: 'search', query: '秘密第一句' })).toEqual({ results: [] })
  } finally {
    rt.dispose()
  }
})
it('tasks 只读：不消费普通信件、感知和消息，recent 不推进，unread 才推进；专注不隐式提交上一帧', async () => {
  save.world.send(star, 'private', '私聊', whale)
  save.world.execute(HOST, { type: 'weather', weather: 'rainy' })
  save.persist()
  const sense = vi.fn(() => ['感知内容'])
  const x = new GameToolExecutor(
    save,
    whale,
    new AbortController().signal,
    60,
    undefined,
    undefined,
    undefined,
    sense,
  )
  const before = save.memory.inspect(whale, true).counts
  const cursor = { ...x.cursor }
  const tasks = await x.execute('world_read_mailbox', { mode: 'tasks', limit: 1, after_seq: 999 })
  expect(tasks).toEqual(save.tasks.list())
  expect(sense).not.toHaveBeenCalled()
  expect(await x.execute('world_read_mailbox', { mode: 'recent', limit: 1 })).toMatchObject([
    { type: 'weather' },
  ])
  expect(x.cursor).toEqual(cursor)
  expect(save.memory.inspect(whale, true).counts).toEqual(before)
  x.phase = 'focus'
  const rows = (await x.execute('world_read_mailbox', { mode: 'unread' })) as Entry[]
  expect(rows.map((e) => e.type)).toEqual(['task_created', 'task_completed', 'task_created', 'weather'])
  const through = { ...x.cursor }
  await x.execute('world_read_mailbox', { mode: 'tasks' })
  expect(x.cursor).toEqual(through)
  expect(save.memory.session(whale).cursor).toEqual(cursor)
  expect(await x.execute('world_read_mailbox', {})).toEqual([])
  expect(save.memory.session(whale).cursor).toEqual(through)
  expect(await x.execute('world_read_messages', {})).toMatchObject([{ content: '私聊' }])
})
it('守卫战内查主线不会读取战报、消耗临时感知或把战局发言算作家园进度', async () => {
  near(BED_CONSOLE, whale)
  save.world.execute(whale, { type: 'interact', target: BED_CONSOLE, action: 'minigame', text: 'mage' })
  save.world.send(whale, 'area', '只在战局')
  const timeline = save.world.defense!.timeline
  timeline.perceive(whale, '预警')
  const n = timeline.tempBook.length
  const x = agent()
  expect(await x.execute('world_read_mailbox', { mode: 'tasks' })).toEqual(save.tasks.list())
  expect(timeline.drain(whale)).toEqual(['预警'])
  expect(await x.execute('world_read_mailbox', {})).toHaveLength(n)
  expect(save.tasks.list().done).toEqual([])
  save.persist()
  expect(JSON.stringify(save.logs({ kind: 'messages' }))).not.toContain('只在战局')
})
it('旧 v7 存档缺表时平滑建表，从第一环开始，不回放既往行为，保留角色、背包和已读进度', () => {
  save.world.inventory.add(whale, latte)
  save.world.send(star, 'private', '旧信', whale)
  save.memory.notebook(whale, { op: 'replace', content: '旧档记事本' })
  save.close()
  const db = new SQL.Database(readFileSync(file()))
  db.run(
    "DROP TABLE world_tasks;DELETE FROM mailbox_items WHERE event_seq IN (SELECT event_seq FROM world_book WHERE event_type LIKE 'task_%'); DELETE FROM world_book WHERE event_type LIKE 'task_%';",
  )
  db.run('UPDATE characters SET mailbox_cursor=1,message_cursor=1 WHERE character_id=?', [whale])
  writeFileSync(file(), db.export())
  db.close()
  save = store.open({ id: save.id })
  expect(save.memory.session(whale).cursor).toEqual({ mailbox: 1, messages: 1 })
  expect(save.memory.notebook(whale)).toBe('旧档记事本')
  expect(save.world.inventory.slots(whale)).toMatchObject([{ itemId: latte, count: 1 }])
  expect(save.tasks.list().ongoing[0].task_id).toBe('home_hello')
  expect(save.logs({ kind: 'messages' })).toMatchObject([{ content: '旧信' }])
  reload()
  expect(book()).toHaveLength(1)
})
it('扩展链的后续环可独立追加，已完成环不会重复颁发，不允许重复 ID', () => {
  const completed = save.tasks.list().ongoing[0]
  completed.status = 'done'
  completed.completed_at = Date.now()
  const notify = vi.fn()
  new TaskRegistry([completed], notify, [homeStory[0], { ...homeStory[1], task_id: 'home_future' }])
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ task_id: 'home_future' }))
  expect(() => new TaskRegistry([], notify, [homeStory[0], homeStory[0]])).toThrow('重复')
})
