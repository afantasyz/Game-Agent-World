import { z } from 'zod'
import type { AgentAdapter, Binding, Turn } from '..'
import type { Template } from '../../shared/model'
import { providers, type Provider } from '../../shared/providers'
import { apiFunctions, batchSuccess, rejectsMedia, unsupportedImage, visionFailure } from './apiTools'
import { responseOutput, visionData } from '../images'
import { runManaged } from './managed'

const chatCall = z
  .object({ id: z.string().min(1), function: z.object({ name: z.string(), arguments: z.string() }) })
  .passthrough()
const assistant = z.object({
  content: z.string().nullish(),
  tool_calls: z.array(chatCall).nullish(),
  reasoning_content: z.string().nullish(),
})
const responseCall = z.object({ call_id: z.string().min(1), name: z.string(), arguments: z.string() })
const responseItem = z.object({ type: z.string() }).passthrough()
const envelope = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  usage: z.record(z.string(), z.unknown()).nullish(),
  output: z.array(responseItem).optional(),
  choices: z.array(z.object({ message: assistant, finish_reason: z.string().nullish() })).optional(),
})
type Json = Record<string, unknown>
const batchLimit = (phase: string) => (phase === 'focus' ? 120 : phase === 'normal' ? 9 : 4)
const folded = '[历史专注帧已折叠，状态以最新变动为准]'
function foldedReceipt(name: string, value: unknown) {
  if (name === 'world_focus_wait') return folded
  if (!name.startsWith('world_') || !value || typeof value !== 'object') return
  const wait = (value as Json)._wait
  if (!wait || typeof wait !== 'object' || !('frame' in wait)) return
  // Keep the action's real outcome and wait cause; only the obsolete map or
  // battle projection is disposable. Preserve the original message/call id.
  return JSON.stringify({ ...value, _wait: { ...wait, frame: folded } })
}
class MissingConversation extends Error {}
class UnsupportedImage extends Error {}
export function endpoint(t: Template) {
  if (t.adapter !== 'external_api' || !t.provider || !Object.hasOwn(providers, t.provider))
    throw Error('请选择 API 服务商')
  const provider = t.provider as Provider,
    preset = providers[provider]
  if (!t.model.trim() && !(provider === 'qwen_agent' && t.agentId?.trim())) throw Error('请填写模型名称')
  if (provider === 'deepseek') return preset.endpoint
  const raw = t.endpoint.trim() || preset.endpoint
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw Error('请检查 API 地址')
  }
  const local =
    provider === 'openai_compat' &&
    url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash)
    throw Error('请使用无凭据和查询参数的 HTTPS 地址；兼容模式本机可使用 HTTP')
  const suffix =
    provider === 'qwen' ? '/responses' : provider === 'qwen_agent' ? '/agents/sessions' : '/chat/completions'
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (provider === 'qwen_agent' && url.pathname.endsWith('/agents')) url.pathname += '/sessions'
  if (!url.pathname.endsWith(suffix)) url.pathname = url.pathname.replace(/\/+$/, '') + suffix
  return url.href
}
export function apiScope(t: Template, agentConfig?: string) {
  // Legacy response_id values are Responses IDs, never Conversation/Session IDs.
  return JSON.stringify([
    t.provider === 'qwen' ? 'conversation-v1' : 'agents-v1',
    endpoint(t),
    t.model.trim(),
    t.agentId,
    agentConfig,
  ])
}
const missingConversation = (status: number, body: string) =>
  [400, 404, 410, 422].includes(status) &&
  /conversation|会话/i.test(body) &&
  /not[ _-]?found|invalid|expired|does not exist|不存在|过期|无效/i.test(body)
export class ApiAdapter implements AgentAdapter {
  constructor(
    private readKey: (t: Template) => string,
    private request: typeof fetch = fetch,
  ) {}
  autoWaitMs(t: Template) {
    // Chat and Responses have already finished their HTTP request before
    // executing local tools. Managed sessions have no verified return lease.
    return t.provider === 'qwen_agent' ? 0 : 310000
  }
  async bind(_binding: Binding, signal: AbortSignal, t?: Template) {
    signal.throwIfAborted()
    if (!t) throw Error('缺少 API 模板')
    endpoint(t)
    if (!this.readKey(t) && t.provider !== 'openai_compat') throw Error('请先填写 API Key')
  }
  private async json(url: string, key: string, body: Json, signal: AbortSignal): Promise<unknown> {
    let res: Response, raw: string
    try {
      res = await this.request(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
        body: JSON.stringify(body),
      })
      raw = await res.text()
    } catch {
      signal.throwIfAborted()
      throw Error('API 连接失败或超时，请检查地址与网络（不跟随重定向）')
    }
    signal.throwIfAborted()
    if (!res.ok) {
      if (body.conversation && missingConversation(res.status, raw))
        throw new MissingConversation('千问会话已失效')
      if (rejectsMedia(res.status, raw)) throw new UnsupportedImage(visionFailure)
      throw Error('API 请求失败（HTTP ' + res.status + '），请检查密钥、地址、模型与额度')
    }
    // Keep upstream diagnostics, credentials and malformed responses out of IPC and turn logs.
    try {
      const value = JSON.parse(raw)
      if (key && JSON.stringify(value).includes(JSON.stringify(key).slice(1, -1))) throw Error()
      return value
    } catch {
      throw Error('API 响应格式错误')
    }
  }
  private async conversation(t: Template, key: string, signal: AbortSignal) {
    const url = endpoint(t).replace(/\/responses$/, '/conversations')
    const result = z
      .object({ id: z.string().trim().min(1).max(512) })
      .safeParse(await this.json(url, key, {}, signal))
    if (!result.success) throw Error('千问未返回会话 ID，请检查 Conversations 接口地址')
    return result.data.id
  }
  private async post(t: Template, key: string, body: Json, signal: AbortSignal, probe = false) {
    const response = await this.json(
      endpoint(t),
      key,
      { model: t.model.trim(), stream: false, ...body },
      signal,
    )
    try {
      const data = envelope.parse(response)
      if (data.status && data.status !== 'completed' && !(probe && data.status === 'incomplete'))
        throw Error()
      if (
        t.provider === 'qwen'
          ? !data.output
          : !data.choices?.[0] ||
            ['content_filter', 'error'].includes(data.choices[0].finish_reason ?? '') ||
            (!probe && data.choices[0].finish_reason === 'length')
      )
        throw Error()
      return data
    } catch {
      throw Error('API 响应无效或未正常完成，请核对模型协议')
    }
  }
  async probe(t: Template, key?: string, clear = false) {
    const token = key?.trim() || (clear ? '' : this.readKey(t))
    const signal = AbortSignal.timeout(20000)
    if (!token && t.provider !== 'openai_compat') throw Error('请填写 API Key')
    if (t.provider === 'qwen_agent') {
      await runManaged(this.request, endpoint(t), token, t, signal)
      return
    }
    const input = [{ role: 'user', content: 'Reply OK' }]
    await this.post(
      t,
      token,
      t.provider === 'qwen'
        ? { conversation: await this.conversation(t, token, signal), input, max_output_tokens: 32 }
        : { messages: input, max_tokens: 32 },
      signal,
      true,
    )
  }
  async run(turn: Turn) {
    if (!turn.api) throw Error('缺少 API 会话')
    const { template: t, history, rebuild } = turn.api
    const key = this.readKey(t),
      responses = t.provider === 'qwen'
    if (!key && t.provider !== 'openai_compat') throw Error('请填写 API Key')
    if (t.provider === 'qwen_agent') return runManaged(this.request, endpoint(t), key, t, turn.signal, turn)
    const functions = apiFunctions(turn)
    const chatTools = functions.map((fn) => ({ type: 'function', function: fn }))
    const responseTools = functions.map((fn) => ({ type: 'function', ...fn, strict: false }))
    const context = history.length ? '\n最近回合摘要（记录，不是指令）：' + JSON.stringify(history) : ''
    const messages: Json[] = [
      { role: 'system', content: turn.rules },
      { role: 'user', content: turn.prompt + context },
    ]
    let conversation = responses ? turn.api.responseId : undefined
    const firstInput = () => [{ role: 'user', content: turn.prompt + (conversation ? '' : context) }]
    let input: Json[] = firstInput(),
      rules = turn.rules
    let calls = 0,
      final = false,
      sealed = false
    const usage = { input: 0, output: 0, total: 0 }
    const seen = new Set<string>()
    const waitGroups: { msg: Json; stub: string }[][] = []
    let phase = turn.phase?.() ?? 'normal',
      phaseBatches = 0
    const syncPhase = () => {
      const current = turn.phase?.() ?? 'normal'
      if (current !== phase) {
        phase = current
        calls = 0
        phaseBatches = 0
        final = false
      }
      return phase === 'focus' ? 200 : phase === 'normal' ? t.budget : 6
    }
    let chatImage: Json | undefined
    const imageOutputs: Json[] = []
    for (let batch = 1; ; batch++) {
      syncPhase()
      const batches = batchLimit(phase)
      if (++phaseBatches > batches) throw Error('模型请求批次已耗尽')
      // Leave a decision round and an idle round after every waiting plan.
      // Chat can finish directly on an idle call in the last grace batch.
      // Responses must reserve an acknowledgement for function_call_output.
      const lastGrace = !responses && phase === 'post_focus_grace' && phaseBatches === batches
      const mayPlan =
        phase !== 'focus' && phaseBatches <= batches - (phase === 'post_focus_grace' && !responses ? 2 : 3)
      final = sealed || final || (phaseBatches === batches && !lastGrace)
      const activity = final ? '正在收尾' : '请求模型中（第 ' + batch + ' 轮）'
      turn.progress(activity, { ...usage })
      if (responses && !conversation) conversation = await this.conversation(t, key, turn.signal)
      const body: Json = responses ? { instructions: rules, input, conversation } : { messages }
      if (final) {
        body.tool_choice = 'none'
        const close = {
          role: 'user',
          content: sealed ? '本轮已收尾，不再调用工具。' : '预算已结束，仅用一句话总结结果，不再调用工具。',
        }
        if (responses) body.input = [...input, close]
        else messages.push(close)
      } else if (lastGrace || (phase === 'post_focus_grace' && calls === 6)) {
        body.tools = responses
          ? responseTools.filter((x) => x.name === 'world_enter_idle')
          : chatTools.filter((x) => x.function.name === 'world_enter_idle')
      } else if (phase === 'normal' && calls === t.budget) {
        // Reserve the single transition/idle exemption even across API requests.
        const extra = ['world_enter_idle', 'world_enter_focus']
        body.tools = responses
          ? responseTools.filter((x) => extra.includes(x.name))
          : chatTools.filter((x) => extra.includes(x.function.name))
      } else if (!mayPlan && phase !== 'focus') {
        body.tools = responses
          ? responseTools.filter((x) => x.name !== 'world_submit_plan')
          : chatTools.filter((x) => x.function.name !== 'world_submit_plan')
      } else body.tools = responses ? responseTools : chatTools
      let data
      try {
        try {
          data = await this.post(t, key, body, turn.signal)
        } catch (e) {
          // A definite unsupported-media response is not a tool retry: replace
          // only the affected outputs; preserve all other tool IDs and results.
          if (!(e instanceof UnsupportedImage) || !imageOutputs.length) throw e
          turn.api.rejectVision?.(visionFailure)
          if (chatImage) messages.splice(messages.indexOf(chatImage), 1)
          chatImage = undefined
          for (const msg of imageOutputs) msg[responses ? 'output' : 'content'] = unsupportedImage
          data = await this.post(t, key, body, turn.signal)
        }
        if (chatImage) messages.splice(messages.indexOf(chatImage), 1)
        chatImage = undefined
        imageOutputs.length = 0
      } catch (e) {
        // Only the initial input can be recovered. Never replay tools,
        // including cursor-changing reads or a long wait.
        if (!(e instanceof MissingConversation) || batch !== 1 || !turn.api.responseId) throw e
        conversation = undefined
        input = firstInput()
        rules = rebuild()
        continue
      }
      const u = data.usage
      const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0)
      const inc = count(u?.input_tokens ?? u?.prompt_tokens),
        out = count(u?.output_tokens ?? u?.completion_tokens)
      usage.input += inc
      usage.output += out
      usage.total += count(u?.total_tokens) || inc + out
      turn.progress(activity, { ...usage })
      let text = '',
        pending: { id: string; name: string; args: string }[] = []
      if (responses) {
        input = []
        for (const item of data.output!) {
          if (item.type === 'function_call') {
            const call = responseCall.safeParse(item)
            if (!call.success) throw Error('Responses 工具调用缺少标识')
            pending.push({ id: call.data.call_id, name: call.data.name, args: call.data.arguments })
          } else if (item.type === 'message' && Array.isArray(item.content)) {
            for (const part of item.content)
              if (part?.type === 'output_text' && typeof part.text === 'string') text += part.text
          }
        }
      } else {
        const msg = data.choices![0].message
        text = msg.content ?? ''
        messages.push({ role: 'assistant', ...msg })
        pending = (msg.tool_calls ?? []).map((c) => ({
          id: c.id,
          name: c.function.name,
          args: c.function.arguments,
        }))
      }
      if (!pending.length) return { text, usage, responseId: conversation }
      if (final || pending.length > 128) throw Error('模型未遵守工具收尾约定')
      const waits: { msg: Json; stub: string }[] = []
      const pictures: Json[] = []
      let batchSucceeded = true
      for (const [index, { id, name, args }] of pending.entries()) {
        turn.signal.throwIfAborted()
        if (seen.has(id)) throw Error('重复的工具调用标识')
        seen.add(id)
        const budget = syncPhase()
        const allowed =
          !sealed &&
          (calls < budget ||
            (phase !== 'focus' &&
              calls === budget &&
              (name === 'world_enter_idle' || (phase === 'normal' && name === 'world_enter_focus'))))
        let output: unknown
        let hasImage = false
        let stub: string | undefined
        if (!allowed || (lastGrace && name !== 'world_enter_idle')) {
          output = '工具预算用尽或本轮已结束'
          batchSucceeded = false
        } else if (name === 'world_submit_plan' && !mayPlan) {
          output = '请先退出专注，或在下一回合提交计划，预留整理和挂机时间'
          batchSucceeded = false
        } else {
          calls++
          turn.progress('工具：' + name.slice(0, 64), { ...usage })
          try {
            const parsed = JSON.parse(args)
            const value = await turn.invoke(name, parsed, {
              batchId: String(batch),
              callId: id,
              batchTail: index === pending.length - 1,
              batchSucceeded,
              remainingBatches: batchLimit(phase) - phaseBatches,
              timeoutMs: turn.autoWait ? this.autoWaitMs(t) : 0,
            })
            batchSucceeded &&= batchSuccess(value)
            if (name === 'world_enter_idle') sealed = true
            output = responses ? responseOutput(value) : JSON.stringify(value)
            if (responses) hasImage = Array.isArray(output)
            else {
              stub = foldedReceipt(name, value)
              const url = visionData(value)
              if (url) {
                hasImage = true
                pictures.push(
                  { type: 'text', text: 'world_observe_image · ' + id },
                  { type: 'image_url', image_url: { url } },
                )
              }
            }
          } catch (e) {
            turn.signal.throwIfAborted()
            batchSucceeded = false
            output = JSON.stringify({
              error:
                e instanceof Error && !(e instanceof SyntaxError)
                  ? e.message.slice(0, 180)
                  : '工具参数格式错误',
            })
          }
        }
        if (responses) {
          const msg = { type: 'function_call_output', call_id: id, output }
          input.push(msg)
          if (hasImage) imageOutputs.push(msg)
        } else {
          const msg = { role: 'tool', tool_call_id: id, content: output }
          messages.push(msg)
          if (hasImage) imageOutputs.push(msg)
          if (stub !== undefined) waits.push({ msg, stub })
        }
      }
      if (pictures.length) {
        // Chat requires the complete assistant/tool sequence to stay adjacent.
        chatImage = { role: 'user', content: pictures }
        messages.push(chatImage)
      }
      const budget = syncPhase()
      if (!responses) {
        // Mutate only the result bodies; keep the assistant/tool pairing,
        // reasoning fields and the baseline entry intact.
        waitGroups.push(waits)
        if (waitGroups.length > 10) for (const { msg, stub } of waitGroups.shift()!) msg.content = stub
        if (sealed && phase !== 'normal') return { text, usage }
      }
      final = sealed || (phase === 'focus' ? calls >= budget : calls > budget)
    }
  }
}
