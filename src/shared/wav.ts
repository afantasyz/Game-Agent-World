import { recordSeconds, sampleRate } from './speech'
const maxSamples = sampleRate * recordSeconds

// One canonical wire format for the renderer, the silent probe, and both STT engines.
export function encodeWav(mono: Float32Array) {
  if (mono.length > maxSamples) throw Error('单次语音最长 ' + recordSeconds + ' 秒')
  const size = mono.length * 2
  const bytes = new Uint8Array(44 + size)
  const v = new DataView(bytes.buffer)
  const label = (offset: number, s: string) => bytes.set(new TextEncoder().encode(s), offset)
  label(0, 'RIFF')
  v.setUint32(4, size + 36, true)
  label(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  label(36, 'data')
  v.setUint32(40, size, true)
  for (let i = 0; i < mono.length; i++) {
    const n = Math.max(-1, Math.min(1, mono[i]))
    v.setInt16(44 + i * 2, Math.round(n < 0 ? n * 32768 : n * 32767), true)
  }
  return bytes
}

const header = encodeWav(new Float32Array())
export function validWav(bytes: Uint8Array) {
  const size = bytes.byteLength - 44
  if (size < sampleRate * 0.2 || size > maxSamples * 2 || size % 2) return false
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return (
    v.getUint32(4, true) === size + 36 &&
    v.getUint32(40, true) === size &&
    header.every((n, i) => (i >= 4 && i < 8) || i >= 40 || bytes[i] === n)
  )
}
