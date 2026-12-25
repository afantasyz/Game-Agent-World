import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { maxCharacters, maxImageBytes, type Picture } from '../shared/furniture'
import { textSize } from '../core/world/folder'

const extensions = new Map<string, Picture['mime']>([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
])
const generated = /^easel_\d{13}\.(png|jpe?g|webp)$/
const isLocal = (path: string) => isAbsolute(path) && !/^[/\\]{2}/.test(path)
// Windows TEMP and file dialogs can use 8.3 aliases. Permit expansion of an
// existing short name, but not a junction or symlink anywhere along the path.
function samePath(path: string) {
  const actual = realpathSync.native(path)
  if (!isLocal(actual)) return false
  if (relative(path, actual) === '') return true
  if (process.platform !== 'win32' || !/~\d/.test(path)) return false
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir))
    if (lstatSync(dir).isSymbolicLink()) return false
  return true
}

function directory(path: string) {
  const stat = lstatSync(path)
  if (!isLocal(path) || stat.isSymbolicLink() || !stat.isDirectory() || !samePath(path))
    throw Error('文件夹路径异常，请使用普通本机目录')
}

function regular(path: string) {
  if (!isLocal(path) || /[:\\/]|\0/.test(basename(path))) throw Error('请选择普通本机文件')
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !samePath(path))
    throw Error('请选择普通文件，不支持链接')
  return stat
}

// Bound the allocation before reading. Check the opened handle too, rather than
// following a file swapped between the path check and open.
function readBounded(path: string, max: number, error: string) {
  const before = regular(path)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino)
      throw Error('文件已更换，请重新选择')
    if (stat.size > max) throw Error(error)
    const bytes = Buffer.alloc(stat.size)
    for (let i = 0; i < bytes.length;) {
      const n = readSync(fd, bytes, i, bytes.length - i, i)
      if (!n) throw Error('文件已变化，请重试')
      i += n
    }
    if (fstatSync(fd).size !== stat.size) throw Error('文件已变化，请重试')
    return bytes
  } finally {
    closeSync(fd)
  }
}

// Read raster dimensions before handing compressed bytes to the browser decoder.
function dimensions(b: Buffer, mime: Picture['mime']): [number, number] | undefined {
  if (b.length < 24) return
  if (mime === 'image/png') {
    if (
      b.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      b.subarray(-12).toString('hex') === '0000000049454e44ae426082'
    )
      return [b.readUInt32BE(16), b.readUInt32BE(20)]
  } else if (mime === 'image/webp') {
    if (
      b.toString('latin1', 0, 4) !== 'RIFF' ||
      b.toString('latin1', 8, 12) !== 'WEBP' ||
      b.readUInt32LE(4) + 8 !== b.length ||
      b.readUInt32LE(16) > b.length - 20
    )
      return
    const kind = b.toString('latin1', 12, 16)
    if (kind === 'VP8L' && b[20] === 0x2f && b.length >= 25) {
      const bits = b.readUInt32LE(21)
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]
    }
    if (b.length < 30) return
    if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1]
    if (kind === 'VP8 ' && b.readUIntBE(23, 3) === 0x9d012a)
      return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]
  } else if (b.readUIntBE(0, 3) === 0xffd8ff && b.lastIndexOf(Buffer.from([0xff, 0xd9])) > 2) {
    // JPEG SOF markers, skipping APP/EXIF, tables and padding.
    for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
      while (b[i] === 0xff) i++
      if (i + 8 >= b.length) return
      const code = b[i++]
      const length = b.readUInt16BE(i)
      if (length < 2 || i + length > b.length || code === 0xda) return
      if (length >= 8 && code >= 0xc0 && code <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(code))
        return [b.readUInt16BE(i + 5), b.readUInt16BE(i + 3)]
      i += length
    }
  }
}

export function checkPicture({ bytes, mime }: Picture) {
  if (bytes.byteLength > maxImageBytes) throw Error('图片大小上限为 8 MB')
  const size = dimensions(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), mime)
  if (!size?.[0] || !size[1]) throw Error('图片损坏或文件头与扩展名不符')
  if (size[0] * size[1] > 33554432 || Math.max(...size) > 16384) throw Error('图片分辨率过高，请缩小后再上传')
}

export function readPicture(path: string): Picture {
  const mime = extensions.get(extname(path).toLowerCase())
  if (!mime) throw Error('请选择 PNG、JPEG 或 WebP 图片')
  const picture = { bytes: readBounded(path, maxImageBytes, '图片大小上限为 8 MB'), mime }
  checkPicture(picture)
  return picture
}

// The renderer can only commit a main-process selection, not a path.
export class Portraits {
  private selection?: { id: string; ticket: string; picture: Picture }
  constructor(private root: string) {}
  select(id: string, path: string) {
    const picture = readPicture(path)
    const ticket = randomUUID()
    this.selection = { id, ticket, picture }
    return { ticket, picture }
  }
  private path(file: string, create = false) {
    if (!/^portrait_[a-f0-9-]{36}\.(png|jpg|webp)$/.test(file)) throw Error('立绘标识无效')
    directory(this.root)
    const dir = join(realpathSync.native(this.root), 'portraits')
    if (create && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 })
    directory(dir)
    return join(dir, file)
  }
  put(id: string, ticket: string) {
    const draft = this.selection
    if (!draft || draft.id !== id || draft.ticket !== ticket) throw Error('立绘已失效，请重新选择')
    checkPicture(draft.picture)
    const { bytes, mime } = draft.picture
    const file = 'portrait_' + randomUUID() + '.' + (mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1])
    writeFileSync(this.path(file, true), bytes, { flag: 'wx', mode: 0o600, flush: true })
    return file
  }
  clearSelection() {
    this.selection = undefined
  }
  read(file: string) {
    return readPicture(this.path(file))
  }
  discard(file: string) {
    try {
      const path = this.path(file)
      regular(path)
      unlinkSync(path)
    } catch {
      /* A deleted or moved portrait never blocks saving a template. */
    }
  }
}

export class Uploads {
  constructor(private readonly saveDir: string) {}
  private path(file: string, create = false) {
    if (!generated.test(file)) throw Error('画作标识无效')
    directory(this.saveDir)
    const dir = join(realpathSync.native(this.saveDir), 'uploads')
    if (create && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 })
    directory(dir)
    return join(dir, file)
  }
  read(file: string) {
    return readPicture(this.path(file))
  }
  put(image: Picture, revision = Date.now()) {
    checkPicture(image)
    const ext = image.mime === 'image/jpeg' ? 'jpg' : image.mime === 'image/png' ? 'png' : 'webp'
    const file = 'easel_' + revision + '.' + ext
    writeFileSync(this.path(file, true), image.bytes, { flag: 'wx', mode: 0o600, flush: true })
    return file
  }
  discard(file: string) {
    try {
      const path = this.path(file)
      regular(path)
      unlinkSync(path)
    } catch {
      // A missing, replaced, or locked upload must never block a return to default.
    }
  }
}

function textFile(path: string) {
  if (
    !isLocal(path) ||
    !/\.(txt|md)$/i.test(path) ||
    /[:\\/]|^(con|prn|aux|nul|com\d|lpt\d)\./i.test(basename(path))
  )
    throw Error('请使用本机 .txt 或 .md 文本文件')
}
export function importText(path: string) {
  textFile(path)
  const bytes = readBounded(path, maxCharacters * 4 + 3, '正文最多 8,000 字')
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw Error('请先将文件保存为 UTF-8 文本')
  }
  textSize(content)
  const ext = extname(path)
  return { filename: basename(path, ext) + ext.toLowerCase(), content }
}

// This destination comes only from Electron's save dialog, never from a tool.
export function exportText(path: string, content: string) {
  textFile(path)
  textSize(content)
  directory(dirname(path))
  if (lstatSync(path, { throwIfNoEntry: false })) regular(path)
  const temp = join(dirname(path), '.star-isle-' + randomUUID() + '.tmp')
  writeFileSync(temp, content, { flag: 'wx', mode: 0o600, flush: true })
  try {
    renameSync(temp, path)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}
