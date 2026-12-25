import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import type { McpConnection } from '../../shared/mcp'

type Packet = { jsonrpc: '2.0'; id?: number; method: string; params?: unknown }
export interface McpTransport {
  exchange(packet: Packet, signal: AbortSignal): Promise<unknown>
  close(): void
}
// An 8 MiB picture occupies ~10.7 MiB on the wire. Keep discovery small.
const frameLimit = (packet?: Packet) => (packet?.method === 'tools/call' ? 12 : 2) * 1024 * 1024
const protocolError = () => Error('MCP 服务响应无效或超过上限')
const lost = () => Error('MCP 服务已断开')
function decode(text: string) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    throw protocolError()
  }
  if (!message || message.jsonrpc !== '2.0' || typeof message !== 'object') throw protocolError()
  return message
}
function reply(packet: Packet, message: ReturnType<typeof decode>) {
  if (message.id !== packet.id || message.error || !Object.hasOwn(message, 'result'))
    throw Error('MCP 请求失败，请检查服务与参数')
  return message.result
}
function answer(message: ReturnType<typeof decode>) {
  if (typeof message.id !== 'string' && typeof message.id !== 'number') throw protocolError()
  return JSON.stringify({
    jsonrpc: '2.0',
    id: message.id,
    ...(message.method === 'ping'
      ? { result: {} }
      : { error: { code: -32601, message: 'Unsupported request' } }),
  })
}

// Standard Windows Node installs provide npx.cmd, not a native executable.
// Bypass that wrapper (not arbitrary batch files) and preserve argv exactly.
function launchArgs(command: string, args: string[]): [string, string[]] {
  if (process.platform === 'win32' && /^npx(?:\.cmd)?$/i.test(basename(command))) {
    const dirs = isAbsolute(command) ? [dirname(command)] : (process.env.PATH ?? '').split(delimiter)
    for (const path of dirs) {
      const dir = path.replace(/^"|"$/g, '')
      if (!isAbsolute(dir) || /^[/\\]{2}/.test(dir)) continue
      if (!isAbsolute(command) && existsSync(join(dir, 'npx.exe'))) break
      if (!existsSync(join(dir, 'npx.cmd'))) continue
      const entry = join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js')
      if (!existsSync(entry)) break
      const node = join(dir, 'node.exe')
      return [existsSync(node) ? node : 'node.exe', [entry, ...args]]
    }
  }
  return [command, args]
}

// One serial client per selected server and turn. No shell interpolation, no
// inherited API tokens, no stdout/stderr or command arguments in user errors.
export function stdio({ config, secrets }: McpConnection): McpTransport {
  if (config.transport !== 'stdio') throw protocolError()
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'LANG',
  ])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  const [command, args] = launchArgs(config.command, secrets.args ?? [])
  const child = spawn(command, args, {
    cwd: homedir(),
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
    env: { ...env, ...secrets.env },
  })
  let closed = false,
    buffer = ''
  let pending: { packet: Packet; resolve: (v: unknown) => void; reject: (e: Error) => void } | undefined
  function close() {
    if (closed) return
    closed = true
    pending?.reject(lost())
    pending = undefined
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  child.on('error', close)
  child.once('exit', close)
  child.stdin.on('error', close)
  child.stdout.once('error', close).once('end', close)
  child.stderr.on('error', () => {}).resume()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    if (closed) return
    buffer += chunk
    try {
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const maxFrame = frameLimit(pending?.packet)
        if (end > maxFrame || Buffer.byteLength(buffer.slice(0, end)) > maxFrame) throw protocolError()
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (!line) continue
        const message = decode(line)
        if (message.method) {
          if (message.id !== undefined) child.stdin.write(answer(message) + '\n')
          continue
        }
        if (!pending || pending.packet.id !== message.id) continue
        const request = pending
        pending = undefined
        try {
          request.resolve(reply(request.packet, message))
        } catch {
          request.reject(Error('MCP 请求失败，请检查服务与参数'))
        }
      }
      if (buffer.length > frameLimit(pending?.packet)) throw protocolError()
    } catch {
      close()
    }
  })
  return {
    close,
    async exchange(packet, signal) {
      signal.throwIfAborted()
      if (closed || pending) throw lost()
      const abort = () => close()
      signal.addEventListener('abort', abort, { once: true })
      try {
        return await new Promise((resolve, reject) => {
          if (packet.id !== undefined) pending = { packet, resolve, reject }
          child.stdin.write(JSON.stringify(packet) + '\n', (e) => {
            if (e) reject(lost())
            else if (packet.id === undefined) resolve(undefined)
          })
        })
      } finally {
        signal.removeEventListener('abort', abort)
      }
    },
  }
}

async function response(res: Response, packet: Packet, respond: (body: string) => Promise<void>) {
  const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (!res.body || (type !== 'application/json' && type !== 'text/event-stream')) {
    void res.body?.cancel().catch(() => {})
    throw protocolError()
  }
  const reader = res.body.getReader(),
    decoder = new TextDecoder()
  let buffer = '',
    size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      size += value?.byteLength ?? 0
      if (size > frameLimit(packet)) throw protocolError()
      buffer += decoder.decode(value, { stream: !done })
      if (type === 'application/json') {
        if (done) return reply(packet, decode(buffer))
        continue
      }
      if (done) buffer += '\n\n'
      for (;;) {
        const divider = /\r?\n\r?\n/.exec(buffer)
        if (!divider) break
        const frame = buffer.slice(0, divider.index)
        buffer = buffer.slice(divider.index + divider[0].length)
        const data = frame
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        const message = decode(data)
        if (message.method && message.id !== undefined) await respond(answer(message))
        if (!message.method && message.id === packet.id) return reply(packet, message)
      }
      if (done) throw lost()
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

// Streamable HTTP POST can finish with JSON or leave an SSE socket open.
// End at the matching id, not EOF. The session never crosses actor boundaries.
export function streamable({ config, secrets }: McpConnection): McpTransport {
  if (config.transport !== 'http') throw protocolError()
  const headers = new Headers(secrets.headers)
  headers.set('Accept', 'application/json, text/event-stream')
  headers.set('Content-Type', 'application/json')
  if (secrets.token) headers.set('Authorization', 'Bearer ' + secrets.token)
  let closed = false
  return {
    close() {
      if (closed) return
      closed = true
      if (headers.has('Mcp-Session-Id'))
        void fetch(config.url, {
          method: 'DELETE',
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        })
          .then((r) => r.body?.cancel())
          .catch(() => {})
    },
    async exchange(packet, signal) {
      signal.throwIfAborted()
      if (closed) throw lost()
      const res = await fetch(config.url, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal,
        body: JSON.stringify(packet),
      })
      if (!res.ok || packet.id === undefined) {
        void res.body?.cancel().catch(() => {})
        if (!res.ok) throw lost()
        return
      }
      const result = await response(res, packet, async (body) => {
        const ack = await fetch(config.url, { method: 'POST', headers, redirect: 'error', signal, body })
        void ack.body?.cancel().catch(() => {})
        if (!ack.ok) throw lost()
      })
      if (packet.method === 'initialize') {
        const session = res.headers.get('Mcp-Session-Id')
        if (session) {
          if (!/^[\x21-\x7e]{1,1024}$/.test(session)) throw protocolError()
          headers.set('Mcp-Session-Id', session)
        }
        if (!/^\d{4}-\d\d-\d\d$/.test(result?.protocolVersion)) throw protocolError()
        headers.set('MCP-Protocol-Version', result.protocolVersion)
      }
      return result
    },
  }
}
