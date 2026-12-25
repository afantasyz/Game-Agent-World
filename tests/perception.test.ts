import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL from 'sql.js'
import { PerceptionBuffer, PerceptionSensor } from '../src/gateway/perception'
import { WakeupScheduler } from '../src/gateway/wakeup'
import { AgentRuntime } from '../src/gateway/runtime'
import type { Turn } from '../src/gateway'
import { Store, type Save } from '../src/storage'
import { createWorld } from '../src/core/world'
import { HOST } from '../src/shared/model'
import { presets } from '../src/assets/home'

const [id, peer] = presets.map((t) => t.id)
const fact = { actor: HOST, level: 'S1' as const, kind: 'chat', text: '在附近说话' }
it('每人感知池仅保留 8 条，取最新 4 条，45 秒过期；合并去重不重放已消费内容', () => {
  const b = new PerceptionBuffer()
  for (let i = 0; i < 9; i++) b.push({ ...fact, actor: 'a' + i, text: String(i) }, 0)
  expect(b.size).toBe(8)
  expect(b.consume(undefined, 1)).toEqual(['5', '6', '7', '8'])
  expect(b.consume(undefined, 2)).toEqual([])
  expect(b.push(fact, 100)).toBe(true)
  expect(b.push({ ...fact, text: '换一句\n' + '啊'.repeat(100) }, 200)).toBe(false)
  expect(b.consume(undefined, 500)).toEqual(['换一句 ' + '啊'.repeat(56)])
  expect(b.push(fact, 10099)).toBe(false)
  expect(b.push(fact, 10100)).toBe(true)
  b.prune(55099)
  expect(b.size).toBe(1)
  expect(b.consume(undefined, 55100)).toEqual([])
})
it('P0、P1、环境敏感 P2 走统一冷却，S2、禁互聊、暂停、过期信号不唤醒', () => {
  const s = new WakeupScheduler(),
    t = { ...presets[0], sensitive: false, cooldown: 8 }
  s.perceive(id, t, HOST, 'S1', 0)
  s.perceive(id, t, HOST, 'S2', 0)
  s.perceive(id, t, id, 'S0', 0)
  expect(s.slot(id).pending).toBeUndefined()
  s.perceive(id, t, HOST, 'S0', 0)
  expect(s.take(id, t, 0)?.priority).toBe(0)
  s.finish(id, 100)
  s.perceive(id, t, peer, 'S0', 200)
  expect(s.take(id, t, 8099)).toBeUndefined()
  expect(s.take(id, t, 8100)?.priority).toBe(1)
  s.finish(id, 8200)
  t.sensitive = true
  s.perceive(id, t, peer, 'S1', 9000)
  expect(s.take(id, t, 28199)).toBeUndefined()
  expect(s.take(id, t, 28200)?.priority).toBe(2)
  s.finish(id, 28300)
  s.playerOnly = true
  s.perceive(id, t, peer, 'S0', 30000)
  s.paused = true
  s.perceive(id, t, HOST, 'S0', 30000)
  expect(s.slot(id).pending).toBeUndefined()
  s.paused = false
  s.perceive(id, t, HOST, 'S0', 30000)
  expect(s.take(id, t, 30100)).toBeUndefined()
  expect(s.take(id, t, 75000)).toBeUndefined()
})
it('以在线时为基线，靠近停稳面向才触发贴身感知，同人 15 秒内不重复', () => {
  const w = createWorld(presets, 'sunny'),
    u = w.actor(HOST),
    wake = vi.fn()
  Object.assign(u, { mapId: 'study_room', x: 4, y: 7, facing: 'right' })
  const s = new PerceptionSensor(w, id, wake)
  const step = (x: number, ms: number) => {
    u.x = x
    s.tick(false, ms)
  }
  step(4.5, 0)
  step(6, 50)
  expect(wake.mock.calls).toEqual([[HOST, 'S1']])
  step(7, 100)
  step(7, 349)
  expect(wake).toHaveBeenCalledTimes(1)
  step(7, 350)
  step(7, 5000)
  step(5, 5100)
  step(7, 5200)
  step(7, 5500)
  expect(wake.mock.calls).toEqual([
    [HOST, 'S1'],
    [HOST, 'S0'],
  ])
  step(6, 16000)
  u.facing = 'left'
  step(7, 16100)
  step(7, 16400)
  expect(wake).toHaveBeenCalledTimes(2)
  step(6, 16500)
  u.facing = 'right'
  step(7, 16600)
  step(7, 16900)
  expect(wake.mock.calls.at(-1)).toEqual([HOST, 'S0'])
  step(4, 17000)
  expect(wake.mock.calls.at(-1)).toEqual([HOST, 'S1'])
  expect(s.buffer.consume(undefined, 17000).at(-1)).toContain('离开')
  expect(w.log.entries.map((e) => e.type)).toEqual(['start'])
})
it('邻近家具变化区分普通与正在互动，旁观远处落座、门口、天气只进缓冲；换房清除旧感知', () => {
  const w = createWorld(presets, 'sunny'),
    u = w.actor(HOST),
    wake = vi.fn()
  Object.assign(u, { mapId: 'study_room', x: 8, y: 5 })
  const s = new PerceptionSensor(w, id, wake)
  w.onObjectUse = (who, target) => {
    if (who === id) s.using(target)
  }
  w.log.onEntry = (e) => s.event(e, false)
  const toggle = { type: 'interact', action: 'toggle', target: 'obj_study_lamp' } as const
  w.execute(HOST, toggle)
  expect(wake.mock.calls).toEqual([[HOST, 'S1']])
  s.consume()
  Object.assign(w.actor(id), { x: 8, y: 3 })
  w.execute(id, toggle)
  expect(s.consume()).toEqual([])
  w.execute(HOST, { type: 'weather', weather: 'rainy' })
  Object.assign(w.actor(peer), { mapId: 'study_room', x: 7, y: 4 })
  w.execute(peer, toggle)
  expect(wake.mock.calls.at(-1)).toEqual([peer, 'S0'])
  expect(s.consume()).toEqual([expect.stringContaining('雨'), expect.stringContaining('台灯')])
  Object.assign(u, { x: 3, y: 9 })
  s.tick() // 先完成角色进出邻域，再单独观察远处落座。
  s.consume()
  wake.mockClear()
  w.execute(HOST, { type: 'interact', action: 'sit', target: 'obj_study_cushion' })
  expect(s.consume()).toEqual([expect.stringContaining('坐在')])
  w.execute(HOST, { type: 'interact', action: 'stand_up', target: 'obj_study_cushion' })
  s.tick()
  Object.assign(u, { x: 18, y: 7 })
  s.tick()
  expect(s.consume()).toContainEqual(expect.stringContaining('门口'))
  expect(wake).not.toHaveBeenCalled()
  w.execute(HOST, { type: 'weather', weather: 'cloudy' })
  Object.assign(w.actor(id), { mapId: 'bedroom', x: 8, y: 10 })
  expect(s.consume()).toEqual([])
})

describe('在线感知与工具桥', () => {
  const SQL = initSQL()
  let root: string, save: Save, rt: AgentRuntime, now: number, turns: Turn[]
  const tick = (ms = 50) => {
    now += ms
    save.world.tick()
    rt.tick()
  }
  const call = (name: string, args = {}) => turns.at(-1)!.invoke('world_' + name, args)
  beforeEach(async () => {
    now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    root = mkdtempSync(join(tmpdir(), 'aw-perception-'))
    const store = new Store(await SQL, root, () => new Uint8Array())
    save = store.open({ name: '感知', members: [id, peer] })
    Object.assign(save.world.actor(HOST), { mapId: 'study_room', x: 4, y: 7, facing: 'right' })
    turns = []
    rt = new AgentRuntime(save, store, root, {
      bind: async () => {},
      run: (turn) =>
        new Promise((_, reject) => {
          turns.push(turn)
          turn.signal.addEventListener('abort', () => reject(turn.signal.reason), { once: true })
        }),
    })
    await rt.control({ op: 'online', id })
  })
  afterEach(() => {
    rt.dispose()
    save.close()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })
  it.each([
    ['area', '区域发言'],
    ['private', '收到私聊'],
    ['broadcast', '全屋广播'],
  ] as const)('对话唤醒 %s 只预览摘要与感知计数，正文从消息通道读取', async (scope, label) => {
    const w = save.world,
      body = '可以了：自己随便转转吧'
    w.actor(HOST).x = 6
    w.send(HOST, scope, body, scope === 'private' ? id : undefined, true)
    save.persist()
    tick(2100)
    const prompt = turns[0].prompt
    expect(prompt).toContain('唤醒原因：' + label + '（优先级')
    expect(prompt).toContain('触发内容预览：["收到 用户 的新消息"]')
    expect(prompt).toContain('新增 用户 的 1 条对话')
    expect(prompt).not.toContain(body)
    expect(await call('read_messages')).toMatchObject([{ content: body }])
  })
  it('合并唤醒时同人发言只预览一次，计数累加并保留环境感知', () => {
    const w = save.world
    w.actor(HOST).x = 6
    w.send(HOST, 'area', '橘子在茶几上')
    w.execute(HOST, { type: 'weather', weather: 'rainy' })
    w.send(HOST, 'private', '一会来喝茶', id)
    save.persist()
    tick(2100)
    const prompt = turns[0].prompt
    expect(prompt).not.toMatch(/橘子在茶几上|一会来喝茶/)
    expect(prompt.match(/收到 用户 的新消息/g)).toHaveLength(1)
    expect(prompt).toContain('新增 用户 的 2 条对话')
    expect(prompt).toMatch(/实时感知：.*雨/)
  })
  it('接收赠礼能在本轮中断消息监听，且不会再排一轮重复唤醒', async () => {
    const w = save.world
    await rt.control({ op: 'wake', id })
    const wait = call('listen_messages')
    w.actor(HOST).x = 8
    w.inventory.add(HOST, 'item_latte')
    w.execute(HOST, { type: 'interact', action: 'give_item', target: id, item_id: 'item_latte' })
    save.persist()
    const result = await wait
    expect(result).toMatchObject({
      status: 'interrupted',
      events: [{ type: 'give_item', interaction_role: 'passive' }],
    })
    expect(result).not.toHaveProperty('_perception')
    expect(rt.scheduler.slot(id).pending).toBeUndefined()
  })
  it('真实停步触发信封，感知不进历史；仅合并可见发言计数，数组与字符串保留未消费条目', async () => {
    const w = save.world
    w.actor(HOST).x = 7
    tick()
    expect(turns).toHaveLength(0)
    tick(250)
    expect(turns).toHaveLength(1)
    expect(turns[0].prompt).toMatch(/- 实时感知：.*身旁停下/)
    expect(await call('get_status')).not.toHaveProperty('_perception')
    w.send(HOST, 'private', '私密内容', id)
    w.send(peer, 'area', '别屋说话')
    w.send(id, 'area', '自言自语')
    w.send(HOST, 'area', '门边的风铃')
    save.persist()
    expect(await call('get_status')).toMatchObject({ _perception: ['新增 用户 的 2 条对话'] })
    expect(await call('get_status')).not.toHaveProperty('_perception')
    w.send(HOST, 'private', '读过就别再计数', id)
    w.execute(HOST, { type: 'weather', weather: 'rainy' })
    save.persist()
    for (const name of ['read_mailbox', 'read_messages', 'get_status']) {
      const result = await call(name, name === 'get_status' ? { target_id: 'nearby' } : {})
      expect(Array.isArray(result)).toBe(true)
      expect(result).not.toHaveProperty('_perception')
    }
    expect(typeof (await call('read_guide'))).toBe('string')
    expect(await call('get_status')).toMatchObject({
      _perception: [expect.stringContaining('雨声')],
    })
    expect(await call('get_status')).not.toHaveProperty('_perception')
    await rt.control({ op: 'stop', id })
    const file = readFileSync(join(root, 'saves', save.id, 'world.sqlite'))
    expect(file.includes('身旁停下')).toBe(false)
    expect(file.includes('_perception')).toBe(false)
  })
  it('无事件的观察也能建立短时互动关系，别人切换电视后按 S0 唤醒', async () => {
    const w = save.world
    Object.assign(w.actor(id), { mapId: 'living_room', x: 18, y: 2 })
    Object.assign(w.actor(HOST), { mapId: 'living_room', x: 19, y: 2 })
    tick()
    const target = 'obj_living_tv'
    const before = w.state.eventSeq
    w.execute(id, { type: 'interact', action: 'inspect_fx', target })
    expect(w.state.eventSeq).toBe(before)
    w.execute(HOST, { type: 'interact', action: 'toggle', target })
    save.persist()
    tick()
    expect(turns).toHaveLength(1)
    expect(turns[0].prompt).toMatch(/优先级 P0/)
    expect(turns[0].prompt).toMatch(/实时感知：.*电视/)
  })
  it('禁互聊、离线和重上线不补发旧感知；拍拍只按原投递唤醒一次', async () => {
    const w = save.world
    await rt.control({ op: 'playerOnly', value: true })
    Object.assign(w.actor(peer), { mapId: 'study_room', x: 8, y: 7, facing: 'right' })
    w.send(peer, 'area', '不要投递')
    save.persist()
    tick()
    tick(3000)
    expect(turns).toHaveLength(0)
    await rt.control({ op: 'offline', id })
    w.execute(HOST, { type: 'weather', weather: 'cloudy' })
    save.persist()
    await rt.control({ op: 'online', id })
    w.actor(HOST).x = 10
    w.execute(HOST, { type: 'interact', target: id, action: 'poke' })
    save.persist()
    tick()
    expect(turns[0].prompt).toContain('合并 1 条')
    expect(turns[0].prompt).toMatch(/实时感知：.*拍了拍/)
    expect(turns[0].prompt.split('实时感知：')[1]).not.toMatch(/多云|不要投递/)
    expect(rt.scheduler.slot(id).pending).toBeUndefined()
  })
  it('专注返回不复读人物、物件、关键事件与对话，仅补未在差量体现的瞬时贴身感知', async () => {
    const w = save.world,
      u = w.actor(HOST)
    await rt.control({ op: 'enterFocus', id, reason: '等消息' })
    const first = call('focus_wait')
    u.x = 8
    tick()
    tick(300)
    w.execute(HOST, { type: 'interact', target: id, action: 'poke' })
    w.send(HOST, 'area', '发言')
    save.persist()
    expect(await first).not.toHaveProperty('_perception')
    tick(16000)
    const second = call('focus_wait')
    u.x = 4
    tick()
    u.x = 8
    tick()
    tick(300)
    w.send(HOST, 'private', '继续', id)
    save.persist()
    expect(await second).toMatchObject({
      status: 'event',
      _perception: [expect.stringContaining('身旁停下')],
    })
  })
})
