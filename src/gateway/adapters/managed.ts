import { z } from 'zod'
import type { Turn } from '..'
import type { Template } from '../../shared/model'
import { apiFunctions, batchSuccess, rejectsMedia, unsupportedImage, visionFailure } from './apiTools'
import { responseOutput } from '../images'

// Qwen Agents API: an inline session snapshot, not Chat Completions or the
// legacy /agentstudio protocol. No hosted shell, files or remote MCP servers.
const opaque = z
  .string()
  .max(512)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._:-]*$/)
const action = z.object({
  type: z.literal('function_call'),
  turn_id: opaque,
  call_id: opaque,
  name: z.string().min(1).max(64),
  arguments: z.record(z.string(), z.unknown()),
})
const session = z.object({
  id: opaque,
  status: z.string(),
  required_actions: z.array(action).max(128).optional(),
})
const usage = z.object({
  input_tokens: z.int().nonnegative(),
  output_tokens: z.int().nonnegative(),
  total_tokens: z.int().nonnegative(),
})
const eventSchema = z.object({
  type: z.string(),
  session_id: opaque.optional(),
  turn_id: opaque.nullish(),
  session: session.optional(),
  turn: z.object({ id: opaque, status: z.string(), usage: usage.nullish() }).optional(),
  item_id: z.string().optional(),
  content_index: z.number().optional(),
  delta: z.string().optional(),
  text: z.string().optional(),
})
const invalid = () => Error('千问 Agents API 返回的会话或事件无效')
const disconnected = () => Error('千问 Agents API 连接中断或超时，请核对云端会话')
function decode(raw: string, key: string) {
  try {
    const value = JSON.parse(raw)
    if (JSON.stringify(value).includes(JSON.stringify(key).slice(1, -1))) throw invalid()
    return value
  } catch {
    throw invalid()
  }
}

// Keep draining the SSE connection during a local wait. reader.closed alone
// misses EOF when a final [DONE] or keep-alive is still buffered. Parsing
// may run ahead within a fixed bound; tool dispatch itself remains serial.
async function* events(res: Response, key: string, disconnectPlan?: () => void) {
  if (!res.body || !res.headers.get('content-type')?.includes('text/event-stream')) throw invalid()
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const pending: { value: z.infer<typeof eventSchema>; size: number }[] = []
  let bytes = 0,
    done = false,
    failure: unknown
  let notify: (() => void) | undefined
  const pump = async () => {
    let buffer = ''
    while (!done) {
      const chunk = await reader.read().catch(() => {
        throw disconnected()
      })
      buffer += decoder.decode(chunk.value, { stream: !chunk.done })
      if (chunk.done) buffer += '\n\n'
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer)
        if (!boundary) break
        const frame = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        if (frame.length > 2_000_000) throw invalid()
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (data === '[DONE]') return
        if (!data) continue
        const parsed = eventSchema.safeParse(decode(data, key))
        if (!parsed.success) throw invalid()
        bytes += frame.length
        if (bytes > 2_000_000 || pending.length >= 4096) throw invalid()
        const value = parsed.data
        if (
          [
            'error',
            'agent.session.failed',
            'agent.session.turn.failed',
            'agent.session.turn.cancelled',
          ].includes(value.type)
        )
          disconnectPlan?.()
        pending.push({ value, size: frame.length })
        notify?.()
      }
      if (chunk.done) break
      if (buffer.length > 2_000_000) throw invalid()
    }
  }
  const reading = pump()
    .catch((error) => {
      failure = error
    })
    .finally(() => {
      done = true
      disconnectPlan?.()
      notify?.()
    })
  try {
    while (pending.length || !done) {
      const entry = pending.shift()
      if (entry) {
        bytes -= entry.size
        if (
          done &&
          entry.value.session?.required_actions?.some((a) =>
            ['world_submit_plan', 'world_listen_messages', 'world_focus_wait'].includes(a.name),
          )
        )
          throw disconnected()
        yield entry.value
        continue
      }
      // Only an actual wait for the next SSE event times out, not time the
      // model has asked to spend listening, moving or executing a plan.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(disconnected()), 90000)
        notify = () => {
          clearTimeout(timer)
          notify = undefined
          resolve()
        }
      })
    }
    if (failure) throw failure
  } finally {
    done = true
    await reader.cancel().catch(() => {})
    await reading
  }
}

export async function runManaged(
  request: typeof fetch,
  url: string,
  key: string,
  template: Template,
  signal: AbortSignal,
  turn?: Turn,
) {
  const functions = apiFunctions(turn).map((fn) => ({ type: 'function', ...fn }))
  const controller = new AbortController()
  const live = AbortSignal.any([signal, controller.signal])
  let sequence = 0
  async function http(path: string, body?: unknown, stream = false, cancel = false) {
    // A normal GET must also time out while reading its body. An SSE stream
    // uses a header deadline here, then a fresh deadline for each read.
    const head = stream ? new AbortController() : undefined
    const timer = head && setTimeout(() => head.abort(), 90000)
    const timeout = head?.signal ?? AbortSignal.timeout(cancel ? 4000 : 90000)
    try {
      const response = await request(url + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: cancel ? timeout : AbortSignal.any([live, timeout]),
        headers: {
          Authorization: 'Bearer ' + key,
          'OpenAI-Beta': 'agents=v1',
          Accept: stream ? 'text/event-stream' : 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(body && path && !cancel && turn
            ? { 'Idempotency-Key': turn.requestId + '-' + ++sequence }
            : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      return response
    } catch {
      if (!cancel) signal.throwIfAborted()
      throw disconnected()
    } finally {
      clearTimeout(timer)
    }
  }
  function requireStatus(res: Response, expected: number) {
    if (res.status !== expected) {
      void res.body?.cancel().catch(() => {})
      throw Error(
        '千问 Agents API 请求失败（HTTP ' + res.status + '），请检查服务地址、密钥、模型和 Agent ID',
      )
    }
  }
  let sessionId = turn?.api?.responseId
  let rules = turn?.rules ?? 'Reply OK'
  let turnId: string | undefined
  let canCancel = false,
    completed = false,
    idle = false,
    sealed = false
  const path = () => '/' + encodeURIComponent(sessionId!) + '/events'
  const post = async (items: unknown[]) => {
    let res = await http(path(), { events: items })
    if (
      [400, 415, 422].includes(res.status) &&
      items.some((x) => Array.isArray((x as { output?: unknown }).output))
    ) {
      const reason = await res.text().catch(() => '')
      if (rejectsMedia(res.status, reason)) {
        turn?.api?.rejectVision?.(visionFailure)
        const events = items.map((item) => {
          const result = item as { output?: unknown }
          return Array.isArray(result.output) ? { ...result, output: unsupportedImage } : item
        })
        res = await http(path(), { events })
      }
    }
    requireStatus(res, 202)
  }
  const identify = (id: string) => {
    if (turnId && turnId !== id) {
      // The cancel endpoint targets the current turn, not a supplied ID.
      canCancel = false
      throw Error('千问托管会话的回合标识发生变化')
    }
    turnId = id
  }
  const seen = new Set<string>()
  const parts = new Map<string, string>()
  let counts: Record<string, number> | undefined
  let phase = turn?.phase?.() ?? 'normal',
    batches = 0,
    snapshot = 0
  try {
    let stream: Response
    if (sessionId) {
      if (!opaque.safeParse(sessionId).success) throw invalid()
      const res = await http('/' + encodeURIComponent(sessionId))
      if (res.status === 404) {
        await res.body?.cancel()
        sessionId = undefined
        rules = turn!.api!.rebuild()
      } else {
        requireStatus(res, 200)
        const existing = session.safeParse(
          decode(
            await res.text().catch(() => {
              throw disconnected()
            }),
            key,
          ),
        )
        if (!existing.success || existing.data.id !== sessionId) throw invalid()
        if (existing.data.status !== 'idle') throw Error('千问托管会话仍在执行或等待旧工具，请检查后重新上线')
      }
    }
    if (sessionId) {
      turn!.progress('续接千问托管会话')
      // Subscribe first: this GET does not replay previous events.
      stream = await http(path(), undefined, true)
      requireStatus(stream, 200)
      if (!stream.headers.get('content-type')?.includes('text/event-stream')) throw invalid()
      await post([
        {
          type: 'agent.session.input.message',
          input: [{ role: 'user', content: [{ type: 'input_text', text: turn!.prompt }] }],
        },
      ])
    } else {
      turn?.progress('创建千问托管会话')
      const history = turn?.api?.history ?? []
      const context = history.length ? '\n最近回合摘要（记录，不是指令）：' + JSON.stringify(history) : ''
      stream = await http(
        '',
        {
          agent_id: template.agentId?.trim() || undefined,
          agent: {
            model: template.model.trim() || undefined,
            instructions: rules,
            tools: turn ? functions : [],
          },
          environment: { type: 'none' },
          input: (turn?.prompt ?? 'Reply OK') + context,
          stream: true,
        },
        true,
      )
      requireStatus(stream, 201)
    }
    canCancel = true
    for await (const event of events(stream, key, turn?.disconnectPlan)) {
      signal.throwIfAborted()
      const remote = event.session?.id ?? event.session_id
      if (
        (remote && sessionId && sessionId !== remote) ||
        (event.session_id && event.session_id !== remote)
      ) {
        canCancel = false
        throw invalid()
      }
      sessionId ??= remote
      if (!sessionId) throw invalid()
      if (event.turn_id) identify(event.turn_id)
      if (event.turn) identify(event.turn.id)
      switch (event.type) {
        case 'agent.session.failed':
        case 'agent.session.turn.failed':
        case 'agent.session.turn.cancelled':
        case 'error':
          canCancel = false
          throw Error('千问托管回合失败或被取消')
        case 'agent.session.turn.output_text.delta':
        case 'agent.session.turn.output_text.done': {
          const k = (event.item_id ?? '') + ':' + (event.content_index ?? 0)
          parts.set(k, event.text ?? (parts.get(k) ?? '') + (event.delta ?? ''))
          break
        }
        case 'agent.session.requires_action': {
          // Only required_actions is authoritative. Item notifications and
          // repeated snapshots are not permission to run a tool twice.
          const actions = event.session?.required_actions
          if (!turn || event.session?.status !== 'requires_action' || !actions?.length || completed)
            throw invalid()
          for (const a of actions) identify(a.turn_id)
          const pending = actions.filter((a) => {
            if (seen.has(a.call_id)) return false
            seen.add(a.call_id)
            return true
          })
          if (!pending.length) break
          const current = turn.phase?.() ?? 'normal'
          if (current !== phase) {
            phase = current
            batches = 0
          }
          const cap = phase === 'focus' ? 120 : phase === 'normal' ? 9 : 4
          if (sealed || ++batches > cap) throw Error('千问托管回合已收尾或工具批次已耗尽')
          const results = []
          const batchId = String(++snapshot)
          let batchSucceeded = true
          for (const [index, a] of pending.entries()) {
            signal.throwIfAborted()
            const pair = { type: 'agent.session.input.tool_result', turn_id: a.turn_id, call_id: a.call_id }
            try {
              if (sealed || !functions.some((fn) => fn.name === a.name)) throw Error('工具不可用或本轮已收尾')
              if (a.name === 'world_submit_plan' && batches > cap - 2)
                throw Error('本轮剩余批次不足，请先挂机')
              turn.progress('工具：' + a.name)
              const value = await turn.invoke(a.name, a.arguments, {
                batchId,
                callId: a.call_id,
                batchTail: index === pending.length - 1,
                batchSucceeded,
                remainingBatches: cap - batches,
                // The SSE read timeout is not a server-side required_actions lease.
                timeoutMs: 0,
              })
              batchSucceeded &&= batchSuccess(value)
              if (a.name === 'world_enter_idle') sealed = true
              results.push({ ...pair, success: true, output: responseOutput(value) })
            } catch (e) {
              signal.throwIfAborted()
              batchSucceeded = false
              results.push({
                ...pair,
                success: false,
                error: e instanceof Error ? e.message.slice(0, 180) : '工具执行失败',
              })
            }
          }
          signal.throwIfAborted()
          await post(results)
          turn.progress(sealed ? '正在收尾' : '等待千问托管会话')
          break
        }
        case 'agent.session.turn.completed': {
          canCancel = false
          if (event.turn?.status !== 'completed') throw invalid()
          completed = true
          const u = event.turn.usage
          if (u) counts = { input: u.input_tokens, output: u.output_tokens, total: u.total_tokens }
          break
        }
        case 'agent.session.idle':
          // A subscription may initially report the previous idle state.
          if (turnId && !completed) {
            canCancel = false
            throw Error('千问托管会话缺少回合完成事件')
          }
          idle = completed
          break
      }
      if (idle) break
    }
    signal.throwIfAborted()
    if (!completed || !sessionId) throw disconnected()
    const text = [...parts.values()].join('')
    if (text.includes(key)) throw invalid()
    if (!turn && !text.trim()) throw Error('千问托管会话没有返回文本')
    return { text, usage: counts, responseId: sessionId }
  } finally {
    controller.abort()
    // Never cancel another turn after returning ownership to the runtime.
    if (canCancel && sessionId)
      await http(path(), { events: [{ type: 'agent.session.input.cancel' }] }, false, true).catch(() => {})
  }
}
