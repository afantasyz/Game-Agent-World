import { recordSeconds } from '../../shared/speech'
import { message } from '../errors'

export const holdDelay = 250
export type Phase = 'idle' | 'armed' | 'opening' | 'recording' | 'transcribing'
export type Trigger = 'AltLeft' | 'AltRight' | 'pointer' | 'button'

// A transcript must not silently replace a draft or go to a different audience.
export function speechIntent(
  raw: string,
  mode: 'fill' | 'send',
  original: string,
  current: string,
  draft: string,
  canSend: boolean,
) {
  const value = raw.replace(/\s+/g, ' ').trim()
  if (!value) return
  const changed = original !== current
  const direct = mode === 'send' && canSend && !changed && !draft && value.length <= 300
  return { value, direct, changed }
}
export function plainAlt(
  e: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'isComposing' | 'repeat'>,
) {
  return (
    (e.code === 'AltLeft' || e.code === 'AltRight') &&
    e.key === 'Alt' &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.metaKey &&
    !e.isComposing &&
    !e.repeat
  )
}
type Port = {
  open: (signal: AbortSignal, lost: () => void) => Promise<() => Uint8Array>
  transcribe: (id: string, bytes: Uint8Array) => Promise<string>
  cancel: (id: string) => void
  notify: (phase: Phase) => void
  deliver: (text: string, audience: string) => void
  error: (message: string) => void
}
type Job = {
  owner: Trigger
  id: string
  audience: string
  controller: AbortController
  timer?: ReturnType<typeof setTimeout>
  finish?: () => Uint8Array
}

// One hold, one recording, at most one transcription. Object identity gates
// stale getUserMedia resolutions and IPC returns across focus/scene changes.
export class VoiceHold {
  private job?: Job
  phase: Phase = 'idle'
  constructor(private port: Port) {}
  get owner() {
    return this.job?.owner
  }
  private change(next: Phase) {
    this.phase = next
    this.port.notify(next)
  }
  press(owner: Trigger, audience: string) {
    if (this.job) return
    const job: Job = { owner, id: crypto.randomUUID(), audience, controller: new AbortController() }
    this.job = job
    this.change('armed')
    job.timer = setTimeout(() => void this.open(job), holdDelay)
  }
  private async open(job: Job) {
    if (this.job !== job) return
    this.change('opening')
    const lost = () => {
      if (this.job !== job) return
      this.cancel()
      this.port.error('录音已中断，请检查麦克风和系统权限')
    }
    try {
      job.finish = await this.port.open(job.controller.signal, lost)
      if (this.job !== job) return
      this.change('recording')
      job.timer = setTimeout(() => {
        if (this.job !== job) return
        this.cancel()
        this.port.error('录音超过 ' + recordSeconds + ' 秒，已取消')
      }, recordSeconds * 1000)
    } catch {
      lost()
    }
  }
  private clear(job: Job) {
    this.job = undefined
    clearTimeout(job.timer)
    job.controller.abort()
    this.change('idle')
  }
  cancel() {
    const job = this.job
    if (!job) return
    if (this.phase === 'transcribing') this.port.cancel(job.id)
    this.clear(job)
  }
  async release(owner: Trigger) {
    const job = this.job
    if (!job || job.owner !== owner || this.phase === 'transcribing') return
    if (!job.finish) return this.cancel()
    clearTimeout(job.timer)
    try {
      const wav = job.finish()
      this.change('transcribing')
      const result = await this.port.transcribe(job.id, wav)
      if (this.job !== job) return
      this.clear(job)
      this.port.deliver(result, job.audience)
    } catch (e) {
      if (this.job !== job) return
      this.clear(job)
      this.port.error(message(e))
    }
  }
}
