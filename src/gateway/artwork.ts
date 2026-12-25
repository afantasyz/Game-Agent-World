import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { EASEL, maxImageBytes, type Picture } from '../shared/furniture'
import { picture } from '../shared/mods'
import type { Save } from '../storage'
import { checkPicture, readPicture } from '../storage/uploads'
import { localDirectory, workspace, writeArtwork } from './workspace'

// Only the explicitly shared drop folder is visible through a game tool.
// Custom working directories can be shared across saves, so namespace them.
function allowed(name: string) {
  return (
    name.length <= 100 &&
    name === name.trim() &&
    !name.startsWith('.') &&
    !name.includes('/') &&
    picture.safeParse(name).success
  )
}

export function artworkInbox(root: string, saveId: string, cwd = '', custom = false) {
  if (!/^[\da-f-]{36}$/.test(saveId)) throw Error('存档标识异常')
  const base = cwd || workspace(root, saveId)
  if (localDirectory(base) !== base) throw Error('工作目录已更换')
  const dir = join(base, cwd && custom ? '.agent-world-inbox-' + saveId : 'artwork')
  if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 })
  if (lstatSync(dir).isSymbolicLink() || localDirectory(dir) !== dir) throw Error('投画目录异常')
  return dir
}

// One pool per running save, never a workspace file or a model-visible path.
// Only a deliberate write_note may publish an image to the shared easel.
export class ArtworkDrafts {
  private images = new Map<string, { owner: string; picture: Picture }>()
  clear(owner?: string) {
    for (const [file, item] of this.images) if (!owner || item.owner === owner) this.images.delete(file)
  }
  files(owner: string) {
    return [...this.images]
      .filter(([, item]) => item.owner === owner)
      .map(([file]) => file)
      .reverse()
  }
  add(owner: string, picture: Picture) {
    checkPicture(picture)
    const ext = picture.mime === 'image/jpeg' ? 'jpg' : picture.mime.slice(6)
    const name = 'mcp-' + randomUUID().slice(0, 13) + '.' + ext
    this.images.set(name, { owner, picture })
    for (const file of this.files(owner).slice(4)) this.images.delete(file)
    let total = 0
    for (const [file, item] of [...this.images].reverse()) {
      total += item.picture.bytes.length
      if (total > 4 * maxImageBytes) this.images.delete(file)
    }
    return name
  }
  get(owner: string, name: string) {
    const item = this.images.get(name)
    return item?.owner === owner ? item.picture : undefined
  }
}

export function agentArtwork(
  save: Save,
  root: string,
  cwd: string,
  custom: boolean,
  drafts?: { pool: ArtworkDrafts; owner: string },
) {
  const inbox = () => artworkInbox(root, save.id, cwd, custom)
  return {
    inspect() {
      let image_path: string | undefined
      const file = save.world.state.objects[EASEL].artwork?.file
      if (cwd && file) {
        try {
          image_path = writeArtwork(cwd, save.id, save.uploads.read(file))
        } catch {
          // Keep the metadata available if the file or workspace is unavailable.
        }
      }
      const staged = drafts?.pool.files(drafts.owner) ?? []
      const info = {
        ...(image_path ? { image_path } : {}),
        ...(!cwd
          ? {
              upload_hint:
                '从 upload_files 精确复制一个文件名作为 text，标题、说明可另起行。直接调用 world_interact，不放入计划。列表为空时请先用 MCP 返回图片数据或请玩家放入共享投画目录。',
            }
          : {}),
      }
      try {
        const dir = inbox()
        const upload_files = readdirSync(dir, { withFileTypes: true })
          .filter((f) => f.isFile() && allowed(f.name))
          .slice(0, 16)
          .map((f) => f.name)
        return {
          ...info,
          ...(cwd ? { upload_dir: dir } : {}),
          upload_files: [...new Set([...staged, ...upload_files])].slice(0, 16),
        }
      } catch {
        return { ...info, upload_files: staged, upload_error: '共享投画目录不可用' }
      }
    },
    pick(name: string) {
      if (!allowed(name))
        throw Error(
          '请先 read 画架，直接 write_note，text 首行只填 upload_files 里的 PNG、JPEG 或 WebP 文件名，不填路径或网址',
        )
      const staged = drafts?.pool.get(drafts.owner, name)
      if (staged) return staged
      try {
        return readPicture(join(inbox(), name))
      } catch (e) {
        // Never return an OS error containing an absolute path to an API agent.
        if (e instanceof Error && !('code' in e)) throw e
        throw Error('未找到可读图片，先 read 并复制 upload_files 里的完整文件名；MCP 需返回实际图片而非链接')
      }
    },
  }
}
