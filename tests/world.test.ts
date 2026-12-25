import { describe, expect, it } from 'vitest'
import { presets, rooms, spawns } from '../src/assets/home'
import { HOST, type Action, type Zone } from '../src/shared/model'
import { createWorld, type WorldCore } from '../src/core/world'
import { distance, exitAt, floor, grid, route } from '../src/core/world/path'

const star = 'ai_gemini',
  whale = 'ai_deepseek'
const home = () => createWorld(presets, 'sunny')
function advance(g: WorldCore, ticks = 300) {
  for (let i = 0; i < ticks; i++) g.tick()
}
function go(g: WorldCore, mapId: Zone, x: number, y: number, id = HOST) {
  g.execute(id, { type: 'goto', mapId, x, y })
  advance(g)
}
function use(g: WorldCore, action: Action, target: string, text?: string, id = HOST) {
  return g.execute(id, { type: 'interact', action, target, text })
}
describe('地图、碰撞与跨区', () => {
  it('按指定位置生成全部住户', () => {
    const g = home()
    expect(presets).toHaveLength(4)
    expect(presets[3]).toMatchObject({
      id: 'ai_qwen',
      name: '千问',
      skinId: 'ai_qwen',
      spawn: 'kitchen_dining',
      adapter: 'external_api',
      provider: 'qwen',
      skills: ['social', 'memory_keeper', 'living_autonomy'],
    })
    expect(floor('kitchen_dining', spawns.ai_qwen)).toBe(true)
    expect(g.state.actors.map((a) => [a.mapId, a.x, a.y])).toEqual([
      ['living_room', 11, 10],
      ['study_room', 9, 7],
      ['living_room', 7, 8],
      ['courtyard', 12, 9],
      ['kitchen_dining', 12, 8],
    ])
  })
  it('A* 绕开沙发和茶几，不借道无关出口', () => {
    const a = home().actor(HOST)
    const path = route(a, { mapId: 'living_room', x: 9, y: 4 })
    for (const [i, p] of path.entries()) {
      expect(distance(p, path[i - 1] ?? a)).toBe(1)
      expect(floor(p.mapId, p)).toBe(true)
    }
    expect(path.at(-1)).toMatchObject({ x: 9, y: 4 })
    expect(() => route(a, { mapId: 'living_room', x: 9, y: 6 })).toThrow()
  })
  it.each(Object.keys(rooms) as Zone[])('%s 的每个门洞都精确落在指定位置及朝向', (zone) => {
    for (const gate of rooms[zone].exits) {
      const g = home()
      g.execute(HOST, { type: 'travel', mapId: zone })
      go(g, zone, gate.x, gate.y)
      expect(g.actor(HOST)).toMatchObject({ ...gate.to, facing: gate.face })
    }
  })
  it('非玩家也可以跨越两道门；全程留在可走格', () => {
    const g = home(),
      a = g.actor(whale)
    g.execute(whale, { type: 'goto', mapId: 'courtyard', x: 13, y: 12 })
    for (let i = 0; i < 300; i++) {
      g.tick()
      expect(floor(a.mapId, grid(a))).toBe(true)
    }
    expect(a).toMatchObject({ mapId: 'courtyard', x: 13, y: 12 })
    expect(g.log.entries.filter((e) => e.type === 'move').map((e) => e.mapId)).toEqual([
      'living_room',
      'courtyard',
    ])
  })
  it('键盘移动受墙体阻拦，并能沿墙滑动', () => {
    const g = home(),
      a = g.actor(HOST)
    go(g, 'living_room', 1, 4)
    g.execute(HOST, { type: 'walk', x: -1, y: 1 })
    advance(g, 8)
    expect(grid(a)).toEqual({ x: 1, y: 5 })
    expect(exitAt(a.mapId, grid(a))).toBeUndefined()
  })
})
describe('互动与时间线', () => {
  it('远程交互被拦截，走近后能留言、阅读、切换壁炉', () => {
    const g = home(),
      board = 'obj_living_board'
    expect(() => use(g, 'read', board)).toThrow()
    g.execute(HOST, { type: 'approach', target: board })
    advance(g)
    use(g, 'write_note', board, '今晚在庭院集合')
    expect(use(g, 'read', board).text).toContain('今晚在庭院集合')
    go(g, 'living_room', 11, 2)
    use(g, 'toggle', 'obj_living_fireplace')
    expect(g.snapshot(HOST).lights.obj_living_fireplace).toBe(false)
    expect(g.log.entries.map((e) => e.type)).toEqual(['start', 'write_note', 'read', 'toggle'])
  })
  it('三人独立落座，第四人不能挤占，起身释放座位', () => {
    const g = home(),
      sofa = 'obj_living_sofa'
    go(g, 'living_room', 9, 7)
    use(g, 'sit', sofa)
    go(g, 'living_room', 10, 7, star)
    use(g, 'sit', sofa, undefined, star)
    expect(g.actor(HOST).x).not.toBe(g.actor(star).x)
    go(g, 'living_room', 9, 7, whale)
    use(g, 'sit', sofa, undefined, whale)
    expect(new Set(Object.values(g.state.objects[sofa].seats!)).size).toBe(3)
    const ink = 'ai_codex'
    go(g, 'living_room', 9, 7, ink)
    expect(() => use(g, 'sit', sofa, undefined, ink)).toThrow('座位已满')
    use(g, 'stand_up', sofa)
    expect(floor('living_room', g.actor(HOST))).toBe(true)
    use(g, 'sit', sofa, undefined, ink)
  })
  it('牵手绕行、穿门，坐下自动松手', () => {
    const g = home(),
      b = g.actor(star),
      a = g.actor(HOST)
    go(g, 'living_room', 7, 9)
    use(g, 'hold_hands', star)
    g.execute(HOST, { type: 'goto', mapId: 'courtyard', x: 18, y: 8 })
    for (let i = 0; i < 180; i++) {
      g.tick()
      expect(a.mapId).toBe(b.mapId)
      expect(floor(b.mapId, grid(b))).toBe(true)
    }
    expect(b.mapId).toBe('courtyard')
    expect(distance(a, b)).toBeLessThan(1.45)
    expect(distance(a, b)).toBeGreaterThan(0.5)
    use(g, 'sit', 'obj_yard_bench')
    expect(a.partner).toBeUndefined()
    expect(b.following).toBeUndefined()
    expect(g.log.entries.slice(-2).map((e) => e.type)).toEqual(['release_hands', 'sit'])
  })
  it('读取手记、信箱和池塘，观鱼产生事件', () => {
    const g = home()
    go(g, 'study_room', 10, 5)
    expect(use(g, 'read', 'obj_study_guidebook').text).toContain('第三章')
    go(g, 'courtyard', 14, 2)
    expect(use(g, 'read', 'obj_yard_mailbox').text).toContain('家园管理处')
    go(g, 'courtyard', 15, 9)
    expect(use(g, 'read', 'obj_yard_pond').text).toContain('锦鲤')
    use(g, 'observe_fish', 'obj_yard_pond')
    expect(g.log.entries.at(-1)?.type).toBe('observe_fish')
  })
  it('跳跃只播放动作，不占世界书序号或触发投递', () => {
    const g = home()
    g.execute(HOST, { type: 'jump' })
    expect(g.log.mailbox.pending).toHaveLength(0)
    g.execute(HOST, { type: 'weather', weather: 'night_clear' })
    expect(g.snapshot(HOST).actors[0].jump).toBe(10)
    advance(g, 10)
    expect(g.snapshot(HOST).actors[0].jump).toBe(0)
    expect(g.log.entries.map((e) => [e.seq, e.type])).toEqual([
      [1, 'start'],
      [2, 'weather'],
    ])
  })
  it('分频道固化可见范围、私聊回复且气泡过期，不向第三人透露私信', () => {
    const g = home()
    g.send(HOST, 'area', '下午好')
    g.send(HOST, 'private', '秘密', star)
    expect(g.log.messages).toHaveLength(3)
    expect(g.log.messages[0].visibleTo).toEqual([star, HOST])
    expect(g.log.messages[2].sender).toBe(star)
    expect(g.log.entries.at(-2)?.summary).not.toContain('秘密')
    g.execute(HOST, { type: 'summon', target: whale })
    expect(g.snapshot(whale).actors.every((a) => !a.bubble)).toBe(true)
    g.send(star, 'broadcast', '晚安')
    expect(new Set(g.log.messages.at(-1)?.visibleTo)).toEqual(new Set([HOST, ...presets.map((t) => t.id)]))
    expect(g.snapshot(HOST).banner).toContain('晚安')
    advance(g)
    expect(g.snapshot(HOST).actors.every((a) => !a.bubble)).toBe(true)
    expect(g.snapshot(HOST).banner).toBeUndefined()
  })
})

describe('五区十字家园', () => {
  it('四个分区经客厅互通，所有门口与落点可行走，任意两房至多跨两道门', () => {
    const expected = { left: 'study_room', right: 'kitchen_dining', up: 'bedroom', down: 'courtyard' }
    expect(Object.keys(rooms).sort()).toEqual(['living_room', ...Object.values(expected)].sort())
    for (const [mapId, r] of Object.entries(rooms)) {
      expect(floor(mapId, r.entry)).toBe(true)
      expect(r.exits).toHaveLength(mapId === 'living_room' ? 8 : 2)
      for (const e of r.exits) {
        expect(e.to.mapId).toBe(mapId === 'living_room' ? expected[e.face] : 'living_room')
        expect(
          floor(mapId, {
            x: Math.max(1, Math.min(r.width - 2, e.x)),
            y: Math.max(1, Math.min(r.height - 2, e.y)),
          }),
        ).toBe(true)
        expect(floor(e.to.mapId, e.to)).toBe(true)
      }
      for (const [to, room] of Object.entries(rooms)) {
        if (to === mapId) continue
        const target = { mapId: to, ...room.entry }
        const path = route({ mapId, ...r.entry }, target)
        expect(path.at(-1)).toEqual(target)
        const hops = path
          .filter((step) => exitAt(step.mapId, step))
          .map((step) => exitAt(step.mapId, step)!.to.mapId)
        expect(hops).toEqual([mapId, to].includes('living_room') ? [to] : ['living_room', to])
      }
    }
  })
  it('68 件物品唯一且不越界，只有书桌允许叠放，座位、文本和十一件开关物配置齐全', () => {
    const props = Object.values(rooms).flatMap((r) => r.props)
    expect(props).toHaveLength(68)
    expect(new Set(props.map((p) => p.id)).size).toBe(68)
    expect(props.filter((p) => p.actions.includes('toggle'))).toHaveLength(11)
    for (const r of Object.values(rooms)) {
      const cells = new Map<string, string>()
      for (const p of r.props) {
        expect(p.x >= 1 && p.y >= 1 && p.x + p.w < r.width && p.y + p.h < r.height, p.id).toBe(true)
        for (let x = p.x; x < p.x + p.w; x++)
          for (let y = p.y; y < p.y + p.h; y++) {
            const k = x + ',' + y
            if (cells.has(k)) {
              expect(cells.get(k)).toBe('obj_study_desk')
              expect(['obj_study_lamp', 'obj_study_guidebook', 'obj_study_computer']).toContain(p.id)
            }
            cells.set(k, p.id)
          }
        if (p.actions.includes('toggle')) {
          expect(p.lightRadius).toBeGreaterThan(0)
          expect(p.lightColor).toMatch(/^#[0-9a-f]{6}$/i)
        }
        if (p.actions.includes('read')) expect(p.text?.length, p.id).toBeGreaterThan(0)
        if (p.actions.includes('inspect_fx')) expect(p.bubbles?.length, p.id).toBeGreaterThan(0)
        if (p.actions.includes('sit')) expect(p.seats?.length, p.id).toBeGreaterThan(0)
        for (const s of p.seats ?? [])
          expect(s.x >= p.x && s.x < p.x + p.w && s.y >= p.y && s.y < p.y + p.h).toBe(true)
      }
    }
    expect(Object.fromEntries(props.map((p) => [p.id, p.seats?.length]))).toMatchObject({
      obj_living_sofa: 3,
      obj_study_cushion: 2,
      obj_yard_picnic: 3,
      obj_yard_swing: 2,
      obj_bed_main: 2,
    })
  })
  it('伞桶和大橡树跟随天气，餐厨灶台可熄火、卧室可写手账', () => {
    const g = home()
    g.execute(HOST, { type: 'weather', weather: 'rainy' })
    go(g, 'living_room', 8, 12)
    expect(use(g, 'inspect_fx', 'obj_living_coat_rack').text).toContain('伞')
    go(g, 'courtyard', 4, 9)
    expect(use(g, 'inspect_fx', 'obj_yard_tree').text).toContain('雨')
    g.execute(HOST, { type: 'weather', weather: 'night_clear' })
    expect(use(g, 'inspect_fx', 'obj_yard_tree').text).toMatch(/银河|流星/)
    go(g, 'kitchen_dining', 7, 2)
    use(g, 'toggle', 'obj_kitchen_stove')
    expect(use(g, 'inspect_fx', 'obj_kitchen_stove').text).toContain('熄')
    go(g, 'bedroom', 13, 9)
    use(g, 'write_note', 'obj_bed_diary_desk', '今晚看见了流星')
    expect(use(g, 'read', 'obj_bed_diary_desk').text).toContain('今晚看见了流星')
  })
})
