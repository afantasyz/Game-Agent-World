import { readings } from '../../assets/text'
import {
  filenameHint,
  filenamePattern,
  maxCharacters,
  maxFiles,
  type FileInfo,
  type SharedText,
} from '../../shared/furniture'

function checkName(name: string) {
  if (!filenamePattern.test(name)) throw Error(filenameHint)
}

export function textSize(content: string) {
  if (content.length > 2 * maxCharacters) throw Error('正文最多 8,000 字')
  if (/[\0\uD800-\uDFFF]/u.test(content)) throw Error('请使用有效的纯文本')
  const size = Array.from(content).length
  if (size > maxCharacters) throw Error('正文最多 8,000 字')
  return size
}

function info({ filename, size, author, updated_at }: SharedText): FileInfo {
  return { filename, size, author, updated_at }
}

// Virtual names are map keys only. No operating-system paths or IO in the simulation.
export class SharedFolder {
  private documents = new Map<string, SharedText>()
  readonly dirty = new Set<string>()
  revision = 0

  constructor() {
    this.save('readme.txt', readings.study_computer[0], 'system', null)
  }

  restore(files: Omit<SharedText, 'size'>[]) {
    if (files.length > maxFiles) throw Error('共享文件夹超过 32 份')
    this.documents.clear() // An intentionally empty folder must stay empty.
    for (const f of files) {
      checkName(f.filename)
      this.documents.set(f.filename, { ...f, size: textSize(f.content) })
      this.revision = Math.max(this.revision, f.updated_at)
    }
    this.dirty.clear()
  }
  *changes() {
    for (const filename of this.dirty) yield { filename, file: this.documents.get(filename) }
  }
  list() {
    return [...this.documents.values()].map(info).sort((a, b) => b.updated_at - a.updated_at)
  }
  read(name: string, expected?: number) {
    checkName(name)
    const file = this.documents.get(name)
    if (!file) throw Error('找不到这份文件，请刷新目录')
    if (expected !== undefined && file.updated_at !== expected) throw Error('文件已被修改，请重新打开')
    return { ...file }
  }
  private change(name: string) {
    this.dirty.add(name)
    this.revision = Math.max(Date.now(), this.revision + 1)
    return this.revision
  }
  delete(name: string, expected: number) {
    this.read(name, expected)
    this.documents.delete(name)
    this.change(name)
  }
  save(name: string, content: string, author: string, expected: number | null) {
    checkName(name)
    const previous = this.documents.get(name)
    if ((previous?.updated_at ?? null) !== expected)
      throw Error('文件已被修改或同名文件已存在，请重新打开或另存为新文件')
    if (!previous && this.documents.size >= maxFiles) throw Error('共享文件夹已满（32 份）')
    const size = textSize(content)
    const file = { filename: name, content, author, size, updated_at: this.change(name) }
    this.documents.set(name, file)
    return info(file)
  }

  // The pinned world_interact.text can carry 300 characters per call.
  writeNote(text: string, author: string) {
    const newline = text.indexOf('\n')
    const single = newline < 0
    const head = single ? 'notes.txt' : text.slice(0, newline).replace(/\r$/, '')
    const append = head.startsWith('+')
    const name = append ? head.slice(1) : head
    checkName(name)
    const previous = this.documents.get(name)
    if (append && !previous) throw Error('请先用文件名和正文新建文件，再续写')
    const body = single ? text : text.slice(newline + 1)
    const prefix = single && previous?.content ? previous.content + '\n' : append ? previous!.content : ''
    return this.save(name, prefix + body, author, previous?.updated_at ?? null)
  }
}
