import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Mic, X } from 'lucide-react'
import { VoiceHold, plainAlt, type Phase, type Trigger } from '../speech/hold'
import { openMic } from '../speech/record'
import type { SpeechControls } from '../../shared/speech'

type Props = {
  config: SpeechControls
  blocked: boolean
  audience: string
  deliver: (text: string, audience: string) => void
  flash: (text: string) => void
  stop: () => void
}

export function Microphone(props: Props) {
  const { config, blocked } = props
  const [phase, notify] = useState<Phase>('idle')
  const [seconds, tick] = useState(0)
  const latest = useRef(props)
  latest.current = props
  const ref = useRef<VoiceHold | undefined>(undefined)
  const alt = config.altEnabled
  const active = config.ready && !blocked
  const press = (owner: Trigger) => {
    if (!ref.current || !document.hasFocus() || document.hidden || latest.current.blocked) return
    ref.current.press(owner, latest.current.audience)
  }
  function lost(owner: Trigger) {
    const voice = ref.current
    if (voice?.owner === owner && voice.phase !== 'transcribing') voice.cancel()
  }
  useEffect(() => {
    if (!active) return
    const keys = new Set<string>()
    const voice = new VoiceHold({
      open: openMic,
      transcribe: (id, bytes) => window.agentWorld.transcribe(id, bytes),
      cancel: (id) => {
        void window.agentWorld.cancelSpeech(id).catch(() => {})
      },
      notify: (next) => {
        if (next === 'opening') latest.current.stop()
        if (next === 'recording') tick(0)
        notify(next)
      },
      deliver: (text, audience) => {
        if (!latest.current.blocked && document.hasFocus() && !document.hidden)
          latest.current.deliver(text, audience)
      },
      error: (text) => latest.current.flash(text),
    })
    ref.current = voice
    function blur() {
      keys.clear()
      voice.cancel()
    }
    function down(e: KeyboardEvent) {
      if (voice.owner && e.code === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        voice.cancel()
        return
      }
      if (!alt) return
      const single = !keys.size
      keys.add(e.code)
      if (voice.owner === 'AltLeft' || voice.owner === 'AltRight') {
        // Do not swallow system shortcuts. Cancel even after recording started.
        if (voice.phase !== 'transcribing' && e.code !== voice.owner) voice.cancel()
        return
      }
      if (
        !single ||
        !plainAlt(e) ||
        e.defaultPrevented ||
        e.keyCode === 229 ||
        (e.target instanceof HTMLElement && e.target.closest('.approval-card'))
      )
        return
      e.preventDefault()
      press(e.code as Trigger)
    }
    function up(e: KeyboardEvent) {
      keys.delete(e.code)
      if (e.code === 'AltLeft' || e.code === 'AltRight') {
        if (voice.owner !== e.code) return
        if (e.ctrlKey || e.shiftKey || e.metaKey || !document.hasFocus()) voice.cancel()
        else void voice.release(e.code)
      }
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', blur)
    return () => {
      ref.current = undefined
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', blur)
      blur()
    }
  }, [active, alt])
  useEffect(() => {
    if (phase !== 'recording') return
    const timer = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [phase])
  const busy = phase === 'transcribing'
  const label = !config.ready ? '请先到设置配置语音输入' : alt ? '按住说话 · Alt' : '按住说话'
  return (
    <>
      <button
        type="button"
        className="mic"
        aria-label={label}
        title={label}
        disabled={!active || busy}
        aria-pressed={phase === 'recording'}
        aria-keyshortcuts={alt ? 'Alt' : undefined}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          press('pointer')
        }}
        onPointerUp={(e) => {
          if (e.isPrimary) void ref.current?.release('pointer')
        }}
        onPointerCancel={() => lost('pointer')}
        onLostPointerCapture={() => lost('pointer')}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (!['Space', 'Enter', 'NumpadEnter'].includes(e.code)) return
          e.preventDefault()
          if (!e.repeat) press('button')
        }}
        onKeyUp={(e) => {
          if (['Space', 'Enter', 'NumpadEnter'].includes(e.code)) void ref.current?.release('button')
        }}
        onBlur={() => lost('button')}
      >
        {busy ? <LoaderCircle /> : <Mic />}
      </button>
      {active && phase !== 'idle' && phase !== 'armed' && (
        <div className="recording-bar" role="status">
          <Mic />
          {phase === 'opening'
            ? '正在打开麦克风…'
            : busy
              ? '转写中…'
              : '录音中 0:' + String(seconds).padStart(2, '0')}
          <button type="button" aria-label="取消语音输入" onClick={() => ref.current?.cancel()}>
            <X />
            取消 <kbd>Esc</kbd>
          </button>
        </div>
      )}
    </>
  )
}
