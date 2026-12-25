import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  lstatSync,
  realpathSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join, relative, isAbsolute, sep } from 'node:path'
import { crc32 } from 'node:zlib'
import { open as openZip, type Entry } from 'yauzl'
import { identifier, manifest, relativePath, type ModInfo } from '../shared/mods'
import { WorldRegistry, type Pack } from '../core/world/registry'

const mime: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
}
const type = (file: string) => mime[extname(file).toLowerCase()]
const MB = 1024 * 1024
const inside = (root: string, file: string) => {
  const rel = relative(root, file)
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
function checked(root: string, rel: string, dir = false) {
  if (!relativePath.safeParse(rel).success) throw Error('资源路径无效：' + rel)
  let path = root
  for (const part of rel.split('/')) {
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw Error('资源中禁止符号链接或联接点')
  }
  const actual = realpathSync.native(path)
  const stat = lstatSync(actual)
  if (!inside(root, actual) || !(dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1))
    throw Error('资源越界或类型不允许')
  if (!dir && stat.size > (type(rel) === 'application/json' ? 2 : 64) * MB)
    throw Error('资源文件过大：' + rel)
  return actual
}
function read(root: string, file: string) {
  if (!type(file)) throw Error('禁止读取此类型的文件')
  return readFileSync(checked(root, file))
}
function json(root: string, file: string) {
  try {
    return JSON.parse(
      read(root, file)
        .toString('utf8')
        .replace(/^\uFEFF/, ''),
    )
  } catch (e) {
    throw Error(file + ' 读取失败：' + (e instanceof Error ? e.message : '无效 JSON'))
  }
}
function budget() {
  let count = 0,
    bytes = 0
  const names = new Set<string>()
  return (file: string, size: number) => {
    if (++count > 4096 || size < 0 || size > 64 * MB || (bytes += size) > 512 * MB)
      throw Error('资源包过大（最多 4096 项、单文件 64 MB、总计 512 MB）')
    if (!relativePath.safeParse(file).success || file.split('/').length > 16)
      throw Error('非法包内路径：' + file)
    if (names.has(file.toLowerCase())) throw Error('重名资源：' + file)
    names.add(file.toLowerCase())
  }
}
function allowed(file: string) {
  if (!type(file) && !/\.(txt|md)$/i.test(file) && !/(^|\/)license$/i.test(file))
    throw Error('资源包仅允许静态素材：' + file)
}
function copyFolder(src: string, dest: string) {
  const root = realpathSync.native(src)
  if (inside(root, dest)) throw Error('请直接选择包含 mod.json 的资源包目录')
  const check = budget()
  function visit(prefix: string) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const file = prefix + entry.name
      if (entry.isSymbolicLink()) throw Error('禁止导入符号链接')
      if (entry.isDirectory()) {
        check(file, 0)
        checked(root, file, true)
        visit(file + '/')
      } else {
        allowed(file)
        const path = checked(root, file)
        check(file, lstatSync(path).size)
        const out = join(dest, file)
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, readFileSync(path), { flag: 'wx' })
      }
    }
  }
  visit('')
}
function extractZip(src: string, dest: string) {
  const check = budget()
  return new Promise<void>((resolve, reject) => {
    openZip(src, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? Error('无效 ZIP'))
      const fail = (e: unknown) => {
        zip.close()
        reject(e)
      }
      zip.on('error', fail)
      zip.once('end', () => resolve())
      async function extract(entry: Entry) {
        const file = entry.fileName.replace(/\/$/, '')
        check(file, entry.uncompressedSize)
        const kind = (entry.externalFileAttributes >>> 16) & 0xf000
        if ((kind && kind !== 0x8000 && kind !== 0x4000) || entry.isEncrypted())
          throw Error('禁止特殊文件、链接或加密条目')
        if (entry.fileName.endsWith('/')) return
        allowed(file)
        const stream = await new Promise<NodeJS.ReadableStream>((ok, no) =>
          zip.openReadStream(entry, (e, data) => (e ? no(e) : ok(data!))),
        )
        let n = 0,
          crc = 0
        const chunks: Buffer[] = []
        for await (const chunk of stream) {
          const b = Buffer.from(chunk)
          if ((n += b.length) > entry.uncompressedSize) throw Error('ZIP 解压长度异常')
          crc = crc32(b, crc)
          chunks.push(b)
        }
        if (n !== entry.uncompressedSize || crc !== entry.crc32) throw Error('ZIP 内容损坏：' + file)
        const out = join(dest, file)
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, Buffer.concat(chunks), { flag: 'wx' })
      }
      zip.on('entry', (entry: Entry) => void extract(entry).then(() => zip.readEntry(), fail))
      zip.readEntry()
    })
  })
}
type InstallOptions = {
  zip?: boolean
  replace?: boolean
  confirmReplace?: (id: string, name: string) => Promise<boolean>
}
export class ModManager {
  registry = new WorldRegistry()
  info: ModInfo[] = []
  private active = new Map<string, string>()
  private revision = 0
  private importing = false
  readonly root: string
  constructor(
    path: string,
    private enabled: (id: string) => boolean,
    private persist: (id: string, on: boolean) => void,
  ) {
    mkdirSync(path, { recursive: true })
    if (lstatSync(path).isSymbolicLink()) throw Error('mods 根目录不能是链接')
    this.root = realpathSync.native(path)
    this.reload()
  }
  private guard() {
    if (lstatSync(this.root).isSymbolicLink() || realpathSync.native(this.root) !== this.root)
      throw Error('mods 目录已改变')
  }
  private pack(folder: string): Pack {
    const parsed = manifest.safeParse(json(folder, 'mod.json'))
    if (!parsed.success)
      throw Error(
        'mod.json：' +
          parsed.error.issues
            .slice(0, 4)
            .map((i) => i.path.join('.') + ' ' + i.message)
            .join('；'),
      )
    const m = parsed.data
    relativePath.parse(m.id)
    const asset = (file: string) => {
      if (!type(file)?.startsWith('image/')) throw Error('非白名单图片：' + file)
      checked(folder, file)
      return (
        'aw-mod://' +
        m.id.toLowerCase() +
        '.mod/' +
        file.split('/').map(encodeURIComponent).join('/') +
        '?v=' +
        this.revision
      )
    }
    return {
      manifest: m,
      read: (file) => json(folder, file),
      asset,
      optional: (file) => {
        relativePath.parse(file)
        return existsSync(join(folder, file)) ? asset(file) : undefined
      },
    }
  }
  reload() {
    this.guard()
    const registry = new WorldRegistry()
    this.active.clear()
    this.info = []
    this.revision++
    for (const id of readdirSync(this.root).sort()) {
      if (!identifier.safeParse(id).success) continue
      const info: ModInfo = { id, enabled: this.enabled(id), warnings: [] }
      try {
        const dir = checked(this.root, id, true)
        if (!existsSync(join(dir, 'mod.json'))) continue
        this.info.push(info)
        const pack = this.pack(dir),
          m = pack.manifest
        if (m.id !== id) throw Error('目录名与 mod.json 的 id 不一致')
        info.manifest = m
        if ((!m.sourceUrl && !m.credits.length) || m.credits.some((c) => !c.source?.trim()))
          info.warnings.push('来源未完整登记，请在分发前核验授权。')
        if (info.enabled) {
          if (this.active.has(id.toLowerCase())) throw Error('包 ID 大小写冲突')
          info.warnings.push(...registry.apply(pack))
          this.active.set(id.toLowerCase(), id)
        }
      } catch (e) {
        info.error = e instanceof Error ? e.message : '资源包校验失败'
      }
    }
    this.registry = registry
  }
  private replace(folder: string, pack: Pack) {
    const id = pack.manifest.id
    const target = checked(this.root, id, true)
    if (!this.info.some((m) => m.id === id) || this.pack(target).manifest.id !== id)
      throw Error('目标不是已安装的同名资源包')
    // Replay in load order, substituting the candidate rather than merging its duplicate IDs.
    const preview = new WorldRegistry()
    for (const item of this.info) {
      if (item.id === id) preview.apply(pack)
      else if (item.enabled && !item.error) preview.apply(this.pack(checked(this.root, item.id, true)))
    }
    const enabled = this.enabled(id)
    const previous = [...this.active.values()]
    const backup = mkdtempSync(join(this.root, '.backup-'))
    const old = join(backup, id)
    try {
      renameSync(target, old)
      let swapped = false
      try {
        renameSync(folder, target)
        swapped = true
        this.reload()
        const current = this.info.find((m) => m.id === id)
        if (
          !current ||
          current.error ||
          enabled !== current.enabled ||
          previous.some((key) => !this.active.has(key.toLowerCase()))
        )
          throw Error(current?.error ?? '资源包重载失败')
      } catch (error) {
        // Keep the backup outside .import-* even if the filesystem refuses restoration.
        if (swapped) renameSync(checked(this.root, id, true), folder)
        renameSync(old, target)
        this.reload()
        throw error
      }
    } catch (error) {
      if (existsSync(old)) throw Error('恢复失败，原包已保留在：' + old)
      throw error
    } finally {
      if (!existsSync(old)) this.removeTemporary(backup)
    }
    this.removeTemporary(backup)
  }
  private removeTemporary(path: string) {
    this.guard()
    const rel = relative(this.root, path)
    if (!/^\.(import|backup)-[a-zA-Z0-9]+$/.test(rel)) throw Error('临时目录无效')
    if (existsSync(path)) rmSync(checked(this.root, rel, true), { recursive: true, force: true })
  }
  async install(src: string, options: boolean | InstallOptions = {}) {
    const { zip, replace, confirmReplace } = typeof options === 'boolean' ? { zip: options } : options
    if (this.importing) throw Error('正在导入其他资源包')
    this.guard()
    const staging = mkdtempSync(join(this.root, '.import-'))
    this.importing = true
    try {
      if (zip) await extractZip(src, staging)
      else copyFolder(src, staging)
      const entries = readdirSync(staging)
      const folder =
        !existsSync(join(staging, 'mod.json')) && entries.length === 1
          ? checked(staging, entries[0], true)
          : staging
      const pack = this.pack(folder),
        id = pack.manifest.id
      this.guard()
      if (existsSync(join(this.root, id))) {
        if (!replace) {
          if (!confirmReplace) throw Error('已安装同名资源包：' + id)
          if (!(await confirmReplace(id, pack.manifest.name))) return id
        }
        this.guard()
        this.replace(folder, pack)
        return id
      }
      const preview = new WorldRegistry()
      preview.rooms = this.registry.rooms
      preview.skins = this.registry.skins
      preview.itemRegistry = this.registry.itemRegistry
      preview.apply(pack)
      this.guard()
      renameSync(folder, join(this.root, id))
      this.persist(id, true)
      this.reload()
      return id
    } finally {
      this.importing = false
      this.removeTemporary(staging)
    }
  }
  change(id: string, op: 'enable' | 'disable' | 'delete') {
    this.guard()
    if (!this.info.some((m) => m.id === id)) throw Error('找不到资源包')
    const dir = checked(this.root, identifier.parse(id), true)
    if (op === 'delete') {
      checked(dir, 'mod.json')
      rmSync(dir, { recursive: true })
    }
    this.persist(id, op === 'enable')
    this.reload()
  }
  // Never evaluate pack content. Re-check the real path even for already-loaded packages.
  serve(url: string) {
    this.guard()
    const match = /^aw-mod:\/\/([a-zA-Z0-9_-]+)(?:\.mod)?\/([^?#]+)(?:\?v=\d+)?$/.exec(url)
    const id = match && this.active.get(match[1].toLowerCase())
    if (!id || !match) throw Error('资源包未启用')
    if (/%(?:2f|5c|00)/i.test(match[2])) throw Error('非法路径')
    const path = decodeURIComponent(match[2])
    return { data: read(checked(this.root, id, true), path), mime: type(path) }
  }
}
