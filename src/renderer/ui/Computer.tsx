import { useEffect, useMemo, useRef, useState } from 'react'
import { FilePlus2, FileText, FolderOpen, Import, Download, Save, Trash2, Monitor } from 'lucide-react'
import {
  COMPUTER,
  filenameHint,
  filenamePattern,
  maxCharacters,
  maxFiles,
  type FileInfo,
} from '../../shared/furniture'
import { Dialog } from './Commands'
import { useEditor, type FurnitureProps } from './Furniture'
import { message } from '../errors'

type Draft = { filename: string; content: string }
const blank: Draft = { filename: '', content: '' }

export function Computer({ s, files: initial, close, send }: FurnitureProps & { files: FileInfo[] }) {
  const [files, setFiles] = useState(initial)
  const shownRevision = useRef(s.folderVersion)
  const [draft, edit] = useState(blank)
  const [original, setOriginal] = useState<{ draft: Draft; version: number }>()
  const [status, announce] = useState('')
  const { filename, content } = draft
  const dirty = filename !== (original?.draft.filename ?? '') || content !== (original?.draft.content ?? '')
  const editor = useEditor(close, dirty)
  const near = s.near.some((t) => t.id === COMPUTER)
  const selected = files.find((v) => v.filename === original?.draft.filename)
  const stale = original && selected?.updated_at !== original.version
  const same = original?.draft.filename === filename
  const full = files.length >= maxFiles
  const size = useMemo(() => Array.from(content).length, [content])
  const invalidName = !filenamePattern.test(filename)
  const author = (id: string) =>
    id === 'system' ? '家园管理处' : (s.roster.find((a) => a.id === id)?.name ?? id)
  const error =
    editor.error ||
    (!near
      ? '已离开小电脑，请靠近后再试。'
      : stale && same
        ? '文件已被修改或删除。重新打开可查看最新内容，也可以换个文件名另存。'
        : filename && invalidName
          ? filenameHint
          : size > maxCharacters
            ? '正文最多 8,000 字。'
            : '')

  // Refresh only the directory on a real write. Never overwrite a local draft
  // with a companion's changes, or put document contents in a world snapshot.
  useEffect(() => {
    if (!near || s.folderVersion === shownRevision.current) return
    let live = true
    window.agentWorld
      .studio({ op: 'list' })
      .then((r) => {
        if (live && r.files) {
          shownRevision.current = s.folderVersion
          setFiles(r.files)
        }
      })
      .catch((e) => {
        if (live) editor.report(message(e))
      })
    return () => {
      live = false
    }
  }, [near, s.folderVersion])

  function load(next: Draft, version?: number) {
    edit(next)
    setOriginal(version === undefined ? undefined : { draft: next, version })
    announce('')
    editor.report('')
  }
  function open(name: string) {
    if (!editor.discard()) return
    void editor.run(async () => {
      const { file } = await window.agentWorld.command({
        type: 'interact',
        action: 'read',
        target: COMPUTER,
        text: name,
      })
      if (file) load({ filename: name, content: file.content }, file.updated_at)
    })
  }
  function save() {
    if (!near || invalidName || size > maxCharacters || !dirty || (stale && same)) return
    const existing = files.find((v) => v.filename === filename)
    if (!same && existing && !window.confirm('覆盖共享文件「' + filename + '」？')) return
    void editor.run(async () => {
      const result = await window.agentWorld.studio({
        op: 'save',
        filename,
        content,
        expected: same ? original!.version : (existing?.updated_at ?? null),
      })
      const updated = result.files!.find((v) => v.filename === filename)!
      setFiles(result.files!)
      load(draft, updated.updated_at)
      announce('已保存')
    })
  }
  function remove() {
    if (
      !selected ||
      stale ||
      !window.confirm(
        '删除「' +
          selected.filename +
          '」？所有住户都会失去这份文件。' +
          (dirty ? '未保存的更改也将丢失。' : ''),
      )
    )
      return
    void editor.run(async () => {
      const r = await window.agentWorld.studio({
        op: 'delete',
        filename: selected.filename,
        expected: selected.updated_at,
      })
      setFiles(r.files!)
      load(blank)
      announce('已删除')
    })
  }
  function importFile() {
    void editor.run(async () => {
      const r = await window.agentWorld.studio({ op: 'import' })
      if (r.draft && editor.discard()) {
        load(r.draft)
        announce('已导入草稿')
      }
    })
  }
  function exportFile() {
    if (!selected || dirty || stale) return
    void editor.run(async () => {
      const r = await window.agentWorld.studio({ op: 'export', filename, expected: selected.updated_at })
      if (r.exported) announce('已导出')
    })
  }
  return (
    <Dialog title="星屿小电脑 · 共享文件夹" close={editor.exit} className="computer-window">
      <div className="computer">
        <div className="file-browser">
          <div className="line">
            <strong>
              <FolderOpen />
              共享文件
            </strong>
            <small>
              {files.length} / {maxFiles}
            </small>
          </div>
          <div className="file-tools">
            <button
              disabled={editor.busy || full}
              onClick={() => {
                if (editor.discard()) load(blank)
              }}
            >
              <FilePlus2 />
              新建
            </button>
            <button
              disabled={!near || editor.busy}
              onClick={importFile}
              title="导入 UTF-8 的 .txt 或 .md 文件"
            >
              <Import />
              导入
            </button>
          </div>
          <div className="file-list">
            {files.map((f) => (
              <button
                key={f.filename}
                aria-pressed={f === selected}
                disabled={!near || editor.busy}
                onClick={() => open(f.filename)}
                title={f.filename + ' · ' + new Date(f.updated_at).toLocaleString()}
              >
                <FileText />
                <span>
                  {f.filename}
                  <small>
                    {author(f.author)} · {f.size} 字
                  </small>
                </span>
              </button>
            ))}
            {!files.length && <small>文件夹是空的</small>}
          </div>
          <div className="file-tools">
            <button disabled={!near || editor.busy || !selected || dirty || !!stale} onClick={exportFile}>
              <Download />
              导出
            </button>
            <button
              className="danger"
              disabled={!near || editor.busy || !selected || !!stale}
              onClick={remove}
            >
              <Trash2 />
              删除
            </button>
          </div>
        </div>
        <form
          className="file-editor"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
              e.preventDefault()
              if (!e.repeat && !e.nativeEvent.isComposing) save()
            }
          }}
        >
          <div className="row">
            <input
              autoFocus
              className="grow"
              value={filename}
              maxLength={68}
              placeholder="文件名.txt 或 文件名.md"
              aria-label="文件名"
              title={filenameHint}
              disabled={editor.busy}
              aria-invalid={!!filename && invalidName}
              onChange={(e) => {
                edit({ ...draft, filename: e.target.value })
                announce('')
                editor.report('')
              }}
            />
            <button
              type="button"
              className="icon"
              title="观察电脑"
              aria-label="观察电脑"
              disabled={!near || editor.busy}
              onClick={() => void send({ type: 'interact', target: COMPUTER, action: 'inspect_fx' })}
            >
              <Monitor />
            </button>
          </div>
          <textarea
            value={content}
            aria-label="文件正文"
            spellCheck={false}
            readOnly={editor.busy}
            placeholder="写下想和大家分享的内容…"
            onChange={(e) => {
              edit({ ...draft, content: e.target.value })
              announce('')
              editor.report('')
            }}
          />
          {error && (
            <div role="alert" className="danger">
              {error}
            </div>
          )}
          <div className="row">
            <small>{size.toLocaleString('en-US')} / 8,000 字</small>
            <span className="grow" role="status">
              {status || (dirty ? '未保存' : '')}
            </span>
            <button
              className="primary"
              aria-keyshortcuts="Control+s"
              title="Ctrl + S"
              disabled={
                editor.busy || !dirty || invalidName || size > maxCharacters || !near || !!(same && stale)
              }
            >
              <Save />
              {original && !same ? '另存为' : '保存'}
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  )
}
