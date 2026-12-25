import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import initSQL, { type SqlJsStatic } from 'sql.js'
import { presets } from '../src/assets/home'
import { Store, type Save } from '../src/storage'
import { readPicture, importText, exportText } from '../src/storage/uploads'
import { SharedFolder } from '../src/core/world/folder'
import { GameToolExecutor } from '../src/core/tools'
import { AgentRuntime } from '../src/gateway/runtime'
import { imagePort, visionData } from '../src/gateway/images'
import { McpTools } from '../src/gateway/mcp/client'
import type { AgentAdapter } from '../src/gateway'
import { workspace, writeArtwork } from '../src/gateway/workspace'
import { Studio } from '../src/main/studio'
import { COMPUTER, EASEL, FRIDGE, maxImageBytes } from '../src/shared/furniture'
import { HOST } from '../src/shared/model'

const id = presets[0].id
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
let SQL: SqlJsStatic,
  root: string,
  store: Store,
  save: Save,
  studio: Studio,
  active: boolean,
  source: string | undefined,
  destination: string | undefined
const tool = () => new GameToolExecutor(save, id, new AbortController().signal, 100)
function near(target: string, who: string = HOST) {
  const mapId = target === FRIDGE ? 'kitchen_dining' : 'study_room'
  const prop = save.world.rooms[mapId].props.find((p) => p.id === target)!
  Object.assign(save.world.actor(who), { mapId, x: prop.x, y: prop.y + 1 })
}
const directory = () => join(root, 'saves', save.id)
const dbPath = () => join(directory(), 'world.sqlite')
const reload = () => {
  save.close()
  save = store.open({ id: save.id })
  setup()
}
function setup() {
  active = true
  const current = save
  studio = new Studio(current, () => active && current === save, {
    pick: async () => source,
    destination: async () => destination,
  })
}
async function hang() {
  near(EASEL)
  source = join(root, '原画.png')
  writeFileSync(source, png)
  const { ticket } = await studio.handle({ op: 'pick' })
  return studio.handle({ op: 'hang', ticket, title: '初雪', caption: '今天大家都在。' })
}
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'island-furniture-'))
  store = new Store(SQL, root, () => new Uint8Array())
  save = store.open({ name: '书房', members: presets.map((p) => p.id) })
  source = destination = undefined
  setup()
})
afterEach(() => {
  save.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('v6 缺表旧档只补一次欢迎文件；删除最后一份后重开也保持空目录，原背包、冰箱和其他存档独立', () => {
  save.world.inventory.add(HOST, 'item_latte', 2)
  near(FRIDGE)
  save.world.execute(HOST, { type: 'interact', target: FRIDGE, action: 'place_item', item_id: 'item_latte' })
  save.close()
  const db = new SQL.Database(readFileSync(dbPath()))
  db.run('DROP TABLE shared_text_files; DROP TABLE character_encyclopedia; PRAGMA user_version=6;')
  expect(db.exec('PRAGMA user_version')[0].values).toEqual([[6]])
  db.run("INSERT INTO object_states VALUES('obj_yard_windchime','{}'),('obj_yard_telescope','{}')")
  db.run("DELETE FROM object_states WHERE object_id IN ('obj_yard_veg_2','obj_yard_lantern_sw')")
  writeFileSync(dbPath(), db.export())
  db.close()
  save = store.open({ id: save.id })
  const w = save.world
  expect(w.inventory.count(HOST, 'item_latte')).toBe(1)
  expect(w.state.objects[FRIDGE].storage).toEqual([{ slot: 0, itemId: 'item_latte', count: 1 }])
  expect(w.state.objects.obj_yard_veg_2.stock).toEqual({ item_strawberry: 2 })
  expect(w.state.objects.obj_yard_lantern_sw.on).toBe(true)
  expect(w.folder.list()).toMatchObject([{ filename: 'readme.txt', author: 'system' }])
  w.folder.delete('readme.txt', w.folder.read('readme.txt').updated_at)
  reload()
  expect(save.world.folder.list()).toEqual([])
  const upgraded = new SQL.Database(readFileSync(dbPath()))
  expect(upgraded.exec('PRAGMA user_version')[0].values).toEqual([[7]])
  upgraded.close()
  const separate = store.open({ name: '邻居', members: [] })
  expect(separate.world.folder.list()).toHaveLength(1)
  expect(separate.world.state.objects[FRIDGE].storage).toEqual([])
  separate.close()
})

it('Agent 冰箱存取：观察与交互均投递格位和空格；跨房计划复用动作，个人状态及其他房间无库存', async () => {
  const x = tool()
  const target_entity_id = FRIDGE
  const b = save.world.inventory
  b.add(id, 'item_cookie', 4)
  expect(JSON.stringify(await x.execute('world_observe_area', {}))).not.toContain('storage_free')
  const planned = x.execute('world_submit_plan', {
    goal: '把饼干留给大家',
    steps: [
      {
        tool: 'world_interact',
        args: { target_entity_id, action: 'place_item', item_id: 'item_cookie', count: 3 },
      },
    ],
  })
  for (let i = 0; i < 800; i++) {
    save.world.tick()
    x.tickPlan()
  }
  expect(await planned).toMatchObject({ status: 'completed', completed_steps: 1 })
  expect(b.count(id, 'item_cookie')).toBe(1)
  const y = tool()
  const expected = {
    id: FRIDGE,
    storage_items: [{ slot: 0, item_id: 'item_cookie', count: 3 }],
    storage_free: 15,
  }
  expect(await y.execute('world_get_status', { target_id: target_entity_id })).toMatchObject(expected)
  expect(await y.execute('world_observe_area', {})).toMatchObject({
    objects: expect.arrayContaining([
      expect.objectContaining({
        ...expected,
        storage_items: [expect.objectContaining(expected.storage_items[0])],
      }),
    ]),
  })
  expect(JSON.stringify(await y.execute('world_get_status', {}))).not.toContain('storage_items')
  await expect(
    y.execute('world_interact', { target_entity_id, action: 'take_item', slot: 0 }),
  ).rejects.toThrow('参数')
  expect(
    await y.execute('world_interact', { target_entity_id, action: 'take_item', count: 3 }),
  ).toMatchObject({ item_id: 'item_cookie', remaining: 4 })
  expect(await y.execute('world_get_status', { target_id: target_entity_id })).toMatchObject({
    storage_free: 16,
  })
  reload()
  expect(save.world.state.objects[FRIDGE].storage).toEqual([])
  expect(save.world.inventory.count(id, 'item_cookie')).toBe(4)
})

it('Agent 目录只列元数据，按名读全文，覆盖与分段续写保留 Markdown 空白；单行便笺独立追加', async () => {
  near(COMPUTER, id)
  near(COMPUTER)
  const x = tool()
  const use = (action: 'read' | 'write_note', text?: string) =>
    x.execute('world_interact', { target_entity_id: COMPUTER, action, text })
  const original = save.world.snapshot(HOST).folderVersion!
  const body = '  # 独有正文\n\n- 明天见  \n'
  expect(await use('write_note', '日程.md\r\n' + body)).toMatchObject({
    saved: { filename: '日程.md', size: body.length, author: id },
  })
  expect(save.world.snapshot(HOST).folderVersion).toBeGreaterThan(original)
  const list = await use('read')
  expect(list).toMatchObject([
    { filename: '日程.md', size: body.length, author: id, updated_at: expect.any(Number) },
    { filename: 'readme.txt' },
  ])
  expect(JSON.stringify(list)).not.toContain('独有正文')
  expect(await use('read', '日程.md')).toMatchObject({ content: body })
  expect(
    JSON.stringify([
      save.world.snapshot(HOST),
      save.logs({ kind: 'book' }),
      await x.execute('world_observe_area', {}),
    ]),
  ).not.toContain('独有正文')
  await use('write_note', '日程.md\n覆盖')
  await use('write_note', '+日程.md\n\n续文  ')
  await use('write_note', '第一条')
  await use('write_note', '第二条')
  await expect(use('write_note', '+未创建.md\n续文')).rejects.toThrow('先')
  await expect(use('write_note', '../x.md\n正文')).rejects.toThrow('文件名')
  await expect(use('read', 'C:\\secret.txt')).rejects.toThrow('文件名')
  await expect(use('write_note', 'x.md\n' + 'x'.repeat(296))).rejects.toThrow('参数')
  await use('write_note', '空.txt\n')
  expect(await use('read', '空.txt')).toMatchObject({ content: '', size: 0 })
  reload()
  expect(save.world.folder.read('日程.md')).toMatchObject({ content: '覆盖\n续文  ', author: id })
  expect(save.world.folder.read('notes.txt').content).toBe('第一条\n第二条')
  expect(save.world.folder.dirty.size).toBe(0)
})

it('32 份、8,000 个 Unicode 字符与虚拟文件名白名单；满夹仍能覆盖，旧版本不得删除或覆盖新内容', () => {
  const f = new SharedFolder()
  for (const name of [
    '',
    'a.docx',
    'sub/a.md',
    '..\\a.txt',
    'x.txt:stream',
    'a b.md',
    'a'.repeat(65) + '.md',
    '.txt',
    'a.HTM',
    'file.md\n',
  ])
    expect(() => f.save(name, '内容', id, null), name).toThrow('文件名')
  for (const text of ['a\0b', '\ud800', '文'.repeat(8001)])
    expect(() => f.save('x.md', text, id, null)).toThrow()
  const name = '一'.repeat(64) + '.md',
    text = '🌱'.repeat(8000)
  const initial = f.save(name, text, id, null)
  expect(initial.size).toBe(8000)
  expect(() => f.writeNote('+' + name + '\n多', id)).toThrow('8,000')
  expect(f.read(name).content).toBe(text)
  for (let i = 0; i < 30; i++) f.save('note-' + i + '.txt', '', id, null)
  expect(f.list()).toHaveLength(32)
  expect(() => f.writeNote('单行留言', id)).toThrow('已满')
  const v = f.save(name, '新版', HOST, initial.updated_at)
  expect(() => f.save(name, '冲突', id, initial.updated_at)).toThrow('修改')
  expect(() => f.delete(name, initial.updated_at)).toThrow('修改')
  f.delete(name, v.updated_at)
  f.writeNote('单行留言', id)
  expect(f.list()).toHaveLength(32)
})

it('玩家保存 8000 字，伙伴可整篇按名读取；超额续写不破坏原稿，正文不进入快照', async () => {
  near(COMPUTER)
  const filename = '日记.txt'
  const content = '🌙星'.repeat(4000)
  await studio.handle({ op: 'save', filename, content, expected: null })
  reload()
  near(COMPUTER, id)
  const x = tool()
  const read = { action: 'read', target_entity_id: COMPUTER, text: filename }
  expect(await x.execute('world_interact', read)).toMatchObject({ size: 8000, author: HOST, content })
  await expect(
    x.execute('world_interact', { ...read, action: 'write_note', text: '+日记.txt\n多' }),
  ).rejects.toThrow('8,000')
  expect(save.world.folder.read(filename).content).toBe(content)
  expect(JSON.stringify(save.world.snapshot(HOST))).not.toContain('🌙星')
})

it('小电脑导入先生成 UTF-8 草稿；确认后写库和导出，编辑与选择路径期间的版本冲突都保留新内容', async () => {
  const filename = '旅行.md'
  source = join(root, '旅行.MD')
  writeFileSync(source, '\ufeff# 出发\n看星星')
  await expect(studio.handle({ op: 'import' })).rejects.toThrow('走近')
  near(COMPUTER)
  await expect(studio.handle({ op: 'import', path: source })).rejects.toThrow()
  const { draft } = await studio.handle({ op: 'import' })
  expect(draft).toEqual({ filename, content: '# 出发\n看星星' })
  expect(save.world.folder.list()).toHaveLength(1)
  const { files } = await studio.handle({ op: 'save', ...draft, expected: null })
  const expected = files![0].updated_at
  expect(files![0]).toMatchObject({ filename, author: HOST, size: 8 })
  destination = join(root, '分享.txt')
  const request = { op: 'export', filename, expected }
  expect(await studio.handle(request)).toEqual({ exported: true })
  expect(readFileSync(destination, 'utf8')).toBe(draft!.content)
  const pending = studio.handle(request)
  save.world.folder.writeNote(filename + '\n新行程', id)
  await expect(pending).rejects.toThrow('修改')
  await expect(studio.handle({ op: 'save', ...draft, expected })).rejects.toThrow('修改')
  await expect(studio.handle({ op: 'delete', filename, expected })).rejects.toThrow('修改')
  expect(save.world.folder.read(filename).content).toBe('新行程')
  expect(readFileSync(destination, 'utf8')).toBe(draft!.content)
  const current = save.world.folder.read(filename)
  await studio.handle({ op: 'delete', filename, expected: current.updated_at })
  reload()
  expect(() => save.world.folder.read(filename)).toThrow('找不到')
})

it('拒绝非文本、伪装扩展名、无效 UTF-8、链接、过长内容和非本机导出，原文件不受影响', () => {
  const f = join(root, 'draft.md')
  writeFileSync(f, Buffer.from([255, 255]))
  expect(() => importText(f)).toThrow('UTF-8')
  writeFileSync(f, 'x\0y')
  expect(() => importText(f)).toThrow('纯文本')
  writeFileSync(f, '长'.repeat(8001))
  expect(() => importText(f)).toThrow('8,000')
  writeFileSync(f, '原文')
  const linked = join(root, 'linked.md')
  linkSync(f, linked)
  expect(() => importText(linked)).toThrow('链接')
  expect(() => exportText(linked, '覆盖')).toThrow('链接')
  expect(() => exportText(join(root, 'file.html'), '内容')).toThrow('文本')
  expect(() => exportText('../escape.md', '内容')).toThrow('本机')
  expect(() => exportText('\\\\server\\share\\x.md', '内容')).toThrow('本机')
  expect(readFileSync(f, 'utf8')).toBe('原文')
  expect(readdirSync(root)).not.toContain('file.html')
})

it('画架先选后挂：只收一次性票据、保存相对标识，退出重开、改说明、换画和恢复默认不影响本机原图', async () => {
  near(EASEL)
  const w = save.world
  expect(w.painting()).toMatchObject({ has_custom_image: false, title: '雨后的庭院' })
  expect(await studio.handle({ op: 'pick' })).toEqual({})
  source = join(root, '生日.png')
  writeFileSync(source, png)
  const discarded = await studio.handle({ op: 'pick' })
  await studio.handle({ op: 'cancel', ticket: discarded.ticket })
  await expect(
    studio.handle({ op: 'hang', ticket: discarded.ticket, title: '旧图', caption: '' }),
  ).rejects.toThrow('失效')
  const { ticket, picture } = await studio.handle({ op: 'pick' })
  expect(picture?.mime).toBe('image/png')
  expect(existsSync(join(directory(), 'uploads'))).toBe(false)
  const hang = { op: 'hang', ticket, title: '  第一幅  ', caption: '水边' }
  await expect(studio.handle({ ...hang, file: source })).rejects.toThrow()
  await expect(studio.handle({ ...hang, title: ' ' })).rejects.toThrow()
  await expect(studio.handle({ ...hang, caption: 'x'.repeat(501) })).rejects.toThrow()
  await expect(studio.handle({ ...hang, ticket: 'invalid' })).rejects.toThrow()
  expect(await studio.handle(hang)).toEqual({
    painting: {
      title: '第一幅',
      caption: '水边',
      has_custom_image: true,
      author: HOST,
      revision: expect.any(Number),
    },
  })
  await expect(studio.handle(hang)).rejects.toThrow('失效')
  const art = w.state.objects[EASEL].artwork!
  expect(art.file).toMatch(/^easel_\d{13}\.png$/)
  const file = join(directory(), 'uploads', art.file!)
  expect(readFileSync(file)).toEqual(png)
  expect(w.snapshot(HOST).artworkVersion).toBe(art.updatedAt)
  expect(JSON.stringify(w.snapshot(HOST))).not.toContain(art.file)
  await expect(studio.handle({ op: 'image', revision: art.updatedAt + 1 })).rejects.toThrow('切换')
  reload()
  expect(save.world.painting()).toMatchObject({ title: '第一幅', caption: '水边' })
  const current = await studio.handle({ op: 'image', revision: art.updatedAt })
  expect(current.picture?.bytes).toEqual(png)
  await studio.handle({ op: 'hang', title: '新标题', caption: '新说明' })
  expect(save.world.state.objects[EASEL].artwork).toMatchObject({ file: art.file, title: '新标题' })
  const next = await studio.handle({ op: 'pick' })
  await studio.handle({ ...hang, ticket: next.ticket })
  expect(existsSync(file)).toBe(false)
  expect(readdirSync(dirname(file))).toHaveLength(1)
  expect(await studio.handle({ op: 'reset' })).toMatchObject({ painting: { has_custom_image: false } })
  expect(readdirSync(dirname(file))).toEqual([])
  expect(readFileSync(source)).toEqual(png)
  reload()
  expect(save.world.state.objects[EASEL].artwork).toBeUndefined()
})

it('主进程校验 PNG/JPEG/WebP 文件头、尺寸和 8 MB 界限；伪装、符号目录和跨存档路径均拒绝', () => {
  const file = join(root, 'file.png')
  writeFileSync(file, png)
  expect(readPicture(file).mime).toBe('image/png')
  const webp = join(root, 'test.webp')
  writeFileSync(webp, Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64'))
  expect(readPicture(webp).mime).toBe('image/webp')
  // Header fixture, not a browser decoder test.
  const jpeg = join(root, 'test.jpeg')
  writeFileSync(jpeg, Buffer.from('ffd8ffe000044142ffc0000b080001000101011100ffda000201ffd9', 'hex'))
  expect(readPicture(jpeg).mime).toBe('image/jpeg')
  writeFileSync(jpeg, png)
  expect(() => readPicture(jpeg)).toThrow('文件头')
  writeFileSync(file, '<svg onload="bad()"/>')
  expect(() => readPicture(file)).toThrow('文件头')
  writeFileSync(file, Buffer.alloc(maxImageBytes + 1))
  expect(() => readPicture(file)).toThrow('8 MB')
  const huge = Buffer.from(png)
  huge.writeUInt32BE(100000, 16)
  writeFileSync(file, huge)
  expect(() => readPicture(file)).toThrow('分辨率')
  expect(() => readPicture(join(root, 'x.gif'))).toThrow('PNG')
  const name = 'easel_1234567890123.png'
  expect(() => save.uploads.put({ bytes: Buffer.from('bad'), mime: 'image/png' })).toThrow('文件头')
  for (const k of ['../' + name, join(root, name), 'x.png', 'easel_1234567890123.txt'])
    expect(() => save.uploads.read(k)).toThrow('标识')
  const elsewhere = join(root, 'elsewhere')
  mkdirSync(elsewhere)
  writeFileSync(join(elsewhere, name), png)
  const dir = join(directory(), 'uploads')
  symlinkSync(elsewhere, dir, 'junction')
  try {
    expect(() => save.uploads.read(name)).toThrow('文件夹')
    expect(() => save.uploads.put({ bytes: png, mime: 'image/png' })).toThrow('文件夹')
    save.uploads.discard(name)
    expect(readFileSync(join(elsewhere, name))).toEqual(png)
  } finally {
    unlinkSync(dir)
  }
})

it('选择器未关闭时防重入；选完后再次核对距离、存档；旧图 IPC 在换房后失效', async () => {
  source = join(root, 'picture.png')
  writeFileSync(source, png)
  await expect(studio.handle({ op: 'pick' })).rejects.toThrow('走近')
  near(EASEL)
  const pending = studio.handle({ op: 'pick' })
  const duplicate = studio.handle({ op: 'pick' })
  near(COMPUTER)
  await expect(duplicate).rejects.toThrow('请先完成')
  await expect(pending).rejects.toThrow('走近')
  near(EASEL)
  const canceled = studio.handle({ op: 'pick' })
  active = false
  await expect(canceled).rejects.toThrow('切换')
  active = true
  await hang()
  const revision = save.world.snapshot(HOST).artworkVersion!
  near(FRIDGE)
  expect(save.world.snapshot(HOST).artworkVersion).toBeUndefined()
  await expect(studio.handle({ op: 'image', revision })).rejects.toThrow('切换')
  near(EASEL)
  save.world.state.objects[EASEL].artwork!.file = '../foreign.png'
  await expect(studio.handle({ op: 'image', revision })).rejects.toThrow('损坏')
  await studio.handle({ op: 'reset' })
  expect(save.world.painting().has_custom_image).toBe(false)
})

it('模拟四适配器：只在本地宿主主动 read 后生成按存档隔离的只读副本；API 仅得元数据', async () => {
  await hang()
  const received = new Map<string, unknown>()
  const adapter: AgentAdapter = {
    bind: async () => {},
    async run(t) {
      const result = await t.invoke('world_interact', { action: 'read', target_entity_id: EASEL })
      received.set(t.sessionId, result)
      return { text: '看过了' }
    },
  }
  const runtime = new AgentRuntime(save, store, root, adapter, undefined, adapter, {
    codex: adapter,
    antigravity_acp: adapter,
  })
  try {
    for (const p of presets.slice(0, 4)) {
      near(EASEL, p.id)
      await runtime.control({ op: 'online', id: p.id })
      await runtime.control({ op: 'wake', id: p.id })
      const session = save.memory.session(p.id).sessionId
      await vi.waitFor(() => expect(received.has(session)).toBe(true))
      const answer = received.get(session) as Record<string, string>
      expect(answer).toMatchObject({ title: '初雪', caption: '今天大家都在。', has_custom_image: true })
      if (p.adapter === 'external_api') {
        expect(answer).toMatchObject({
          available: false,
          reason: expect.stringMatching(/识图/),
          image_tool: 'world_observe_image',
        })
        expect(answer).not.toHaveProperty('image_path')
        expect(JSON.stringify(answer)).not.toContain(root)
      } else {
        const path = answer.image_path
        expect(dirname(path)).toBe(join(workspace(root, save.id), '.agent-world-art-' + save.id))
        expect(basename(path)).toMatch(/^easel-\d+-\d+\.png$/)
        expect(readFileSync(path)).toEqual(png)
        expect(statSync(path).mode & 0o200).toBe(0)
      }
      await runtime.control({ op: 'offline', id: p.id })
    }
  } finally {
    runtime.dispose()
  }
  expect(readdirSync(join(workspace(root, save.id), '.agent-world-art-' + save.id))).toHaveLength(3)
  expect(JSON.stringify(save.logs({ kind: 'book' }))).not.toContain('image_path')
})

it('副本只轮换本存档自产文件，拒绝链接目录；删除存档不清工作区或用户放入的文件', async () => {
  await hang()
  const cwd = workspace(root, save.id)
  const folder = join(cwd, '.agent-world-art-' + save.id)
  const original = join(directory(), 'uploads', save.world.state.objects[EASEL].artwork!.file!)
  const picture = readPicture(original)
  const elsewhere = join(root, 'other')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, folder, 'junction')
  try {
    expect(() => writeArtwork(cwd, save.id, picture)).toThrow('异常')
  } finally {
    unlinkSync(folder)
  }
  for (let i = 0; i < 12; i++) writeArtwork(cwd, save.id, picture)
  expect(readdirSync(folder)).toHaveLength(10)
  const keep = join(folder, 'keep.txt')
  writeFileSync(keep, '请保留')
  writeArtwork(cwd, save.id, picture)
  expect(readdirSync(folder)).toHaveLength(11)
  const id = save.id
  save.close()
  store.change({ type: 'deleteSave', id })
  save = store.open({ name: '新家', members: [] })
  expect(existsSync(original)).toBe(false)
  expect(readFileSync(keep, 'utf8')).toBe('请保留')
})

function importPortrait(index: number) {
  const path = join(root, '私人原图.png')
  writeFileSync(path, png)
  const actor = presets[index]
  const { ticket } = store.portraits.select(actor.id, path)
  store.change({ type: 'template', data: actor, portraitTicket: ticket })
}
it('模板立绘仅接受主进程所选文件：一次性票据绑定角色，替换和清除只操作隔离副本', () => {
  const path = join(root, '私人原图.png')
  writeFileSync(path, png)
  const { ticket, picture } = store.portraits.select(id, path)
  expect(picture.bytes).toEqual(png)
  expect(store.portrait(id)).toBeUndefined()
  expect(() => store.change({ type: 'template', data: presets[1], portraitTicket: ticket })).toThrow('失效')
  store.change({ type: 'template', data: presets[0], portraitTicket: ticket })
  expect(() => store.change({ type: 'template', data: presets[0], portraitTicket: ticket })).toThrow('失效')
  const dir = join(root, 'portraits'),
    old = readdirSync(dir)[0]
  expect(old).toMatch(/^portrait_[-a-f0-9]+\.png$/)
  expect(store.templates()[0].hasPortrait).toBe(true)
  expect(JSON.stringify(store.library())).not.toContain(old)
  expect(store.portrait(id)?.bytes).toEqual(png)
  expect(new Store(SQL, root, () => new Uint8Array()).portrait(id)?.bytes).toEqual(png)
  importPortrait(0)
  expect(readdirSync(dir)).not.toContain(old)
  expect(readdirSync(dir)).toHaveLength(1)
  store.change({ type: 'template', data: presets[0], portraitTicket: null })
  expect(store.portrait(id)).toBeUndefined()
  expect(readdirSync(dir)).toEqual([])
  expect(readFileSync(path)).toEqual(png)
  importPortrait(1)
  store.change({ type: 'deleteTemplate', id: presets[1].id })
  expect(readdirSync(dir)).toEqual([])
  const large = Buffer.from(png)
  large.writeUInt32BE(50000, 16)
  for (const bytes of [large, Buffer.alloc(maxImageBytes + 1), Buffer.from('<svg/>')]) {
    writeFileSync(path, bytes)
    expect(() => store.portraits.select(id, path)).toThrow()
  }
  expect(() => store.portraits.read('../私人原图.png')).toThrow()
})
it.each([0, 1, 2])(
  '本机角色 %i：默认 self、同房角色、未设置立绘；异房和未知对象同一错误且无位置',
  async (index) => {
    const t = presets[index],
      peer = presets[(index + 1) % 3]
    importPortrait(index)
    importPortrait((index + 1) % 3)
    const cwd = workspace(root, save.id)
    const signal = new AbortController().signal
    const x = new GameToolExecutor(
      save,
      t.id,
      signal,
      20,
      imagePort(save, store, t.id, t, cwd, signal, new McpTools()),
    )
    const view = (target_id?: string) =>
      x.execute('world_observe_image', { source: 'portrait', target_id }) as Promise<{ path: string }>
    const self = await view()
    expect(self).toMatchObject({ available: true, source: 'portrait' })
    expect(dirname(self.path)).toBe(join(cwd, '.agent-world-portraits-' + save.id))
    expect(statSync(self.path).mode & 0o200).toBe(0)
    expect(readFileSync(self.path)).toEqual(png)
    const absent = await view(peer.id)
    expect(absent).toEqual(await view('unknown'))
    expect(absent).toMatchObject({ available: false, reason: expect.stringContaining('同房') })
    expect(JSON.stringify(absent)).not.toMatch(/room|courtyard|map_id|\.png|星辉|墨青|小鲸/)
    near(EASEL, t.id)
    near(EASEL, peer.id)
    near(EASEL, HOST)
    expect(readFileSync((await view(peer.id)).path)).toEqual(png)
    expect(await view(HOST)).toMatchObject({ available: false, reason: expect.stringMatching(/还没有设置/) })
    expect(readdirSync(dirname(self.path))).toHaveLength(2)
  },
)
it('读图限制：书房原图、同房截图、切图竞态、禁用视觉和失效识图 MCP 均按实际能力返回', async () => {
  await hang()
  importPortrait(0)
  near(EASEL, id)
  const cwd = workspace(root, save.id)
  const signal = new AbortController().signal
  const screen = vi.fn(async () => png)
  const local = imagePort(save, store, id, presets[0], cwd, signal, new McpTools(), screen)
  const image = await local.read({ source: 'easel' })
  expect(image).toMatchObject({ available: true, source: 'easel', summary: '初雪' })
  expect(readFileSync(image.path!)).toEqual(png)
  expect(image.path).not.toContain('uploads')
  expect(await local.read({ source: 'screenshot', scope: 'full_room' })).toMatchObject({
    available: true,
    path: expect.stringMatching(/shot-.*\.png/),
  })
  expect(screen).toHaveBeenCalledWith({ zone: 'study_room', scope: 'full_room' })
  screen.mockImplementationOnce(async () => {
    near(FRIDGE)
    return png
  })
  expect(await local.read({ source: 'screenshot' })).toMatchObject({ available: false })
  expect(await local.read({ source: 'screenshot' })).toMatchObject({ available: false })
  expect(screen).toHaveBeenCalledTimes(2)
  near(FRIDGE, id)
  expect(await local.read({ source: 'easel' })).toMatchObject({ available: false })
  near(EASEL, id)
  near(EASEL)
  for (const vision of [undefined, 'mcp:missing', 'native']) {
    const t = { ...presets[3], vision }
    const api = imagePort(save, store, id, t, '', signal, new McpTools(), screen)
    for (const source of ['screenshot', 'easel', 'portrait'] as const) {
      const out = await api.read({ source })
      expect(out).not.toHaveProperty('path')
      expect(JSON.stringify(out)).not.toMatch(/iVBOR|\.png|portraits|uploads/)
      if (vision === 'native') {
        expect(out.available).toBe(true)
        expect(visionData(out)).toBe('data:image/png;base64,' + png.toString('base64'))
      } else {
        expect(out).toMatchObject({ available: false, reason: expect.stringMatching(/识图/) })
        expect(visionData(out)).toBeUndefined()
      }
    }
  }
  expect(screen).toHaveBeenCalledTimes(3)
})
