import processorUrl from './microphone.js?url&no-inline'
import { recordSeconds, sampleRate } from '../../shared/speech'
import { encodeWav } from '../../shared/wav'

// Stop tracks even if the user releases Alt during an OS permission prompt.
// Nothing is put on disk or routed to a network connection during capture.
export async function openMic(signal: AbortSignal, lost: () => void) {
  signal.throwIfAborted()
  if (!navigator.mediaDevices?.getUserMedia) throw Error('麦克风不可用，请检查系统权限')
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    video: false,
  })
  let ctx: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let processor: AudioWorkletNode | ScriptProcessorNode | undefined
  let closed = false,
    count = 0
  const chunks: Float32Array[] = []
  const close = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    for (const track of stream.getTracks()) {
      track.removeEventListener('ended', lost)
      track.stop()
    }
    source?.disconnect()
    processor?.disconnect()
    if (processor && 'port' in processor) {
      processor.onprocessorerror = null
      processor.port.onmessage = null
      processor.port.close()
    } else if (processor) processor.onaudioprocess = null
    if (ctx) void ctx.close().catch(() => {})
  }
  const collect = (data: Float32Array) => {
    if (closed || count >= sampleRate * recordSeconds) return
    const part = data.subarray(0, sampleRate * recordSeconds - count)
    chunks.push(part)
    count += part.length
  }
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', close, { once: true })
    stream.getAudioTracks().forEach((track) => track.addEventListener('ended', lost, { once: true }))
    ctx = new AudioContext({ sampleRate })
    if (ctx.sampleRate !== sampleRate) throw Error('当前设备不支持 16 kHz 录音')
    source = ctx.createMediaStreamSource(stream)
    try {
      await ctx.audioWorklet.addModule(processorUrl)
      signal.throwIfAborted()
      const node = new AudioWorkletNode(ctx, 'star-microphone', {
        channelCount: 1,
        channelCountMode: 'explicit',
      })
      node.port.onmessage = (e: MessageEvent<Float32Array>) => collect(e.data)
      node.onprocessorerror = lost
      processor = node
    } catch {
      signal.throwIfAborted()
      // Some file:// desktop builds cannot load a separate worklet module.
      const node = ctx.createScriptProcessor(1024, 1, 1)
      node.onaudioprocess = (e) => collect(e.inputBuffer.getChannelData(0).slice())
      processor = node
    }
    source.connect(processor)
    processor.connect(ctx.destination)
    if (ctx.state === 'suspended') await ctx.resume()
    signal.throwIfAborted()
    return () => {
      close()
      if (count < sampleRate / 10) throw Error('录音过短，请在录音浮条出现后说话')
      const data = new Float32Array(count)
      let offset = 0
      for (const chunk of chunks) {
        data.set(chunk, offset)
        offset += chunk.length
      }
      if (!data.some((n) => Math.abs(n) >= 1 / 32768)) throw Error('没有录到声音，请检查麦克风是否静音')
      return encodeWav(data)
    }
  } catch (error) {
    close()
    throw error
  }
}
