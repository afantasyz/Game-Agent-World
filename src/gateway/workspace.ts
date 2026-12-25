import {
  mkdirSync,
  realpathSync,
  statSync,
  lstatSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
  chmodSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Picture } from '../shared/furniture'
export function localDirectory(path: string) {
  if (!isAbsolute(path) || /^[/\\]{2}/.test(path)) throw Error('请填写已存在的本机绝对目录')
  let resolved: string
  try {
    resolved = realpathSync.native(path)
    if (/^[/\\]{2}/.test(resolved) || !statSync(resolved).isDirectory()) throw Error()
  } catch {
    throw Error('工作目录不存在或不是本机目录')
  }
  return resolved
}
export function workspace(root: string, saveId: string, custom?: string) {
  if (custom) return localDirectory(custom)
  if (!/^[\da-f-]{36}$/.test(saveId)) throw Error('存档标识异常')
  let dir = localDirectory(root)
  for (const part of ['saves', saveId, 'workspace']) {
    dir = join(dir, part)
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir)
    if (lstatSync(dir).isSymbolicLink() || localDirectory(dir) !== dir) throw Error('工作目录异常')
  }
  return dir
}
export function writeShot(cwd: string, bytes: Uint8Array, saveId?: string) {
  if (
    bytes.length > 8 * 1024 * 1024 ||
    !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    throw Error('截图格式错误')
  if (saveId && !/^[\da-f-]{36}$/.test(saveId)) throw Error('存档标识异常')
  return writePreview(cwd, '.agent-world-shots' + (saveId ? '-' + saveId : ''), 'shot', 'png', bytes)
}
export function writePortrait(cwd: string, saveId: string, { bytes, mime }: Picture) {
  if (!/^[\da-f-]{36}$/.test(saveId)) throw Error('存档标识异常')
  return writePreview(
    cwd,
    '.agent-world-portraits-' + saveId,
    'portrait',
    mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1],
    bytes,
  )
}
export function writeArtwork(cwd: string, saveId: string, { bytes, mime }: Picture) {
  if (!/^[\da-f-]{36}$/.test(saveId)) throw Error('存档标识异常')
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp'
  return writePreview(cwd, '.agent-world-art-' + saveId, 'easel', ext, bytes)
}
function writePreview(
  cwd: string,
  folder: string,
  prefix: 'shot' | 'easel' | 'portrait',
  ext: string,
  bytes: Uint8Array,
) {
  if (localDirectory(cwd) !== cwd) throw Error('工作目录已更换')
  const dir = join(cwd, folder)
  mkdirSync(dir, { recursive: true })
  if (lstatSync(dir).isSymbolicLink() || realpathSync.native(dir) !== dir) throw Error('预览目录异常')
  const file = join(dir, prefix + '-' + Date.now() + '-' + process.hrtime.bigint() + '.' + ext)
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o400 })
  chmodSync(file, 0o400)
  const pattern = new RegExp('^' + prefix + '-\\d{13}-\\d+\\.(png|jpg|webp)$')
  const owned = readdirSync(dir, { withFileTypes: true }).filter((x) => x.isFile() && pattern.test(x.name))
  for (const f of owned
    .map((x) => x.name)
    .sort()
    .reverse()
    .slice(10)) {
    const path = join(dir, f)
    const entry = lstatSync(path)
    if (!entry.isFile() || entry.nlink !== 1) continue
    if (process.platform === 'win32') chmodSync(path, 0o600)
    unlinkSync(path)
  }
  return file
}
