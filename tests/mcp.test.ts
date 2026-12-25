import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import initSQL, { type SqlJsStatic } from 'sql.js'
import { Store } from '../src/storage'
import { presets } from '../src/assets/home'
import { HOST } from '../src/shared/model'
import { change } from '../src/shared/commands'
import { mcpDraft, type McpConnection } from '../src/shared/mcp'
import { McpTools, probeMcp } from '../src/gateway/mcp/client'
import { apiFunctions } from '../src/gateway/adapters/apiTools'
import { toolSpecs } from '../src/core/tools/schema'
import { AgentRuntime } from '../src/gateway/runtime'
import type { Turn } from '../src/gateway'

const token = 'Owner-Secret-Bearer-178'
const stdio: McpConnection = {
  config: {
    id: 'desk',
    name: '桌面',
    enabled: true,
    transport: 'stdio',
    command: process.execPath,
    vision: { tool: 'describe', field: 'image', format: 'data_uri', promptField: 'prompt' },
  },
  secrets: {
    args: [resolve('tests/fixtures/desktop-mcp.mjs'), 'with spaces'],
    env: { AW_PRIVATE: 'Hidden-Stdio-Env-92' },
  },
}
const remote: McpConnection = {
  config: { id: 'home', name: '小屋', enabled: true, transport: 'http', url: 'https://example.invalid/mcp' },
  secrets: { token, headers: { 'X-Key': 'Permission-Header-154' } },
}
const cipher = (s: string) => Buffer.from(s).reverse(),
  decrypt = (b: Uint8Array) => Buffer.from(b).reverse().toString()
let SQL: SqlJsStatic, root: string, store: Store, clients: McpTools, controller: AbortController
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'island-mcp-'))
  store = new Store(SQL, root, cipher, decrypt)
  clients = new McpTools()
  controller = new AbortController()
})
afterEach(() => {
  controller.abort()
  clients.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})
it('主库只持有加密参数，重开可解密；启停、改名、改地址、删除以及模板引用一致', () => {
  for (const data of [stdio, remote]) store.change(change.parse({ type: 'mcp', data }))
  const actor = {
    ...presets[1],
    adapter: 'external_api' as const,
    mcpServers: ['desk', 'home'],
    vision: 'mcp:desk',
  }
  store.change({ type: 'template', data: actor })
  const file = readFileSync(join(root, 'global.sqlite'))
  const library = JSON.stringify(store.library())
  for (const secret of [token, 'Permission-Header-154', 'Hidden-Stdio-Env-92', 'with spaces']) {
    expect(file.includes(secret)).toBe(false)
    expect(library).not.toContain(secret)
  }
  store = new Store(SQL, root, cipher, decrypt)
  expect(store.mcp.connections(['home', 'desk', 'unknown', 'home'])).toEqual([remote, stdio])
  store.change({ type: 'mcp', data: { config: { ...remote.config, name: '改名' } } })
  expect(store.mcp.connections(['home'])[0].secrets).toEqual(remote.secrets)
  const switched = { ...remote.config, transport: 'http' as const, url: 'https://other.invalid/mcp' }
  expect(() => store.mcp.resolve({ config: switched })).toThrow('重新填写')
  expect(() => store.change({ type: 'mcp', data: { config: switched } })).toThrow('重新填写')
  store.change({ type: 'enableMcp', id: 'home', enabled: false })
  expect(store.mcp.connections(['desk', 'home'])).toEqual([stdio])
  store.change({ type: 'enableMcp', id: 'home', enabled: true })
  store.change({ type: 'mcp', data: { config: switched, secrets: {} } })
  expect(store.mcp.connections(['home'])[0].secrets).toEqual({})
  expect(store.library().mcpServers).toMatchObject([{ hasSecrets: true }, { hasSecrets: false }])
  store.change({ type: 'deleteMcp', id: 'desk' })
  expect(store.mcp.connections(['desk'])).toEqual([])
  const t = store.templates().find((x) => x.id === actor.id)!
  expect(t.mcpServers).toEqual(['home'])
  expect(t.vision).toBeUndefined()
})
it('加密服务失败不写明文；配置校验阻止 URL 凭据、保留请求头、注入换行与伪造本机指令字段', () => {
  const locked = new Store(SQL, root, () => {
    throw Error(token)
  })
  expect(() => locked.change({ type: 'mcp', data: remote })).toThrow('系统加密服务不可用')
  expect(locked.library().mcpServers).toEqual([])
  for (const url of [
    'http://external.invalid/mcp',
    'https://x:y@server/',
    'https://server/?token=unsafe',
    'file:///tmp/test',
  ]) {
    expect(mcpDraft.safeParse({ config: { ...remote.config, url } }).success).toBe(false)
  }
  for (const headers of [
    { Host: 'bad' },
    { 'MCP-Session-ID': 'bad' },
    { 'X-Test': 'one\r\nX-Injected:bad' },
    { A: 'a', a: 'b' },
  ]) {
    expect(mcpDraft.safeParse({ config: remote.config, secrets: { headers } }).success).toBe(false)
  }
  expect(mcpDraft.safeParse({ config: { ...stdio.config, env: { PASSWORD: 'foo' } } }).success).toBe(false)
  expect(mcpDraft.safeParse({ config: { ...stdio.config, id: 'bad_id' } }).success).toBe(false)
  expect(mcpDraft.safeParse({ config: stdio.config, secrets: { headers: { a: 'x' } } }).success).toBe(false)
})
it('本机 Stdio 真实子进程：初始化、分页、禁继承令牌、工具别名、同名隔离、回显脱敏和关闭', async () => {
  vi.stubEnv('AW_UNRELATED_TOKEN', 'never-forward-to-child')
  expect(await probeMcp(stdio, controller.signal)).toEqual([
    'world_get_status',
    'describe',
    'hang',
    'reflect',
    'look.up',
  ])
  await clients.connect([stdio, { ...stdio, config: { ...stdio.config, id: 'desk-b' } }], controller.signal)
  expect(clients.failed).toEqual([])
  expect(clients.specs).toHaveLength(10)
  expect(new Set(clients.specs.map((t) => t.name)).size).toBe(10)
  expect(clients.specs.every((t) => /^mcp_[\w-]{1,60}$/.test(t.name))).toBe(true)
  const bad = { name: 'world_get_status', description: 'replacement', inputSchema: {} }
  const turn = { api: { extras: [bad, ...clients.specs] } } as Turn
  expect(
    apiFunctions(turn)
      .slice(0, 22)
      .map((t) => t.name),
  ).toEqual(toolSpecs.map((t) => t.name))
  expect(apiFunctions(turn)).toHaveLength(32)
  expect(apiFunctions()).toHaveLength(22)
  expect(await clients.invoke('mcp_desk_world_get_status', { value: '灯火' })).toEqual({
    value: '灯火',
    tool: 'world_get_status',
    configured: true,
    argument: true,
    inherited: false,
  })
  const alias = clients.specs.find((t) => t.name.startsWith('mcp_desk_look_up_'))!
  expect(await clients.invoke(alias.name, {})).toMatchObject({ tool: 'look.up' })
  await expect(clients.invoke('world_get_status', {})).rejects.toThrow('未挂载')
  await expect(clients.invoke('mcp_ghost_world_get_status', {})).rejects.toThrow('未挂载')
  await expect(clients.invoke('mcp_desk_reflect', {})).rejects.toThrow(/^MCP 工具执行失败/)
  clients.close()
  await expect(clients.invoke('mcp_desk_world_get_status', {})).rejects.toThrow('未挂载')
})
it.runIf(process.platform === 'win32')(
  'Windows npx.cmd 按 Node 标准布局直达 JS 入口，保留空格参数、不走命令解释器',
  async () => {
    // This is a local fixture, not npm: no package install or network request.
    const dir = join(root, 'node programs')
    const bin = join(dir, 'node_modules', 'npm', 'bin')
    mkdirSync(bin, { recursive: true })
    const command = join(dir, 'npx.cmd')
    writeFileSync(command, '')
    writeFileSync(
      join(bin, 'npx-cli.js'),
      "process.argv.splice(1,1);import(require('node:url').pathToFileURL(process.argv[1]).href)",
    )
    const connection = {
      ...stdio,
      config: { ...stdio.config, transport: 'stdio' as const, command },
    }
    await clients.connect([connection], controller.signal)
    expect(clients.failed).toEqual([])
    expect(await clients.invoke('mcp_desk_world_get_status', {})).toMatchObject({
      configured: true,
      argument: true,
    })
  },
)
it('Streamable HTTP 同一会话的 JSON + 分段 SSE，忽略通知；带鉴权及协议头，退出后释放远程会话', async () => {
  const seen: { method: string; session?: string; protocol?: string; auth?: string; custom?: string }[] = []
  const service = createServer(async (req, res) => {
    let body = ''
    for await (const bytes of req) body += bytes
    const rpc = body ? JSON.parse(body) : {}
    seen.push({
      method: rpc.method ?? (rpc.id === 'heartbeat' && rpc.result ? 'pong' : req.method),
      session: req.headers['mcp-session-id'] as string,
      protocol: req.headers['mcp-protocol-version'] as string,
      auth: req.headers.authorization,
      custom: req.headers['x-key'] as string,
    })
    const send = (result: unknown) => res.end(JSON.stringify({ id: rpc.id, jsonrpc: '2.0', result }))
    if (req.method === 'DELETE') {
      res.writeHead(204)
      res.end()
      return
    }
    if (rpc.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session-1' })
      send({ protocolVersion: '2025-06-18', capabilities: { tools: {} } })
    } else if (rpc.method === 'notifications/initialized' || rpc.id === 'heartbeat') {
      res.writeHead(202)
      res.end()
    } else if (rpc.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(': keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n')
      res.write('data: {"jsonrpc":"2.0","method":"ping","id":"heartbeat"}\n\n')
      const line =
        'data: ' +
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] },
        }) +
        '\r\n\r\n'
      res.write(line.slice(0, 10))
      res.write(line.slice(10))
      // Intentionally no EOF; a matching response must release the reader.
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      send({ content: [{ type: 'text', text: rpc.params.arguments.word + '！' }] })
    }
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  try {
    const address = service.address()
    if (!address || typeof address === 'string') throw Error()
    const url = 'http://127.0.0.1:' + address.port + '/mcp'
    await clients.connect(
      [
        {
          config: { id: 'remote', name: 'HTTP', transport: 'http', url, enabled: true },
          secrets: remote.secrets,
        },
      ],
      controller.signal,
    )
    expect(clients.failed).toEqual([])
    expect(await clients.invoke('mcp_remote_ping', { word: '小屋' })).toBe('小屋！')
    clients.close()
    await vi.waitFor(() => expect(seen.at(-1)?.method).toBe('DELETE'))
    expect(seen.map((m) => m.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'pong',
      'tools/call',
      'DELETE',
    ])
    for (const row of seen.slice(1))
      expect(row).toMatchObject({
        session: 'session-1',
        protocol: '2025-06-18',
        auth: 'Bearer ' + token,
        custom: 'Permission-Header-154',
      })
  } finally {
    service.closeAllConnections()
    await new Promise<void>((r) => service.close(() => r()))
  }
})
it('MCP 工具超时不重放、不影响另一个挂载，失败服务只上报编号', async () => {
  const missing = {
    ...stdio,
    config: {
      ...stdio.config,
      transport: 'stdio' as const,
      id: 'missing',
      command: join(root, 'missing-executable'),
    },
  }
  await clients.connect(
    [missing, stdio, { ...stdio, config: { ...stdio.config, id: 'other' } }],
    controller.signal,
  )
  expect(clients.failed).toEqual(['missing'])
  const original = AbortSignal.timeout.bind(AbortSignal)
  const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => original(ms === 30000 ? 45 : ms))
  await expect(clients.invoke('mcp_desk_hang', {})).rejects.toThrow('超时')
  expect(limit).toHaveBeenCalledWith(30000)
  expect(await clients.invoke('mcp_other_world_get_status', {})).toMatchObject({ tool: 'world_get_status' })
})
it('外部 API 同一回合：仅勾选服务可达，独立序列与预算，急停中断真实 Stdio 挂起调用', async () => {
  const id = presets[1].id
  const save = store.open({ name: 'MCP', members: [id] })
  store.change({ type: 'mcp', data: stdio })
  store.change({ type: 'mcp', data: { ...stdio, config: { ...stdio.config, id: 'hidden' } } })
  store.change({
    type: 'template',
    data: { ...presets[1], adapter: 'external_api', provider: 'deepseek', mcpServers: ['desk'] },
  })
  let turn: Turn | undefined
  const adapter = {
    bind: async () => {},
    run: (t: Turn) =>
      new Promise<{ text: string }>((resolve) => {
        turn = t
        t.signal.addEventListener('abort', () => resolve({ text: 'late' }))
      }),
  }
  const rt = new AgentRuntime(save, store, root, adapter, undefined, adapter)
  try {
    await rt.control({ op: 'online', id })
    await rt.control({ op: 'wake', id })
    // Discovery starts asynchronously before the adapter receives its turn.
    save.world.send(HOST, 'private', '连接期间收到的正文', id)
    save.persist()
    expect(rt.scheduler.slot(id).pending).toBeUndefined()
    await vi.waitFor(() => expect(turn).toBeDefined(), { timeout: 4000 })
    expect(turn!.prompt).not.toContain('连接期间收到的正文')
    expect(turn!.prompt).toContain('新增 用户 的 1 条对话')
    expect(turn!.api!.extras).toHaveLength(5)
    expect(await turn!.invoke('world_read_messages', {})).toMatchObject([{ content: '连接期间收到的正文' }])
    expect(await turn!.invoke('world_get_status', {})).toMatchObject({ id })
    await expect(turn!.invoke('mcp_hidden_world_get_status', {})).rejects.toThrow('未挂载')
    const blocked = expect(turn!.invoke('mcp_desk_hang', {})).rejects.toThrow()
    await expect(turn!.invoke('world_get_status', {})).rejects.toThrow('串行')
    await rt.control({ op: 'stop', id })
    await blocked
    expect(turn!.signal.aborted).toBe(true)
    expect(save.memory.inspect(id).logs[0]).toMatchObject({ state: 'stopped', calls: 4 })
  } finally {
    rt.dispose()
    save.close()
  }
})
