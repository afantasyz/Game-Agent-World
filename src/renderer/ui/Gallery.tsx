import { useEffect, useRef, useState } from 'react'
import { FolderOpen, ImagePlus, Pencil, RotateCcw, Save, ZoomIn, ZoomOut } from 'lucide-react'
import { EASEL, defaultPaintingTitle, type Painting } from '../../shared/furniture'
import { readings } from '../../assets/text'
import { rooms } from '../game/catalog'
import { decodePicture } from '../game/easel'
import { furniture } from '../game/roomArt'
import { message } from '../errors'
import { Dialog } from './Commands'
import { useEditor, type FurnitureProps } from './Furniture'

type Display = { image?: HTMLImageElement; error?: string; version?: number; painting?: Painting }

// Share one decoded image between the room and the viewer. Only a revision
// number travels at 20 Hz. Revoke the blob on replacement, room exit or leave.
export function usePainting(version?: number): Display {
  const [display, set] = useState<Display>({})
  useEffect(() => {
    if (version === undefined) {
      set({})
      return
    }
    let live = true,
      image: HTMLImageElement | undefined
    window.agentWorld
      .studio({ op: 'image', revision: version })
      .then(async ({ picture, painting }) => {
        if (!live || !picture) return
        try {
          image = await decodePicture(picture)
          if (live) set({ version, image, painting })
          else URL.revokeObjectURL(image.src)
        } catch (e) {
          if (live) set({ version, painting, error: message(e) })
        }
      })
      .catch((e) => {
        if (live) set({ version, error: message(e) })
      })
    return () => {
      live = false
      if (image) URL.revokeObjectURL(image.src)
    }
  }, [version])
  return display.version === version ? display : {}
}

function DefaultPainting() {
  const prop = rooms.study_room.props.find((p) => p.id === EASEL)!
  const [failed, fail] = useState(false)
  const fallback = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (fallback.current) fallback.current.getContext('2d')!.drawImage(furniture(prop), 0, 0)
  }, [failed, prop])
  return prop.texture && !failed ? (
    <img alt="默认水彩画" src={prop.texture} onError={() => fail(true)} />
  ) : (
    <canvas ref={fallback} width={64} height={64} aria-label="默认水彩画" />
  )
}

type Draft = {
  title: string
  caption: string
  expected: number | null
  upload?: { image: HTMLImageElement; ticket: string }
}
function cancel(ticket: string) {
  // Closing a save also drops its selection, even if the IPC has already stopped.
  void window.agentWorld.studio({ op: 'cancel', ticket }).catch(() => {})
}
export function Gallery({
  s,
  close,
  send,
  display,
  painting,
}: FurnitureProps & { display: Display; painting: Painting }) {
  const [art, setArt] = useState(painting)
  const [draft, edit] = useState<Draft>()
  const [zoomed, zoom] = useState(false)
  const near = s.near.find((t) => t.id === EASEL)
  const card = near?.available_items?.find((v) => v.item_id === 'item_sketch')
  const upload = draft?.upload
  const image =
    upload?.image ?? (art.has_custom_image && art.revision === display.version ? display.image : undefined)
  const author = s.roster.find((a) => a.id === art.author)?.name ?? '用户'
  const changed = !!draft && draft.expected !== (art.revision ?? null)
  const dirty = !!draft && (!!upload || draft.title !== art.title || draft.caption !== art.caption)
  const editor = useEditor(close, dirty)
  const custom =
    art.has_custom_image || art.title !== defaultPaintingTitle || art.caption !== readings.study_easel[0]
  useEffect(() => {
    const latest = display.painting
    if (!latest) return
    setArt((current) => ((latest.revision ?? 0) > (current.revision ?? 0) ? latest : current))
    zoom(false)
  }, [display.painting])
  useEffect(
    () => () => {
      if (upload) {
        URL.revokeObjectURL(upload.image.src)
        cancel(upload.ticket)
      }
    },
    [upload],
  )
  function choose() {
    void editor.run(async () => {
      const { picture, ticket } = await window.agentWorld.studio({ op: 'pick' })
      if (!picture || !ticket) return
      const img = await decodePicture(picture).catch((error) => {
        cancel(ticket)
        throw error
      })
      zoom(false)
      edit({ title: '新画作', caption: '', expected: art.revision ?? null, upload: { image: img, ticket } })
    })
  }
  function save() {
    if (!draft || !draft.title.trim()) return
    void editor.run(async () => {
      const r = await window.agentWorld.studio({
        op: 'hang',
        title: draft.title,
        caption: draft.caption,
        ticket: upload?.ticket,
        expected: draft.expected,
      })
      setArt(r.painting!)
      edit(undefined)
      zoom(false)
    })
  }
  function reset() {
    if (!window.confirm('恢复默认画作？当前画作和说明会从画架移除，本机原图保留。')) return
    void editor.run(async () => {
      const r = await window.agentWorld.studio({ op: 'reset', expected: art.revision ?? null })
      setArt(r.painting!)
      zoom(false)
    })
  }
  return (
    <Dialog title="画架大图观赏" close={editor.exit} className="gallery-window">
      <div className="gallery">
        <div className={'lightbox' + (image && zoomed ? ' actual' : '')}>
          {image ? (
            <button
              type="button"
              onClick={() => zoom(!zoomed)}
              aria-pressed={zoomed}
              aria-label={zoomed ? '适应窗口' : '查看原始尺寸'}
            >
              <img src={image.src} alt={draft?.title ?? art.title} />
              <span>{zoomed ? <ZoomOut /> : <ZoomIn />}</span>
            </button>
          ) : !art.has_custom_image ? (
            <DefaultPainting />
          ) : (
            <p role="status">{display.error || '正在加载画作…'}</p>
          )}
        </div>
        <div className="gallery-tools">
          {draft ? (
            <>
              <label>
                <span className="line">
                  标题<small>{draft.title.length} / 80</small>
                </span>
                <input
                  autoFocus
                  value={draft.title}
                  maxLength={80}
                  disabled={editor.busy}
                  onChange={(e) => edit({ ...draft, title: e.target.value })}
                />
              </label>
              <label>
                <span className="line">
                  说明<small>{draft.caption.length} / 500</small>
                </span>
                <textarea
                  rows={5}
                  value={draft.caption}
                  maxLength={500}
                  disabled={editor.busy}
                  onChange={(e) => edit({ ...draft, caption: e.target.value })}
                />
              </label>
              <div className="row">
                <button
                  disabled={editor.busy}
                  onClick={() => {
                    edit(undefined)
                    editor.report('')
                    zoom(false)
                  }}
                >
                  取消
                </button>
                <button
                  disabled={editor.busy || !draft.title.trim() || !dirty || !near || changed}
                  className="primary grow"
                  onClick={save}
                >
                  <Save />
                  {upload ? '挂上画架' : '保存'}
                </button>
              </div>
            </>
          ) : (
            <>
              <strong>{art.title}</strong>
              <small>{art.has_custom_image ? '上传者 · ' + author : '家园管理处 · 水彩画'}</small>
              <p>{art.caption}</p>
              <button className="primary" disabled={editor.busy || !near} onClick={choose}>
                <ImagePlus />
                上传新图片
              </button>
              <small>PNG、JPEG、WebP · 最大 8 MB</small>
              <button
                disabled={editor.busy || !near}
                title="放在这里的图片可由当前存档的 API 伙伴挂上画架"
                onClick={() =>
                  void editor.run(async () => {
                    await window.agentWorld.studio({ op: 'open_inbox' })
                  })
                }
              >
                <FolderOpen />
                共享投画目录
              </button>
              <button
                disabled={editor.busy || !near}
                onClick={() =>
                  edit({ title: art.title, caption: art.caption, expected: art.revision ?? null })
                }
              >
                <Pencil />
                编辑说明
              </button>
              {custom && (
                <button disabled={editor.busy || !near} onClick={reset}>
                  <RotateCcw />
                  恢复默认画作
                </button>
              )}
              <div className="row">
                <button
                  disabled={!near || editor.busy}
                  onClick={() => void send({ type: 'interact', target: EASEL, action: 'inspect_fx' })}
                >
                  观察
                </button>
                {card && (
                  <button
                    disabled={editor.busy}
                    onClick={() =>
                      void send({
                        type: 'interact',
                        target: EASEL,
                        action: 'take_item',
                        item_id: card.item_id,
                      })
                    }
                  >
                    拿取{card.name}
                  </button>
                )}
              </div>
            </>
          )}
          {(!near || changed || editor.error) && (
            <div className="danger" role="alert">
              {!near
                ? '已离开画架，请靠近后再试。'
                : changed
                  ? '画架已换画，请取消后重新编辑。'
                  : editor.error}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}
