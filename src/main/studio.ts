import { randomUUID } from 'node:crypto'
import { COMPUTER, EASEL, type Picture, type StudioReply } from '../shared/furniture'
import { studioRequest } from '../shared/commands'
import { HOST } from '../shared/model'
import type { Save } from '../storage'
import { exportText, importText, readPicture } from '../storage/uploads'

type Dialogs = {
  openInbox?: () => Promise<void>
  pick: (kind: 'image' | 'text') => Promise<string | undefined>
  destination: (name: string) => Promise<string | undefined>
}

// One instance per open save. The UI can refer to a selection only by a
// single-use ticket; it never sends file paths or bytes back to the main process.
export class Studio {
  private selection?: { ticket: string; picture: Picture }
  private choosing = false
  constructor(
    private save: Save,
    private current: () => boolean,
    private dialogs: Dialogs,
  ) {}

  private check(target: typeof EASEL | typeof COMPUTER) {
    if (!this.current()) throw Error('家园已切换，请重新打开')
    this.save.world.requireFurniture(target)
  }

  async handle(raw: unknown): Promise<StudioReply> {
    const result = studioRequest.safeParse(raw)
    if (!result.success) throw Error(result.error.issues[0]?.message ?? '请检查文件名或输入内容')
    const c = result.data
    if (c.op === 'cancel') {
      // Decoding may have failed, or the player may have left the room.
      if (this.selection?.ticket === c.ticket) this.selection = undefined
      return {}
    }
    const { world, uploads } = this.save
    const art = world.state.objects[EASEL].artwork
    if (c.op === 'image') {
      // The miniature is visible across the study, but only for the current painting.
      if (
        !this.current() ||
        world.actor(HOST).mapId !== 'study_room' ||
        !art?.file ||
        art.updatedAt !== c.revision
      )
        throw Error('画作已切换')
      try {
        return { picture: uploads.read(art.file), painting: world.painting() }
      } catch {
        throw Error('画作文件缺失或损坏，请重新上传或恢复默认画作')
      }
    }

    if (c.op === 'open_inbox') {
      this.check(EASEL)
      if (!this.dialogs.openInbox) throw Error('投画目录不可用')
      await this.dialogs.openInbox()
      return {}
    }
    const target = c.op === 'pick' || c.op === 'hang' || c.op === 'reset' ? EASEL : COMPUTER
    this.check(target)
    if (this.choosing) throw Error('请先完成文件选择')
    if (c.op === 'pick' || c.op === 'import' || c.op === 'export') {
      this.choosing = true
      try {
        if (c.op === 'export') {
          world.folder.read(c.filename, c.expected)
          const dest = await this.dialogs.destination(c.filename)
          if (!dest) return {}
          this.check(COMPUTER)
          exportText(dest, world.folder.read(c.filename, c.expected).content)
          return { exported: true }
        }
        const path = await this.dialogs.pick(c.op === 'pick' ? 'image' : 'text')
        if (!path) return {}
        this.check(target)
        if (c.op === 'import') return { draft: importText(path) }
        const picture = readPicture(path)
        this.selection = { ticket: randomUUID(), picture }
        return this.selection
      } finally {
        this.choosing = false
      }
    }
    if (c.op === 'hang' || c.op === 'reset') {
      if (c.op === 'hang' && c.ticket && this.selection?.ticket !== c.ticket)
        throw Error('所选图片已失效，请重新选择')
      const painting = this.save.hangArtwork(
        HOST,
        c.op === 'hang'
          ? { picture: c.ticket ? this.selection?.picture : undefined, title: c.title, caption: c.caption }
          : undefined,
        c.expected,
      )
      this.selection = undefined
      return { painting }
    }
    if (c.op === 'save' || c.op === 'delete') {
      const files = world.editDocument(c.filename, c.expected, c.op === 'save' ? c.content : undefined)
      this.save.persist()
      return { files }
    }
    return { files: world.folder.list() }
  }
}
