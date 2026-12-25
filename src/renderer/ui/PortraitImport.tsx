import { useEffect, useRef, useState } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { message } from '../errors'
import { decodePicture } from '../game/easel'

type Props = { id: string; stored: boolean; change: (ticket: string | null) => void }
export function PortraitImport({ id, stored, change }: Props) {
  const [src, display] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const [cleared, clear] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const revision = useRef(0)
  useEffect(
    () => () => {
      if (src) URL.revokeObjectURL(src)
    },
    [src],
  )
  async function load(op: 'pick' | 'preview') {
    const token = ++revision.current
    report('')
    setBusy(true)
    try {
      const item = await window.agentWorld.portrait({ op, id })
      if (!item || token !== revision.current) return
      const image = await decodePicture(item.picture)
      if (token !== revision.current) {
        URL.revokeObjectURL(image.src)
        return
      }
      display(image.src)
      clear(false)
      if (item.ticket) change(item.ticket)
    } catch (e) {
      if (token === revision.current) report(message(e))
    } finally {
      if (token === revision.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (stored) void load('preview')
    return () => {
      revision.current++
    }
  }, [id])
  return (
    <>
      <div className="row portrait-import">
        {src && (
          <button
            type="button"
            className="portrait-preview"
            aria-label="预览角色立绘"
            onClick={() => dialog.current?.showModal()}
          >
            <img src={src} alt="角色立绘" />
          </button>
        )}
        <div className="grow">
          <strong>角色立绘</strong>
          <small>PNG / JPG / WebP · ≤ 8 MB</small>
        </div>
        <button type="button" className="sub" disabled={busy} onClick={() => load('pick')}>
          <ImagePlus />
          {src ? '替换' : '导入'}
        </button>
        {(src || (stored && !cleared)) && (
          <button
            type="button"
            className="sub danger"
            disabled={busy}
            onClick={() => {
              display('')
              report('')
              clear(true)
              change(null)
            }}
          >
            清除
          </button>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {src && (
        <dialog
          ref={dialog}
          className="portrait-large"
          aria-label="角色立绘"
          onClick={() => dialog.current?.close()}
        >
          <img alt="角色立绘" src={src} />
          <button aria-label="关闭预览" className="icon" type="button">
            <X />
          </button>
        </dialog>
      )}
    </>
  )
}
