import { z } from 'zod'

export const audioPlaceholder = '{{AUDIO_FILE}}'
export const sampleRate = 16000
export const recordSeconds = 60
export const workflowLimit = 1024 * 1024

export function loopback(url: URL) {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

const endpoint = (local: boolean) =>
  z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .refine(
      (value) => {
        try {
          const url = new URL(value)
          if (url.username || url.password || url.search || url.hash || /[\\\s?#]/.test(value)) return false
          if (
            !/^https?:\/\//i.test(value) ||
            !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url)))
          )
            return false
          return !local || (loopback(url) && url.pathname === '/')
        } catch {
          return false
        }
      },
      local ? 'ComfyUI 只接受本机 HTTP(S) 服务地址' : '接口须为 HTTPS 或本机 HTTP，凭据请单独填写',
    )

const nodeId = z.string().regex(/^[A-Za-z0-9_:-]{1,96}$/, '请填写有效的输出节点 ID')
const remote = z.strictObject({
  url: endpoint(false),
  model: z
    .string()
    .trim()
    .min(1, '请填写语音识别模型名')
    .max(128)
    .regex(/^[^\r\n\0]+$/),
  language: z
    .string()
    .trim()
    .max(24)
    .regex(/^(?:[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*)?$/, '语言码示例：zh、en')
    .default(''),
})
export const qwenSpeech = {
  url: 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
  model: 'qwen-audio-3.1-asr-flash',
  language: '',
}
export const speechConfig = z.strictObject({
  engine: z.enum(['api', 'qwen', 'comfy']),
  altEnabled: z.boolean(),
  mode: z.enum(['fill', 'send']),
  api: remote,
  qwen: remote.default(qwenSpeech),
  comfy: z.strictObject({ url: endpoint(true), outputNode: z.union([z.literal(''), nodeId]).default('') }),
})

// An omitted secret preserves the old value. Null means explicitly clear.
export const speechDraft = z.strictObject({
  config: speechConfig,
  key: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .regex(/^[\x21-\x7e]+$/)
    .nullish(),
  workflow: z.string().max(workflowLimit).nullish(),
})
export type SpeechConfig = z.infer<typeof speechConfig>
export type SpeechDraft = z.infer<typeof speechDraft>
export type SpeechView = SpeechConfig & {
  hasKey: boolean
  hasQwenKey?: boolean
  hasWorkflow: boolean
  ready: boolean
}
export type SpeechControls = Pick<SpeechView, 'ready' | 'altEnabled' | 'mode'>
export const defaultSpeech: SpeechConfig = {
  engine: 'api',
  altEnabled: false,
  mode: 'fill',
  api: { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1', language: '' },
  qwen: qwenSpeech,
  comfy: { url: 'http://127.0.0.1:8188', outputNode: '' },
}

// Comfy API exports are keyed by node id, not the editable UI graph.
// Only replace a complete literal input, never interpolate text into JSON.
export function audioWorkflow(raw: string, outputNode: string, filename: string) {
  const invalid = () => Error('请使用 ComfyUI 导出的 API 格式工作流 JSON')
  let graph
  try {
    if (new TextEncoder().encode(raw).length > workflowLimit) throw invalid()
    graph = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    throw invalid()
  }
  const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v)
  if (record(graph) && record(graph.prompt) && !graph.prompt.class_type) graph = graph.prompt
  if (!record(graph)) throw invalid()
  let found = false
  function fill(input: Record<string, unknown> | unknown[], depth: number) {
    if (depth > 32) throw invalid()
    for (const [key, value] of Object.entries(input)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw invalid()
      if (value === audioPlaceholder) {
        found = true
        Reflect.set(input, key, filename)
      } else if (record(value) || Array.isArray(value)) fill(value, depth + 1)
    }
  }
  for (const [id, node] of Object.entries(graph)) {
    if (
      !nodeId.safeParse(id).success ||
      Object.hasOwn(Object.prototype, id) ||
      !record(node) ||
      typeof node.class_type !== 'string' ||
      !node.class_type.trim() ||
      !record(node.inputs)
    )
      throw invalid()
    fill(node.inputs, 0)
  }
  if (!found) throw Error('请将音频输入值替换为 ' + audioPlaceholder)
  if (outputNode && !Object.hasOwn(graph, outputNode)) throw Error('工作流中找不到指定的输出节点')
  return graph
}
