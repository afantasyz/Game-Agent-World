import { createServer } from 'node:http'
import { once } from 'node:events'
import { timingSafeEqual, randomBytes } from 'node:crypto'
import { toolSpecsFor } from '../../core/tools/schema'
import { worldToolsVersion } from '../../shared/constants'
import { trackCalls, watchResponse, type Invoke } from '../adapters/bridge'

// Stateless Streamable HTTP: a JSON response for each POST, no server-initiated SSE.
export async function openMcp(
  signal: AbortSignal,
  invoke: Invoke,
  disconnectPlan?: () => void,
  timeoutMs = 0,
) {
  signal.throwIfAborted()
  const toolSpecs = toolSpecsFor(timeoutMs > 0)
  const track = trackCalls()
  const token = 'Bearer ' + randomBytes(32).toString('hex'),
    expected = Buffer.from(token)
  const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
    const reply = (code: number, body?: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(body === undefined ? undefined : JSON.stringify(body))
    }
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reply(401)
    if (req.url !== '/mcp' || req.headers.origin || signal.aborted) return reply(403)
    if (req.method !== 'POST') return reply(405)
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > 65536) return reply(413)
        chunks.push(part)
      }
      const { jsonrpc, method, id, params } = JSON.parse(Buffer.concat(chunks).toString())
      if (jsonrpc !== '2.0' || typeof method !== 'string') return reply(400)
      if (id === undefined) return reply(202)
      if (typeof id !== 'number' && typeof id !== 'string') return reply(400)
      const result = (data: unknown) => reply(200, { jsonrpc, id, result: data })
      switch (method) {
        case 'initialize':
          return result({
            protocolVersion: params?.protocolVersion ?? '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'agent-world', version: worldToolsVersion },
          })
        case 'ping':
          return result({})
        case 'tools/list':
          return result({ tools: toolSpecs })
        case 'tools/call': {
          try {
            signal.throwIfAborted()
            if (!toolSpecs.some((s) => s.name === params?.name)) throw Error('未知游戏工具')
            // Numeric and textual JSON-RPC ids are distinct, even 1 and "1".
            const callId = track(JSON.stringify(id))
            watchResponse(res, disconnectPlan)
            const value = await invoke(params.name, params.arguments ?? {}, { callId, timeoutMs })
            return result({ content: [{ type: 'text', text: JSON.stringify(value) }] })
          } catch (e) {
            return result({
              isError: true,
              content: [{ type: 'text', text: e instanceof Error ? e.message.slice(0, 240) : '工具失败' }],
            })
          }
        }
        default:
          return reply(200, { jsonrpc, id, error: { code: -32601, message: 'Method not found' } })
      }
    } catch {
      reply(400)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const close = () => {
    signal.removeEventListener('abort', close)
    server.close()
    server.closeAllConnections()
  }
  const addr = server.address()
  if (!addr || typeof addr === 'string' || signal.aborted) {
    close()
    throw Error('本轮 MCP 已取消')
  }
  signal.addEventListener('abort', close, { once: true })
  return {
    config: {
      name: 'agent-world',
      type: 'http',
      url: 'http://127.0.0.1:' + addr.port + '/mcp',
      headers: [{ name: 'Authorization', value: token }],
    },
    close,
  }
}
