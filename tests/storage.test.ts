import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect } from 'vitest'
import initSQL from 'sql.js'
import { defaults, presets, etiquette } from '../src/assets/home'
import { HOST } from '../src/shared/model'
import { Store } from '../src/storage'

it('重开独立 SQLite 文件可恢复模板、设置、Skill、物体和两类序号', async () => {
  const SQL = await initSQL()
  const root = mkdtempSync(join(tmpdir(), 'world-unit-'))
  const store = () => new Store(SQL, root, () => new Uint8Array([1, 2, 3]))
  try {
    const db = store()
    db.change({ type: 'settings', data: { ...defaults, prompt: '全局规则' } })
    db.change({ type: 'skill', data: { ...etiquette, enabled: false } })
    db.change({ type: 'template', data: { ...presets[0], name: '鲸鲸' }, key: 'FAKE-KEY-ONLY-FOR-UNIT' })
    expect(readFileSync(join(root, 'global.sqlite')).includes('FAKE-KEY-ONLY-FOR-UNIT')).toBe(false)
    const s = db.open({ name: '原型', members: [presets[0].id] })
    const g = s.world
    g.execute(HOST, { type: 'approach', target: 'obj_living_board' })
    for (let i = 0; i < 100; i++) g.tick()
    g.execute(HOST, { type: 'interact', target: 'obj_living_board', action: 'write_note', text: '嗨' })
    g.send(HOST, 'private', '你好', presets[0].id)
    s.close()
    const next = store()
    const lib = next.library()
    expect(lib.templates[0]).toMatchObject({ name: '鲸鲸', hasKey: true })
    expect(lib.settings.prompt).toBe('全局规则')
    expect(lib.skills[0].enabled).toBe(false)
    expect(lib.saves[0].members[0].name).toBe('鲸鲸')
    const again = next.open({ id: lib.saves[0].id })
    expect(again.world.state.objects.obj_living_board.notes?.[0]).toContain('嗨')
    expect(again.logs({ kind: 'book', filter: 'write_note' })).toHaveLength(1)
    again.world.send(HOST, 'broadcast', '开饭啦')
    again.persist()
    expect(again.logs({ kind: 'messages' }).map((m) => m.seq)).toEqual([3, 2, 1])
    expect(again.logs({ kind: 'book', filter: 'task' })).toHaveLength(3)
    expect(again.logs({ kind: 'book' }).map((row) => row.seq)).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
    again.close()
    next.change({ type: 'deleteSave', id: lib.saves[0].id })
    expect(next.library().saves).toHaveLength(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('仅含旧三房的 SQLite 恢复住户、座位、留言与关闭状态，被新家具遮住的住户留在原房', async () => {
  const SQL = await initSQL()
  const root = mkdtempSync(join(tmpdir(), 'world-legacy-'))
  try {
    const store = new Store(SQL, root, () => new Uint8Array())
    const save = store.open({ name: '旧三房', members: presets.slice(0, 3).map((p) => p.id) })
    const { world, id } = save
    Object.assign(world.actor(HOST), { x: 9, y: 6, seat: 'obj_living_sofa' })
    Object.assign(world.actor('ai_deepseek'), { x: 2, y: 5 })
    world.state.objects.obj_living_board.notes = ['旧留言']
    world.state.objects.obj_living_fireplace.on = false
    world.state.objects.obj_study_lamp.on = false
    save.close()
    const path = join(root, 'saves', id, 'world.sqlite')
    const db = new SQL.Database(readFileSync(path))
    const original = [
      'living_sofa',
      'living_board',
      'living_fireplace',
      'living_table',
      'living_plant_w',
      'living_plant_e',
      'living_stool',
      'study_desk',
      'study_chair',
      'study_guidebook',
      'study_lamp',
      'study_bookshelf',
      'study_cushion',
      'yard_tree',
      'yard_bench',
      'yard_mailbox',
      'yard_pond',
      'yard_flowers_w',
      'yard_flowers_e',
    ].map((k) => 'obj_' + k)
    db.run(
      'DELETE FROM object_states WHERE object_id NOT IN (' + original.map(() => '?').join(',') + ')',
      original,
    )
    expect(db.exec('SELECT count(*) FROM object_states')[0].values[0][0]).toBe(original.length)
    writeFileSync(path, db.export())
    db.close()
    const next = store.open({ id })
    const { objects } = next.world.state
    expect(Object.keys(objects)).toHaveLength(68)
    expect(objects).toMatchObject({
      obj_living_board: { notes: ['旧留言'] },
      obj_living_fireplace: { on: false },
      obj_study_lamp: { on: false },
      obj_living_sofa: { seats: { [HOST]: '9,6' } },
      obj_kitchen_stove: { on: true },
      obj_bed_diary_desk: { notes: [] },
    })
    expect(next.world.actor(HOST)).toMatchObject({
      mapId: 'living_room',
      seat: 'obj_living_sofa',
      x: 9,
      y: 6,
    })
    expect(next.world.actor('ai_codex')).toMatchObject({ mapId: 'courtyard', x: 12, y: 9 })
    const whale = next.world.actor('ai_deepseek')
    expect(whale.mapId).toBe('study_room')
    expect(Math.hypot(whale.x - 2, whale.y - 5)).toBe(1)
    next.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
