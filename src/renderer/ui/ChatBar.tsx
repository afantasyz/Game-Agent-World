import { useRef, useState, type RefObject } from 'react'
import { Send } from 'lucide-react'
import { HOST, type Command, type Snapshot } from '../../shared/model'
import { isInstance } from '../../shared/constants'
import { audienceKey, resolveAudience, type ChatScope } from '../../shared/chat'
import type { SpeechControls } from '../../shared/speech'
import { Microphone } from './Microphone'
import { speechIntent } from '../speech/hold'

type ChatChannel = Exclude<ChatScope, 'broadcast'>
const sharesChat = (here: string, there: string) => (isInstance(here) ? there === here : !isInstance(there))

export function chatPreview(s: Snapshot, scope: ChatChannel, selected: string[]) {
  if (scope === 'private') return { resolved_scope: scope, recipients: selected }
  const me = s.actors.find((a) => a.id === HOST)!
  return resolveAudience(me, s.actors, scope, undefined, (id) =>
    s.gomoku
      ? id !== s.gomoku.players.black?.id && id !== s.gomoku.players.white?.id
      : !!s.defense && !s.defense.fighters.some((f) => f.id === id),
  )
}
export function toggleRecipient(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((t) => t !== id) : [...ids, id]
}
export function PrivateTargets({
  s,
  selected,
  change,
}: {
  s: Snapshot
  selected: string[]
  change: (ids: string[]) => void
}) {
  const options = s.roster.filter(
    (a) => a.id !== HOST && (sharesChat(s.mapId, a.mapId) || selected.includes(a.id)),
  )
  return (
    <div className="chat-targets" role="group" aria-label="私聊对象">
      {options.length === 0 && <small>当前没有可私聊的伙伴</small>}
      {options.map((a) => (
        <label key={a.id} title={a.name}>
          <input
            type="checkbox"
            checked={selected.includes(a.id)}
            onChange={() => change(toggleRecipient(selected, a.id))}
          />
          <span>{a.name}</span>
          {!sharesChat(s.mapId, a.mapId) && <small>已离开</small>}
        </label>
      ))}
    </div>
  )
}

type Props = {
  s: Snapshot
  speech: SpeechControls
  blocked: boolean
  input: RefObject<HTMLInputElement | null>
  send: (c: Command) => Promise<boolean>
  stop: () => void
  flash: (text: string) => void
}
export function ChatBar({ s, speech, blocked, input, send, stop, flash }: Props) {
  const [text, edit] = useState('')
  const [scope, choose] = useState<ChatChannel>(s.gomoku ? 'area' : 'auto')
  const [selected, select] = useState<string[]>([])
  const sending = useRef(false)
  const route = chatPreview(s, scope, selected)
  const key = audienceKey(s.mapId, route)
  const audience = scope + ':' + key
  const area = s.gomoku ? '桌边公聊' : s.defense ? '队内公聊' : '区域公聊'
  const recipients = route.recipients
  const hint =
    route.resolved_scope === 'area'
      ? area
      : recipients.length === 1
        ? '私聊 ' + (s.roster.find((a) => a.id === recipients[0])?.name ?? '伙伴')
        : '邻域 ' + recipients.length + ' 人'
  const missing =
    scope === 'private' &&
    (!selected.length ||
      selected.some((id) => !s.roster.some((a) => a.id === id && sharesChat(s.mapId, a.mapId))))

  async function submit(value: string, voice = false) {
    if (sending.current || !value.trim() || missing || value.length > 300 || blocked) return
    sending.current = true
    if (!voice) {
      input.current?.focus()
      edit('')
    }
    try {
      const ok = await send({
        type: 'say',
        scope,
        text: value,
        ...(scope === 'private' ? { target_ids: selected } : {}),
        ...(voice ? { expected: key } : {}),
      })
      if (!ok) edit((current) => [value, current].filter(Boolean).join(' '))
    } finally {
      sending.current = false
    }
  }
  function deliver(words: string, original: string) {
    const intent = speechIntent(words, speech.mode, original, audience, text, !missing && !sending.current)
    if (!intent || blocked) return
    const { value, direct, changed } = intent
    if (direct) {
      void submit(value, true)
      return
    }
    if (speech.mode === 'send' && changed) flash('收件人已变化，请确认后发送')
    edit((current) => [current, value].filter(Boolean).join(' '))
    input.current?.focus()
  }
  return (
    <form
      className="chat-form grow"
      onFocus={stop}
      onSubmit={(e) => {
        e.preventDefault()
        void submit(text)
      }}
    >
      {scope === 'private' && <PrivateTargets s={s} selected={selected} change={select} />}
      <div className="row chat-fields">
        <select
          aria-label="发言频道"
          value={scope}
          onChange={(e) => {
            choose(e.target.value as ChatChannel)
            e.target.blur()
          }}
        >
          <option value="auto">自动（按距离）</option>
          <option value="area">{area}</option>
          <option value="private">私聊{selected.length ? ' · ' + selected.length + ' 人' : ''}</option>
        </select>
        {scope === 'auto' && (
          <small className="audience" title={hint}>
            {hint}
          </small>
        )}
        <input
          ref={input}
          placeholder={missing ? '请勾选可私聊的伙伴' : '说点什么…（Enter）'}
          title="Enter 发送，空白时再按 Enter 返回游戏"
          aria-label="发言"
          maxLength={300}
          value={text}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
              e.preventDefault()
              return
            }
            if (e.repeat || !text.trim()) e.preventDefault()
            if (!e.repeat && !text.trim()) {
              edit('')
              e.currentTarget.blur()
            }
          }}
        />
        {text.length > 300 && <small role="alert">{text.length}/300</small>}
        <Microphone
          config={speech}
          blocked={blocked}
          audience={audience}
          deliver={deliver}
          flash={flash}
          stop={stop}
        />
        <button disabled={!text.trim() || missing || text.length > 300} aria-label="发送">
          <Send />
        </button>
      </div>
    </form>
  )
}
