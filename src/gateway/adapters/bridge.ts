import { createServer, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
export type Identity = { sessionId: string; requestId: string }
// Transport facts never come from function arguments supplied by the model.
export type InvokeMeta = {
  batchTail?: boolean
  remainingBatches?: number
  batchSucceeded?: boolean
  callId?: string
  batchId?: string
  timeoutMs?: number
}
export type Invoke = (name: string, args: unknown, meta?: InvokeMeta) => Promise<unknown>

// Each bridge belongs to exactly one session/request. Never treat a retry
// as a second action that may force a pending wait to yield.
export function trackCalls() {
  const seen = new Set<string>()
  return (id: unknown) => {
    if (id === undefined) return
    if (typeof id !== 'string' || !id.trim() || id.length > 512) throw Error('无效工具调用标识')
    if (seen.has(id)) throw Error('重复的工具调用标识')
    seen.add(id)
    return id
  }
}

export function watchResponse(res: ServerResponse, disconnect?: () => void) {
  if (disconnect)
    res.once('close', () => {
      if (!res.writableEnded) disconnect()
    })
}
export async function openToolBridge(
  identity: Identity,
  signal: AbortSignal,
  invoke: Invoke,
  disconnectPlan?: () => void,
) {
  signal.throwIfAborted()
  const token = randomBytes(32).toString('hex'),
    expected = Buffer.from('Bearer ' + token)
  const track = trackCalls()
  let closed = false
  const server = createServer({ requestTimeout: 9500 }, async (req, res) => {
    function reply(status: number, data: unknown) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (
      closed ||
      req.method !== 'POST' ||
      req.url !== '/tools' ||
      auth.length !== expected.length ||
      !timingSafeEqual(auth, expected)
    )
      return reply(403, { error: '轮次凭据无效' })
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 65536) throw Error('请求过大')
        chunks.push(chunk)
      }
      const data = JSON.parse(Buffer.concat(chunks).toString())
      if (
        closed ||
        signal.aborted ||
        data.sessionId !== identity.sessionId ||
        data.requestId !== identity.requestId ||
        typeof data.name !== 'string'
      )
        return reply(403, { error: '轮次已失效' })
      const callId = track(data.callId)
      watchResponse(res, disconnectPlan)
      const value = await invoke(data.name, data.args, { callId })
      reply(200, { value })
    } catch (e) {
      reply(400, { error: (e instanceof Error ? e.message : '工具参数无效').slice(0, 300) })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const close = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    server.close()
    server.closeAllConnections()
  }
  const addr = server.address()
  if (!addr || typeof addr === 'string' || signal.aborted) {
    close()
    throw Error('工具桥未启动')
  }
  signal.addEventListener('abort', close, { once: true })
  return { credentials: { port: addr.port, token }, close }
}
