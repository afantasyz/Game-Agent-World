import { randomUUID } from 'node:crypto'
import { audioWorkflow, sampleRate, speechConfig } from '../shared/speech'
import { encodeWav, validWav } from '../shared/wav'
import type { SpeechConnection } from '../storage/speech'

type Json = Record<string, unknown>
function object(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
class SpeechError extends Error {}
const invalid = () => new SpeechError('语音服务返回格式异常，请检查模型或工作流')
const cancelled = () => new SpeechError('语音输入已取消')

async function readResponse(res: Response, signal: AbortSignal): Promise<Json> {
  if (!res.ok || !res.body) {
    void res.body?.cancel().catch(() => {})
    throw new SpeechError('语音服务请求失败（HTTP ' + res.status + '），请检查地址、凭据与模型配置')
  }
  const reader = res.body.getReader()
  const abort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  const decoder = new TextDecoder()
  let raw = '',
    length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      length += value.byteLength
      if (length > 4 * 1024 * 1024) throw invalid()
      raw += decoder.decode(value, { stream: true })
    }
    const result: unknown = JSON.parse(raw + decoder.decode())
    if (!object(result)) throw invalid()
    return result
  } finally {
    signal.removeEventListener('abort', abort)
    abort()
  }
}
function delay(signal: AbortSignal, ms: number) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    const cancel = () => {
      clearTimeout(timer)
      reject(cancelled())
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

// Only recognized text outputs from this prompt. Never treat an echoed graph,
// node title, file descriptor or server diagnostic as the player's words.
function transcript(outputs: Json, outputNode: string) {
  const nodes = outputNode ? [outputs[outputNode]] : Object.values(outputs)
  const candidates = new Set<string>()
  for (const node of nodes) {
    if (!object(node)) continue
    for (const key of ['text', 'transcription', 'transcript', 'string']) {
      const value = node[key]
      if (typeof value === 'string') candidates.add(value.trim())
      else if (Array.isArray(value) && value.every((s) => typeof s === 'string'))
        candidates.add(value.join('\n').trim())
      else continue
      break
    }
  }
  if (candidates.size > 1) throw new SpeechError('工作流返回多个文本结果，请指定输出节点 ID')
  if (!candidates.size) throw new SpeechError('未找到转写文本，请检查工作流的文本输出节点')
  return [...candidates][0]
}

export class SpeechService {
  private pending?: { id: string; controller: AbortController }
  constructor(
    private request: typeof fetch = fetch,
    private timeoutMs = 90000,
    private pollMs = 700,
  ) {}
  cancel(id?: string) {
    if (!this.pending || (id !== undefined && this.pending.id !== id)) return
    this.pending.controller.abort(cancelled())
    this.pending = undefined
  }
  async probe(id: string, config: SpeechConnection) {
    await this.run(id, config, encodeWav(new Float32Array(sampleRate)), true)
  }
  async run(id: string, config: SpeechConnection, wav: Uint8Array, probe = false) {
    if (this.pending) throw new SpeechError('请等待当前语音请求结束')
    if (!validWav(wav)) throw new SpeechError('录音过短或格式不正确')
    // Recheck before every request, including settings tests. The game IPC
    // supplies only an id and audio; it can never choose an address or graph.
    if (
      !speechConfig.shape[config.engine].safeParse(
        config.engine !== 'comfy'
          ? { url: config.url, model: config.model, language: config.language }
          : { url: config.url, outputNode: config.outputNode },
      ).success
    )
      throw new SpeechError('语音服务配置无效')
    const controller = new AbortController()
    this.pending = { id, controller }
    const signal = controller.signal
    const timer = setTimeout(
      () => controller.abort(new SpeechError('语音识别超时，请稍后再试')),
      this.timeoutMs,
    )
    const call = async (url: string, options?: RequestInit) => {
      signal.throwIfAborted()
      const res = await this.request(url, { ...options, redirect: 'error', signal })
      signal.throwIfAborted()
      return readResponse(res, signal)
    }
    try {
      const token = config.engine !== 'comfy' ? config.key : ''
      const blob = () => new Blob([new Uint8Array(wav)], { type: 'audio/wav' })
      const file = 'voice-' + randomUUID() + '.wav'
      const body = new FormData()
      let text: string
      if (config.engine === 'qwen') {
        const raw = await call(config.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-DashScope-SSE': 'disable',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          body: JSON.stringify({
            model: config.model,
            input: {
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'input_audio',
                      input_audio: { data: 'data:audio/wav;base64,' + Buffer.from(wav).toString('base64') },
                    },
                  ],
                },
              ],
            },
            parameters: {
              format: 'wav',
              sample_rate: String(sampleRate),
              ...(config.language ? { language_hints: [config.language] } : {}),
            },
          }),
        })
        const out = raw.output
        if (!object(out) || raw.code) throw invalid()
        // output.text is cumulative; sentence only describes the final sentence.
        const last = object(out.sentence) ? out.sentence.text : undefined
        const content = typeof out.text === 'string' && out.text.trim() ? out.text : (last ?? out.text)
        if (typeof content !== 'string') throw invalid()
        text = content.trim()
      } else if (config.engine === 'api') {
        const url = config.url.replace(/\/+$/, '')
        body.set('file', blob(), file)
        body.set('model', config.model)
        if (config.language) body.set('language', config.language)
        const result = await call(
          url.endsWith('/audio/transcriptions') ? url : url + '/audio/transcriptions',
          {
            method: 'POST',
            body,
            headers: token ? { Authorization: 'Bearer ' + token } : {},
          },
        )
        if (typeof result.text !== 'string') throw invalid()
        text = result.text.trim()
      } else {
        const base = new URL(config.url).origin
        const workflow = (name: string) => {
          try {
            return audioWorkflow(config.workflow, config.outputNode, name)
          } catch (e) {
            throw new SpeechError(e instanceof Error ? e.message : '工作流格式错误')
          }
        }
        let graph = workflow(file)
        body.set('image', blob(), file)
        body.set('type', 'input')
        const upload = await call(base + '/upload/image', { method: 'POST', body })
        const name = upload.name
        if (
          typeof name !== 'string' ||
          !/^[a-zA-Z0-9_ ()-]{1,160}\.wav$/i.test(name) ||
          upload.subfolder ||
          (upload.type && upload.type !== 'input')
        )
          throw new SpeechError('ComfyUI 未返回有效的音频文件名')
        if (name !== file) graph = workflow(name)
        const { prompt_id } = await call(base + '/prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: graph }),
        })
        if (typeof prompt_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(prompt_id)) throw invalid()
        for (;;) {
          const history = await call(base + '/history/' + prompt_id)
          const item = Object.hasOwn(history, prompt_id) ? history[prompt_id] : undefined
          if (object(item)) {
            const status = object(item.status) ? item.status : {}
            if (['error', 'failed', 'cancelled', 'interrupted'].includes(String(status.status_str)))
              throw new SpeechError('ComfyUI 工作流执行失败，请检查本机节点和模型')
            if (status.completed !== false && object(item.outputs)) {
              text = transcript(item.outputs, config.outputNode)
              break
            }
            if (status.completed === true) throw invalid()
          }
          await delay(signal, this.pollMs)
        }
      }
      signal.throwIfAborted()
      if (token && text.includes(token)) throw invalid()
      if (!text && !probe) throw new SpeechError('没有识别到语音，请重试')
      if (text.length > 8000) throw new SpeechError('语音识别结果过长，请缩短录音')
      return text
    } catch (e) {
      if (signal.aborted) throw signal.reason
      if (e instanceof SpeechError) throw e
      throw new SpeechError('语音服务连接失败，请检查服务地址和网络')
    } finally {
      clearTimeout(timer)
      if (this.pending?.controller === controller) this.pending = undefined
    }
  }
}
