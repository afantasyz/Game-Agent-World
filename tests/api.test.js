import { beforeAll, beforeEach, afterEach, it, expect, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import initSQL from 'sql.js'
import { presets } from '../src/assets/home'
import { providers } from '../src/shared/providers'
import { Store } from '../src/storage'
import { AgentRuntime } from '../src/gateway/runtime'
import { ApiAdapter, endpoint } from '../src/gateway/adapters/api'
import { HOST } from '../src/shared/model'

const [whale, id] = presets.map((t) => t.id),
  secret = 'UNIT-TEST-SECRET-12345'
let root, store, save, SQL, server, api, rt, requests, queue, base
const encode = (s) => Buffer.from(s).reverse(),
  decode = (b) => Buffer.from(b).reverse().toString()
beforeAll(async () => {
  SQL = await initSQL()
})
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'api-test-'))
  store = new Store(SQL, root, encode, decode)
  save = store.open({ name: '测试', members: [whale, id] })
  requests = []
  queue = []
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push({
      path: req.url,
      method: req.method,
      headers: req.headers,
      body: raw ? JSON.parse(raw) : undefined,
      auth: req.headers.authorization,
    })
    const reply = queue.shift() ?? { code: 500 }
    if (typeof reply === 'function') return reply(res)
    res.writeHead(reply.code ?? 200, { 'Content-Type': 'application/json', ...(reply.headers ?? {}) })
    res.end(JSON.stringify(reply))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
  // Preserve the adapter's production URL checks; only transport is routed to the loopback server.
  api = new ApiAdapter(
    (t) => store.apiKey(t),
    (url, init) => {
      expect(init.redirect).toBe('error')
      return fetch(base + new URL(url).pathname, init)
    },
  )
})
afterEach(async () => {
  rt?.dispose()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  save.close()
  rmSync(root, { recursive: true, force: true })
})
function config(provider, overrides = {}) {
  const { model, endpoint } = providers[provider]
  const data = { ...presets[1], model, endpoint, adapter: 'external_api', provider, ...overrides }
  store.change({ type: 'template', data, key: secret })
  return data
}
const dsh = { bind: async () => {}, run: async () => ({ text: '收到' }) }
async function start(adapter = dsh) {
  rt = new AgentRuntime(save, store, root, adapter, undefined, api)
  await rt.control({ op: 'online', id })
}
async function wake() {
  const before = save.memory.inspect(id).logs.length
  await rt.control({ op: 'wake', id })
  await vi.waitFor(() => expect(save.memory.inspect(id).logs.length).toBe(before + 1), { timeout: 4000 })
  return save.memory.inspect(id).logs[0]
}
const chat = (content, tool_calls) => ({
  usage: { prompt_tokens: 5, completion_tokens: 2 },
  choices: [{ message: { role: 'assistant', reasoning_content: 'private-reasoning', content, tool_calls } }],
})
const call = (id, name, args = {}) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})
const response = (id, text) => ({
  id,
  output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
})
const expired = {
  code: 400,
  error: { code: 'conversation_not_found', message: 'Conversation id not found' },
}
it.each(['deepseek', 'qwen'])(
  'A15 %s：同批仅末条发言承载等待，原调用 ID 和两条真实回执均保留',
  async (provider) => {
    const t = config(provider)
    expect(api.autoWaitMs(t)).toBe(310000)
    const messages = ['我回来了', '今晚去钓鱼吗？'].map((content, i) =>
      call('send' + i, 'world_send_message', {
        content,
        scope: 'private',
        target_id: HOST,
        after: 'wait',
      }),
    )
    const responses = provider === 'qwen'
    if (responses)
      queue.push(
        { id: 'conv_auto' },
        {
          id: 'r1',
          output: messages.map((c) => ({ type: 'function_call', call_id: c.id, ...c.function })),
        },
        response('r2', '收到'),
      )
    else queue.push(chat(null, messages), chat('收到'))
    await start()
    await rt.control({ op: 'wake', id })
    await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).autoWait).toBeDefined())
    expect(save.world.state.msgSeq).toBe(2)
    expect(requests).toHaveLength(responses ? 2 : 1)
    save.world.send(HOST, 'private', '我去！', id)
    save.persist()
    rt.tick()
    await vi.waitFor(() => expect(save.memory.inspect(id).logs[0]?.state).toBe('complete'))
    const [first, next] = requests.slice(-2).map((r) => r.body)
    expect((responses ? first.tools[9] : first.tools[9].function).parameters.properties.after).toBeDefined()
    const results = responses ? next.input : next.messages.filter((m) => m.role === 'tool')
    expect(results.map((m) => m.tool_call_id ?? m.call_id)).toEqual(['send0', 'send1'])
    const [one, two] = results.map((m) => JSON.parse(m.output ?? m.content))
    expect(one.msg_seq).toBe(1)
    expect(one).not.toHaveProperty('_wait')
    expect(two).toMatchObject({ msg_seq: 2, _wait: { status: 'event', messages: [{ content: '我去！' }] } })
    expect(save.memory.inspect(id).counts.messages).toBe(0)
  },
)

it('A14 已失败的同批操作阻止末步强制等待；Chat 折叠旧帧而非相应行动回执', async () => {
  const template = config('deepseek')
  const batch = [
    call('bad', 'world_get_status'),
    call('say', 'world_send_message', { content: '还在吗？', after: 'wait' }),
  ]
  queue.push(chat(null, batch))
  for (let i = 0; i < 12; i++)
    queue.push(chat(null, [call('step' + i, 'world_interact', { action: 'minigame' })]))
  queue.push(chat('结束'))
  const invoke = vi.fn(async (_name, _args, meta) => {
    if (meta.callId === 'bad') throw Error('目标不存在')
    if (meta.callId === 'say') return { msg_seq: 1 }
    return {
      command: 'end',
      turn: meta.callId,
      acted: true,
      _wait: { status: 'event', causes: ['turn'], frame: { providers_diff: [{ body: '活动棋盘' }] } },
    }
  })
  await api.run({
    api: { template, history: [] },
    rules: '规则',
    prompt: '出发',
    phase: () => 'focus',
    autoWait: true,
    signal: new AbortController().signal,
    progress: () => {},
    invoke,
  })
  expect(invoke.mock.calls[0][2]).toMatchObject({
    batchId: '1',
    batchTail: false,
    remainingBatches: 119,
    timeoutMs: 310000,
  })
  expect(invoke.mock.calls[1][2]).toMatchObject({ batchId: '1', batchTail: true, batchSucceeded: false })
  expect(invoke.mock.calls[2][2]).toMatchObject({ batchId: '2', batchTail: true, batchSucceeded: true })
  const steps = requests.at(-1).body.messages.filter((m) => m.tool_call_id?.startsWith('step'))
  expect(steps).toHaveLength(12)
  for (const [i, row] of steps.entries()) {
    const receipt = JSON.parse(row.content)
    expect(receipt).toMatchObject({
      turn: 'step' + i,
      command: 'end',
      acted: true,
      _wait: { causes: ['turn'] },
    })
    expect(row.tool_call_id).toBe(receipt.turn)
    expect(row.content).toContain(i < 2 ? '折叠' : '活动棋盘')
    if (i < 2) expect(row.content).not.toContain('活动棋盘')
  }
})
it('DeepSeek 多工具配对、保留同轮 reasoning_content、预算用尽仅保留 +1 豁免、密钥隔离', async () => {
  const t = config('deepseek', { budget: 2 })
  expect(endpoint(t)).toBe('https://api.deepseek.com/chat/completions')
  expect(store.apiKey(t)).toBe(secret)
  expect(readFileSync(join(root, 'global.sqlite')).includes(secret)).toBe(false)
  expect(JSON.stringify(store.library())).not.toContain(secret)
  queue.push(
    chat(null, [
      call('a', 'world_read_messages'),
      call('b', 'world_observe_image', { source: 'screenshot' }),
    ]),
    chat('回家了'),
  )
  await start()
  const log = await wake()
  expect(log).toMatchObject({ state: 'complete', summary: '回家了', calls: 2, usage: { total: 14 } })
  expect(requests).toHaveLength(2)
  expect(requests[0].auth).toBe('Bearer ' + secret)
  expect(requests[0].body.tools).toHaveLength(22)
  const b = requests[1].body
  expect(b.tools.map((t) => t.function.name)).toEqual(['world_enter_idle', 'world_enter_focus'])
  expect(b.messages[2]).toMatchObject({
    role: 'assistant',
    reasoning_content: 'private-reasoning',
    tool_calls: [
      call('a', 'world_read_messages'),
      call('b', 'world_observe_image', { source: 'screenshot' }),
    ],
  })
  expect(b.messages.slice(3, 5).map((m) => m.tool_call_id)).toEqual(['a', 'b'])
  expect(b.messages[4].content).toContain('world_observe_area')
  expect(JSON.stringify(save.memory.inspect(id))).not.toContain('private-reasoning')
  queue.push(chat('你好'))
  await wake()
  expect(requests[2].body.messages[1].content).toContain('回家了')
  expect(requests[2].body.messages).toHaveLength(2)
  const next = { ...t, provider: 'openai_compat', endpoint: base }
  expect(store.apiKey(next)).toBe('')
  store.change({ type: 'template', data: next })
  expect(store.templates().find((a) => a.id === id).hasKey).toBe(false)
})
it('Qwen 创建 conversation、同轮工具配对和跨轮复用，失效从 L4 重建一次，新建会话清空 ID', async () => {
  config('qwen')
  queue.push(
    { id: 'conv_1', object: 'conversation' },
    {
      id: 'r1',
      output: [{ type: 'function_call', name: 'world_get_status', call_id: 'pair', arguments: '{}' }],
    },
    response('r2', '好'),
  )
  await start()
  expect((await wake()).state).toBe('complete')
  expect(requests[0]).toMatchObject({ path: '/compatible-mode/v1/conversations', body: {}, method: 'POST' })
  expect(requests[1].body.tools[0]).toMatchObject({ type: 'function', name: 'world_observe_area' })
  expect(requests[1].body.conversation).toBe('conv_1')
  expect(requests[2].body).toMatchObject({
    conversation: 'conv_1',
    input: [{ type: 'function_call_output', call_id: 'pair' }],
  })
  expect(save.memory.session(id).responseId).toBe('conv_1')
  save.memory.notebook(id, { op: 'replace', content: '明天读书' })
  queue.push(expired, { id: 'conv_2' }, response('r3', '早安'))
  expect((await wake()).state).toBe('complete')
  expect(requests[3].body.conversation).toBe('conv_1')
  expect(requests[3].body.input[0].content).not.toContain('最近回合摘要')
  expect(requests[4].path).toBe('/compatible-mode/v1/conversations')
  expect(requests[5].body.conversation).toBe('conv_2')
  expect(requests[5].body.instructions).toContain('明天读书')
  expect(requests[5].body.input[0].content).toContain('最近回合摘要')
  expect(requests.every((r) => !('previous_response_id' in r.body))).toBe(true)
  expect(save.memory.session(id).responseId).toBe('conv_2')
  await rt.control({ op: 'rebuild', id })
  expect(save.memory.session(id).responseId).toBeUndefined()
})
it('Qwen 发送消息后断链不重放，失败保留游标', async () => {
  config('qwen')
  queue.push(
    { id: 'conv_1' },
    response('start', '开始'),
    {
      id: 'r1',
      output: [
        {
          type: 'function_call',
          name: 'world_send_message',
          call_id: 'send',
          arguments: '{"content":"听到了","after":"continue"}',
        },
      ],
    },
    expired,
  )
  await start()
  expect((await wake()).state).toBe('complete')
  expect((await wake()).state).toBe('failed')
  expect(requests).toHaveLength(4)
  expect(save.memory.session(id).responseId).toBeUndefined()
  expect(save.logs({ kind: 'messages' }).filter((m) => m.content === '听到了')).toHaveLength(1)
})
it('兼容接口允许本地 HTTP，探测不带上下文，重定向中止', async () => {
  const t = config('openai_compat', { model: 'local', endpoint: base + '/v1/' })
  expect(endpoint(t)).toBe(base + '/v1/chat/completions')
  for (const bad of [
    'http://example.org',
    'http://localhost.example.org',
    'https://key@example.org',
    'https://x/?key=1',
  ])
    expect(() => endpoint({ ...t, endpoint: bad })).toThrow()
  queue.push(chat('OK'), { code: 302, headers: { Location: base + '/redirect' } })
  await api.probe(t)
  expect(requests[0].body.messages).toEqual([{ role: 'user', content: 'Reply OK' }])
  expect(requests[0].body.tools).toBeUndefined()
  await expect(api.probe(t)).rejects.toThrow()
  expect(requests).toHaveLength(2)
})
it('同档 DSH + 兼容 API 并发，互相私聊触发自动连击熔断', async () => {
  store.change({ type: 'settings', data: { ...store.settings(), guard: true, limit: 1 } })
  config('openai_compat', { model: 'local', endpoint: base, limit: 1, cooldown: 1 })
  store.change({ type: 'template', data: { ...presets[0], limit: 1, cooldown: 1 } })
  const reply = vi.fn(async (t) => {
    await t.invoke('world_send_message', { scope: 'private', target_id: id, content: '一起玩吗' })
    return { text: '说完了' }
  })
  const answer = () =>
    chat(null, [
      call('reply', 'world_send_message', {
        scope: 'private',
        target_id: whale,
        content: '来啦',
        after: 'continue',
      }),
    ])
  queue.push(answer(), chat('已答'), answer(), chat('已答'))
  await start({ ...dsh, run: reply })
  await rt.control({ op: 'online', id: whale })
  expect(save.world.online.size).toBe(2)
  await Promise.all([whale, id].map((id) => rt.control({ op: 'wake', id })))
  await vi.waitFor(() => expect(save.memory.inspect(id).logs[0]?.state).toBe('complete'))
  // Both residents have pending private messages. Move only the scheduler's deadlines forward.
  for (const a of [whale, id]) {
    const slot = rt.scheduler.slot(a)
    if (!slot.pending) {
      save.world.send(a === whale ? id : whale, 'private', '再见', a)
      save.persist()
    }
    slot.pending.due = 0
    slot.last = 0
  }
  rt.tick()
  await vi.waitFor(() => expect(save.memory.inspect(id).logs.length).toBe(2))
  expect(reply).toHaveBeenCalledTimes(2)
  expect(rt.scheduler.slot(whale).fused).toBe(true)
  expect(rt.scheduler.slot(id).fused).toBe(true)
  save.world.send(HOST, 'private', '停一下', whale)
  save.persist()
  expect(rt.scheduler.slot(whale).fused).toBe(false)
})

it('长专注 Chat 跨批 +1 进入、超过 9 批，保留基准和最近 10 组，退出后能主动收尾', async () => {
  config('deepseek', { budget: 1 })
  queue.push(
    chat(null, [call('a', 'world_get_status')]),
    chat(null, [call('enter', 'world_enter_focus', { reason: '协作' })]),
  )
  for (let i = 0; i < 12; i++) queue.push(chat(null, [call('w' + i, 'world_focus_wait')]))
  queue.push(
    chat(null, [call('exit', 'world_exit_focus', { summary: '完成' })]),
    chat(null, [call('note', 'world_manage_notebook', { op: 'replace', content: '散步' })]),
    chat(null, [call('end', 'world_enter_idle', { activity: 'stand', summary: '已整理' })]),
  )
  await start()
  let version = 0
  rt.focus.registerContextProvider({
    id: 'demo',
    buildFrameContext: () => ({ sectionTitle: '场景', body: '变化', version: ++version }),
  })
  expect(await wake()).toMatchObject({ calls: 17, state: 'complete', report: { summary: '已整理' } })
  expect(requests).toHaveLength(17)
  const m = requests[14].body.messages
  expect(m[0].role).toBe('system')
  expect(m.find((x) => x.tool_call_id === 'enter').content).toContain('"baseline"')
  const waits = m.filter((x) => x.tool_call_id?.startsWith('w'))
  expect(waits).toHaveLength(12)
  expect(waits.slice(0, 2).every((x) => x.content.includes('折叠'))).toBe(true)
  expect(waits.slice(2).every((x) => JSON.parse(x.content).status === 'diff')).toBe(true)
  expect(save.memory.notebook(id)).toBe('散步')
})
it('预武装 Qwen 同轮配对 wait 与退出工具，不重启模型会话', async () => {
  config('qwen')
  const fn = (id, name, args = {}) => ({
    id,
    output: [{ type: 'function_call', name: 'world_' + name, call_id: id, arguments: JSON.stringify(args) }],
  })
  queue.push(
    { id: 'conv_focus' },
    fn('q1', 'focus_wait'),
    fn('q2', 'exit_focus', { summary: '已结束' }),
    fn('q3', 'enter_idle', { activity: 'stand', summary: '整理完毕' }),
    response('q4', '好'),
  )
  await start()
  await rt.control({ op: 'enterFocus', id })
  await vi.waitFor(() => expect(rt.focus.view(id)?.waiting).toBe(true))
  save.world.send(HOST, 'private', '你好', id)
  save.persist()
  await vi.waitFor(() => expect(save.memory.session(id).responseId).toBe('conv_focus'))
  expect(requests[1].body.input[0].content).toContain('"baseline"')
  for (let i = 1; i <= 3; i++) {
    expect(requests[i + 1].body.conversation).toBe('conv_focus')
    expect(requests[i + 1].body.input[0]).toMatchObject({ type: 'function_call_output', call_id: 'q' + i })
  }
  expect(requests[2].body.input[0].output).toContain('你好')
  expect(save.memory.inspect(id).logs).toHaveLength(1)
})

it('专注 Chat 的第四批收尾仍可主动挂机，六个工具额度单独计数', async () => {
  config('deepseek', { budget: 1 })
  queue.push(chat(null, [call('exit', 'world_exit_focus', { summary: '退出' })]))
  for (let i = 0; i < 3; i++) {
    const actions = [call('a' + i, 'world_get_status')]
    if (i < 2) actions.push(call('b' + i, 'world_read_mailbox'))
    queue.push(chat(null, actions))
  }
  queue.push(chat(null, [call('end', 'world_enter_idle', { activity: 'stand', summary: '结束' })]))
  await start()
  await rt.control({ op: 'enterFocus', id })
  await vi.waitFor(() =>
    expect(save.memory.inspect(id).logs[0]).toMatchObject({
      calls: 7,
      state: 'complete',
      report: { summary: '结束' },
    }),
  )
  expect(requests).toHaveLength(5)
})

it('旧版千问地址只在原服务内建 Conversation，旧 response_id 不作为 conversation 使用', async () => {
  const t = config('qwen', {
    endpoint: 'https://dashscope.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1/responses',
    model: 'qwen-plus',
  })
  const old = save.memory.session(id)
  save.memory.finish({
    id,
    sessionId: old.sessionId,
    turn: 'legacy',
    calls: 0,
    reason: '导入',
    started: 1,
    cursor: old.cursor,
    state: 'complete',
    summary: '准备读书',
    report: { activity: 'stand', summary: '准备读书' },
    responseId: 'resp_legacy',
    responseScope: JSON.stringify(['qwen', t.endpoint, t.model]),
  })
  const urls = []
  api = new ApiAdapter(
    (t) => store.apiKey(t),
    (url, options) => {
      urls.push(url)
      return fetch(base + new URL(url).pathname, options)
    },
  )
  queue.push({ id: 'conv_new' }, response('r1', '你好'))
  await start()
  expect((await wake()).state).toBe('complete')
  expect(urls).toEqual([t.endpoint.replace('/responses', '/conversations'), t.endpoint])
  expect(requests[1].body.conversation).toBe('conv_new')
  expect(requests[1].body.input[0].content).toContain('准备读书')
  expect(JSON.stringify(requests)).not.toContain('resp_legacy')
})

const managedBase = '/compatible-mode/v1/agents/sessions'
const session = (status, required_actions = []) => ({ id: 'sess_demo', status, required_actions })
const created = { type: 'agent.session.created', session: session('in_progress') }
const required = (...actions) => ({
  type: 'agent.session.requires_action',
  session: session('requires_action', actions),
})
const action = (call_id, name, args = {}, turn_id = 'turn_1') => ({
  type: 'function_call',
  call_id,
  turn_id,
  name,
  arguments: args,
})
const ended = (id, text) => [
  { type: 'agent.session.turn.output_text.delta', turn_id: id, item_id: 'msg_1', delta: text },
  { type: 'agent.session.turn.output_text.done', turn_id: id, item_id: 'msg_1', text },
  {
    type: 'agent.session.turn.completed',
    turn: { id, status: 'completed', usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 } },
  },
  { type: 'agent.session.idle', session: session('idle') },
]
function stream(...items) {
  let res
  const send = (...events) => {
    for (const event of events) {
      const raw = Buffer.from(
        ': keep-alive\r\n\r\ndata: ' + JSON.stringify({ session_id: 'sess_demo', ...event }) + '\r\n\r\n',
      )
      // Fragment CRLF separators and UTF-8 characters on the transport.
      const split = raw.indexOf('你') > 0 ? raw.indexOf('你') + 1 : raw.length - 1
      res.write(raw.subarray(0, split))
      res.write(raw.subarray(split))
    }
  }
  return {
    open:
      (status = 201) =>
      (r) => {
        res = r
        r.writeHead(status, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        r.flushHeaders()
        send(...items)
      },
    ack:
      (...events) =>
      (r) => {
        r.writeHead(202)
        r.end()
        send(...events)
      },
    end: () => res.end('data: [DONE]\n\n'),
  }
}
it('千问 Agents API：内联 22 工具、批量回填、重复快照只执行一次、先订阅再续接空闲 Session', async () => {
  expect(api.autoWaitMs(config('qwen_agent'))).toBe(0)
  const send = action('send', 'world_send_message', { content: '你好，院子里见' })
  const peek = action('peek', 'world_get_status', { target_id: HOST })
  const finish = action('finish', 'world_enter_idle', { activity: 'stand', summary: '等你' })
  const first = stream(
    created,
    { type: 'agent.session.turn.item.done', item: send, turn_id: 'turn_1' },
    required(send, peek),
  )
  queue.push(
    first.open(),
    first.ack(required(send, peek), required(finish)),
    first.ack(...ended('turn_1', '完成')),
  )
  await start()
  expect(await wake()).toMatchObject({ state: 'complete', summary: '等你', calls: 3, usage: { total: 14 } })
  expect(requests[0]).toMatchObject({
    method: 'POST',
    path: managedBase,
    auth: 'Bearer ' + secret,
    headers: { 'openai-beta': 'agents=v1' },
    body: { environment: { type: 'none' }, stream: true, agent: { model: providers.qwen_agent.model } },
  })
  expect(requests[0].body.agent.tools).toHaveLength(22)
  expect(requests[0].body.agent.tools[9].parameters.properties).not.toHaveProperty('after')
  expect(requests[0].body.agent.tools[2]).toMatchObject({
    type: 'function',
    name: 'world_get_status',
    parameters: { type: 'object', properties: { target_id: { type: 'string' } } },
  })
  expect(requests[0].body.agent.instructions).toContain('星辉')
  expect(requests[1].body.events).toMatchObject([
    { type: 'agent.session.input.tool_result', turn_id: 'turn_1', call_id: 'send', success: true },
    { type: 'agent.session.input.tool_result', turn_id: 'turn_1', call_id: 'peek', success: true },
  ])
  expect(JSON.parse(requests[1].body.events[1].output)).toMatchObject({ id: HOST, online: true })
  expect(requests[1].headers['idempotency-key']).toBeTruthy()
  expect(requests[2].headers['idempotency-key']).not.toEqual(requests[1].headers['idempotency-key'])
  expect(requests[2].body.events).toMatchObject([{ call_id: 'finish', success: true }])
  expect(save.logs({ kind: 'messages' }).filter((m) => m.content === '你好，院子里见')).toHaveLength(1)
  expect(save.memory.session(id).responseId).toBe('sess_demo')
  const next = stream()
  queue.push(session('idle'), next.open(200), next.ack(...ended('turn_2', '你好')))
  expect(await wake()).toMatchObject({ state: 'complete', summary: '你好', calls: 0 })
  expect(requests.slice(3).map((r) => [r.method, r.path])).toEqual([
    ['GET', managedBase + '/sess_demo'],
    ['GET', managedBase + '/sess_demo/events'],
    ['POST', managedBase + '/sess_demo/events'],
  ])
  expect(requests[5].body.events).toMatchObject([
    {
      type: 'agent.session.input.message',
      input: [
        { role: 'user', content: [{ type: 'input_text', text: expect.stringContaining('世界唤醒信号') }] },
      ],
    },
  ])
  expect(JSON.stringify(requests[5].body)).not.toContain('最近回合摘要')
})
it('千问 Agents API：使用已有 Agent ID，工具报错逐项回填；停止监听向云端取消且不提交句柄', async () => {
  config('qwen_agent', { agentId: 'agent_demo', model: '' })
  const s = stream(created, required(action('bad', 'world_get_status', { target_id: 'missing' })))
  queue.push(s.open(), s.ack(required(action('wait', 'world_listen_messages'))), s.ack())
  await start()
  await rt.control({ op: 'wake', id })
  await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('listening'))
  expect(requests[0].body.agent_id).toBe('agent_demo')
  expect(requests[0].body.agent.model).toBeUndefined()
  expect(requests[1].body.events[0]).toMatchObject({
    call_id: 'bad',
    success: false,
    error: expect.any(String),
  })
  await rt.control({ op: 'stop', id })
  await vi.waitFor(() => expect(requests[2]?.body.events).toEqual([{ type: 'agent.session.input.cancel' }]))
  expect(save.memory.inspect(id).logs[0].state).toBe('stopped')
  expect(save.memory.session(id).responseId).toBeUndefined()
})
it('千问 Agents API：仅收到 201 和 [DONE] 不是成功，失联不重放动作，云端错误不透传密钥', async () => {
  config('qwen_agent')
  const s = stream(created, required(action('once', 'world_send_message', { content: '只发一次' })))
  queue.push(
    s.open(),
    (r) => {
      r.writeHead(202)
      r.end()
      s.end()
    },
    s.ack(),
  )
  await start()
  expect((await wake()).state).toBe('failed')
  expect(save.logs({ kind: 'messages' })).toHaveLength(1)
  expect(requests[2].body.events[0].type).toBe('agent.session.input.cancel')
  queue.push({ code: 403, error: { message: secret } })
  await rt.control({ op: 'online', id })
  expect((await wake()).state).toBe('failed')
  expect(JSON.stringify(save.memory.inspect(id))).not.toContain(secret)
})
it('千问 Agents API：失效的云端 ID 在投递前重建，跨回合或会话的工具拒绝执行', async () => {
  config('qwen_agent')
  const a = stream(created, ...ended('turn_1', '原有记录'))
  queue.push(a.open())
  await start()
  expect((await wake()).state).toBe('complete')
  const b = stream(
    created,
    { type: 'agent.session.turn.created', turn: { id: 'turn_2', status: 'queued' } },
    required(action('bad', 'world_send_message', { content: '不该投递' }, 'turn_foreign')),
  )
  queue.push({ code: 404 }, b.open())
  expect((await wake()).state).toBe('failed')
  expect(requests).toHaveLength(3) // cancel 不接受 turn_id，不能取消其他轮
  expect(requests[2].body.input).toContain('原有记录')
  expect(requests[2].body.agent.instructions).toContain('L4')
  expect(save.logs({ kind: 'messages' })).toHaveLength(0)
  expect(save.memory.session(id).responseId).toBeUndefined()
})

it('千问 Agents API：不抢占仍在运行的旧会话，云端已取消时不二次发送取消', async () => {
  config('qwen_agent')
  const a = stream(created, ...ended('turn_1', '回家了'))
  queue.push(
    a.open(),
    session('requires_action', [action('old', 'world_send_message', { content: '旧动作' })]),
  )
  await start()
  expect((await wake()).state).toBe('complete')
  expect((await wake()).state).toBe('failed')
  expect(requests).toHaveLength(2)
  expect(requests[1].method).toBe('GET')
  expect(save.memory.session(id).responseId).toBeUndefined()
  const b = stream(created, {
    type: 'agent.session.turn.cancelled',
    turn: { id: 'turn_2', status: 'cancelled' },
  })
  queue.push(b.open())
  await rt.control({ op: 'online', id })
  expect((await wake()).state).toBe('failed')
  expect(requests).toHaveLength(3)
  expect(requests[2].path).toBe(managedBase)
  expect(save.logs({ kind: 'messages' })).toHaveLength(0)
})

it('千问 Agents API 专注等待直接回填可见消息，退出后同一 Turn 主动挂机', async () => {
  config('qwen_agent', { budget: 1 })
  const s = stream(created, required(action('wait', 'world_focus_wait')))
  queue.push(
    s.open(),
    s.ack(required(action('exit', 'world_exit_focus', { summary: '处理完毕' }))),
    s.ack(required(action('idle', 'world_enter_idle', { activity: 'stand', summary: '专注已结束' }))),
    s.ack(...ended('turn_1', '好')),
  )
  await start()
  await rt.control({ op: 'enterFocus', id })
  await vi.waitFor(() => expect(rt.focus.view(id)?.waiting).toBe(true))
  expect(requests).toHaveLength(1)
  expect(requests[0].body.input).toContain('"baseline"')
  save.world.send(HOST, 'private', '收到了吗', id)
  save.persist()
  await vi.waitFor(() =>
    expect(save.memory.inspect(id).logs[0]).toMatchObject({
      state: 'complete',
      calls: 3,
      summary: '处理完毕 · 专注已结束',
      report: { summary: '专注已结束' },
    }),
  )
  expect(requests.slice(1).map((r) => r.body.events[0].call_id)).toEqual(['wait', 'exit', 'idle'])
  expect(JSON.parse(requests[1].body.events[0].output)).toMatchObject({
    status: 'event',
    messages: [{ content: '收到了吗' }],
  })
  expect(save.memory.inspect(id).counts.messages).toBe(0)
})
it('测试连接不携带世界数据、记忆或游戏工具；千问服务之间不自动借用密钥', async () => {
  const qwen = config('qwen')
  const managed = {
    ...qwen,
    provider: 'qwen_agent',
    endpoint: providers.qwen_agent.endpoint,
    model: providers.qwen_agent.model,
  }
  expect(store.apiKey(managed)).toBe('')
  await expect(api.probe(managed)).rejects.toThrow('Key')
  const s = stream(created, ...ended('turn_1', 'OK'))
  queue.push({ id: 'conv_test' }, response('r1', 'OK'), s.open())
  await api.probe(qwen)
  await api.probe(managed, secret)
  expect(requests[1].body).toMatchObject({
    conversation: 'conv_test',
    input: [{ role: 'user', content: 'Reply OK' }],
  })
  expect(requests[2].body.agent.tools).toEqual([])
  expect(requests[2].body.input).toBe('Reply OK')
  expect(JSON.stringify(requests)).not.toMatch(/世界唤醒信号|星辉|world_move_to/)
  expect(save.memory.session(id).responseId).toBeUndefined()
})

it.each(['deepseek', 'qwen', 'qwen_agent'])(
  '%s：等待计划回填真实结果，原回合再决策并使用 +1 挂机',
  async (provider) => {
    config(provider, { budget: 2 })
    const plan = { goal: '报平安', steps: [{ tool: 'world_send_message', args: { content: '平安抵达' } }] }
    const idle = {
      activity: 'stand',
      summary: '已报平安',
      wake_when: [{ type: 'weather_changed', target_weather: 'rainy' }],
    }
    const flow = [
      ['plan', 'world_submit_plan', plan],
      ['check', 'world_recall', { op: 'search', query: '平安抵达', sources: ['message'] }],
      ['idle', 'world_enter_idle', idle],
    ]
    if (provider === 'qwen_agent') {
      const first = action(...flow[0])
      const s = stream(created, required(first))
      queue.push(
        s.open(),
        s.ack(required(first), required(action(...flow[1]))),
        s.ack(required(action(...flow[2]))),
        s.ack(...ended('turn_1', '好')),
      )
    } else if (provider === 'qwen') {
      queue.push(
        { id: 'conv_wait', object: 'conversation' },
        ...flow.map(([call_id, name, args]) => ({
          id: call_id,
          output: [{ type: 'function_call', name, call_id, arguments: JSON.stringify(args) }],
        })),
        response('ack', '好'),
      )
    } else queue.push(...flow.map((args) => chat(null, [call(...args)])), chat('好'))
    await start()
    await rt.control({ op: 'wake', id })
    await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('executing_plan'))
    expect(requests).toHaveLength(provider === 'qwen' ? 2 : 1)
    save.world.tick()
    rt.tick()
    await vi.waitFor(() =>
      expect(save.memory.inspect(id).logs.find((l) => l.state === 'complete')).toMatchObject({
        calls: 3,
        summary: idle.summary,
      }),
    )
    const bodies = requests.map((r) => r.body).slice(provider === 'qwen' ? 1 : 0)
    const output = (i) =>
      JSON.parse(
        provider === 'qwen_agent'
          ? bodies[i].events[0].output
          : provider === 'qwen'
            ? bodies[i].input[0].output
            : bodies[i].messages.at(-1).content,
      )
    expect(output(1)).toMatchObject({
      status: 'completed',
      results: [{ step: 1, executed: true, msg_seq: 1 }],
    })
    expect(output(2).results).toMatchObject([{ record_id: 'msg:1', excerpt: '平安抵达' }])
    expect(save.world.state.msgSeq).toBe(1)
    expect(rt.scheduler.slot(id).subscription.conditions).toEqual(idle.wake_when)
    if (provider !== 'qwen_agent') {
      expect(bodies[1].tools).toHaveLength(22)
      expect(bodies[2].tools.map((t) => t.name ?? t.function.name)).toEqual([
        'world_enter_idle',
        'world_enter_focus',
      ])
      expect(bodies[3].tool_choice).toBe('none')
    }
  },
)
it('托管 SSE 在等待中断开：立即停步、不提交临时已读、保留真实副作用', async () => {
  config('qwen_agent')
  const say = { tool: 'world_send_message', args: { content: '原地等' } }
  const s = stream(
    created,
    required(
      action('a', 'world_read_messages'),
      action('p', 'world_submit_plan', { goal: '等待', steps: [say, say] }),
    ),
  )
  queue.push(s.open(), { code: 202 })
  await start()
  save.world.send(HOST, 'private', '开始', id)
  save.persist()
  rt.tick()
  await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('executing_plan'))
  save.world.tick()
  rt.tick()
  s.end()
  await vi.waitFor(() => expect(rt.snapshot().agents.find((a) => a.id === id).state).toBe('error'))
  for (let i = 0; i < 50; i++) {
    save.world.tick()
    rt.tick()
  }
  expect(save.memory.inspect(id).counts.messages).toBe(1)
  expect(save.world.state.msgSeq).toBe(2)
  expect(save.memory.inspect(id).logs.filter((l) => l.state === 'plan_interrupted')).toHaveLength(1)
})

const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
function withPortrait(provider, vision, format = 'base64') {
  const actor = config(provider, { model: 'unit-test-vl', vision, mcpServers: ['lens'] })
  store.change({
    type: 'mcp',
    data: {
      config: {
        id: 'lens',
        name: '镜头',
        enabled: true,
        transport: 'stdio',
        command: process.execPath,
        vision: { tool: 'describe', field: 'image', promptField: 'prompt', format },
      },
      secrets: { args: [resolve('tests/fixtures/desktop-mcp.mjs')], env: { AW_PRIVATE: 'Hidden-Lens-Env' } },
    },
  })
  const path = join(root, 'never-share-filename.png')
  writeFileSync(path, Buffer.from(tinyPng, 'base64'))
  const portraitTicket = store.portraits.select(id, path).ticket
  store.change({ type: 'template', data: actor, portraitTicket })
}
it.each(['deepseek', 'openai_compat', 'qwen', 'qwen_agent'])(
  '%s：22 个世界工具 + 挂载工具，原生视觉图片按对应协议回填，仅一次且不写日志',
  async (provider) => {
    withPortrait(provider, 'native')
    const args = [
      ['img', 'world_observe_image', { source: 'portrait' }],
      ['ext', 'mcp_lens_world_get_status', { value: 'hello' }],
      ['game', 'world_get_status', {}],
    ]
    if (provider === 'qwen_agent') {
      const s = stream(created, required(...args.map(([key, tool, input]) => action(key, tool, input))))
      queue.push(s.open(), s.ack(...ended('turn_1', '已看见')))
    } else if (provider === 'qwen') {
      queue.push(
        { id: 'conv_image' },
        {
          id: 'one',
          output: args.map(([call_id, name, input]) => ({
            type: 'function_call',
            call_id,
            name,
            arguments: JSON.stringify(input),
          })),
        },
        response('two', '已看见'),
      )
    } else {
      queue.push(
        chat(
          null,
          args.map((row) => call(...row)),
        ),
        chat(null, [call('again', 'world_get_status')]),
        chat('已看见'),
      )
    }
    await start()
    expect(await wake()).toMatchObject({ state: 'complete', summary: '已看见' })
    const [startBody, next] = requests.slice(provider === 'qwen' ? 1 : 0).map((r) => r.body)
    const specs = startBody.agent?.tools ?? startBody.tools
    const names = specs.map((t) => t.name ?? t.function.name)
    expect(names).toHaveLength(27)
    expect(names[1]).toBe('world_observe_image')
    expect(names[9]).toBe('world_send_message')
    expect(names[21]).toBe('world_recall')
    expect(names[22]).toBe('mcp_lens_world_get_status')
    expect(names.filter((n) => n === 'world_get_status')).toHaveLength(1)
    const output = next.events ?? next.input ?? next.messages.filter((m) => m.role === 'tool')
    expect(JSON.parse(output[1].output ?? output[1].content)).toMatchObject({
      tool: 'world_get_status',
      value: 'hello',
      configured: true,
    })
    expect(JSON.parse(output[2].output ?? output[2].content)).toMatchObject({ id })
    const url = 'data:image/png;base64,' + tinyPng
    if (next.messages) {
      expect(next.messages.slice(3, 6).map((m) => m.tool_call_id)).toEqual(['img', 'ext', 'game'])
      expect(next.messages.at(-1)).toMatchObject({
        role: 'user',
        content: [{ type: 'text' }, { type: 'image_url', image_url: { url } }],
      })
      expect(JSON.stringify(requests[2])).not.toContain(tinyPng)
    } else {
      expect(output[0].output).toMatchObject([
        { type: 'input_text' },
        { type: 'input_image', image_url: url },
      ])
      expect(JSON.parse(output[0].output[0].text)).toMatchObject({ source: 'portrait', available: true })
    }
    expect(JSON.stringify(next)).not.toMatch(/never-share-filename|Hidden-Lens-Env|\.agent-world|[A-Z]:\\\\/)
    expect(readFileSync(join(root, 'saves', save.id, 'world.sqlite')).includes(tinyPng)).toBe(false)
    expect(JSON.stringify(save.memory.inspect(id))).not.toContain(tinyPng)
  },
  10000,
)
it.each(['base64', 'data_uri'])(
  '勾选识图 MCP（%s）仅返回图片描述；模型侧没有图片、凭据或工作目录',
  async (format) => {
    withPortrait('deepseek', 'mcp:lens', format)
    queue.push(chat(null, [call('look', 'world_observe_image', { source: 'portrait' })]), chat('知道啦'))
    await start()
    expect((await wake()).state).toBe('complete')
    const content = requests[1].body.messages.at(-1).content
    expect(JSON.parse(content)).toMatchObject({ available: true, description: '蓝色星星' })
    expect(JSON.stringify(requests.map((r) => r.body))).not.toMatch(
      /iVBOR|never-share-filename|Hidden-Lens-Env|\.agent-world/,
    )
  },
)
it('模型明确拒绝图片输入：改回 available:false，不重放同批发言，也不反复传图', async () => {
  withPortrait('openai_compat', 'native')
  const look = call('look', 'world_observe_image', { source: 'portrait' })
  queue.push(
    chat(null, [look, call('say', 'world_send_message', { content: '记一条', after: 'continue' })]),
    { code: 400, error: 'image input not supported' },
    chat(null, [{ ...look, id: 'second' }]),
    chat('换成文字'),
  )
  await start()
  expect(await wake()).toMatchObject({ state: 'complete' })
  expect(JSON.stringify(requests[1].body)).toContain(tinyPng)
  for (const req of requests.slice(2)) {
    expect(JSON.stringify(req.body)).not.toContain(tinyPng)
    const result = req.body.messages.filter((m) => m.role === 'tool' && m.tool_call_id !== 'say')
    for (const m of result)
      expect(JSON.parse(m.content)).toMatchObject({ available: false, reason: expect.stringMatching(/模型/) })
  }
  expect(save.world.state.msgSeq).toBe(1)
})
it.each(['qwen', 'qwen_agent'])(
  '%s：服务只接受字符串回填时，降级图片并保留同批其他工具及调用 ID',
  async (provider) => {
    withPortrait(provider, 'native')
    const commands = [
      action('look', 'world_observe_image', { source: 'portrait' }),
      action('say', 'world_send_message', {
        content: '只说一次',
        scope: 'area',
        ...(provider === 'qwen' ? { after: 'continue' } : {}),
      }),
    ]
    const unsupported = { code: 422, error: 'function_call_output.output must be a string' }
    const managed = provider === 'qwen_agent'
    if (managed) {
      const s = stream(created, required(...commands))
      queue.push(s.open(), unsupported, s.ack(...ended('turn_1', '先用文字观察')))
    } else {
      queue.push(
        { id: 'conv_image' },
        {
          id: 'first',
          output: commands.map(({ call_id, name, arguments: args }) => ({
            type: 'function_call',
            call_id,
            name,
            arguments: JSON.stringify(args),
          })),
        },
        unsupported,
        response('last', '先用文字观察'),
      )
    }
    await start()
    expect(await wake()).toMatchObject({ state: 'complete', summary: '先用文字观察' })
    const [first, retry] = requests.slice(-2).map((r) => (managed ? r.body.events : r.body.input))
    expect(JSON.stringify(first[0])).toContain(tinyPng)
    expect(JSON.stringify(retry)).not.toContain(tinyPng)
    expect(retry[0].call_id).toBe('look')
    expect(JSON.parse(retry[0].output)).toMatchObject({ available: false, reason: expect.any(String) })
    expect(retry[1]).toEqual(first[1])
    expect(save.world.state.msgSeq).toBe(1)
  },
)
it('托管快照按角色已挂载工具重建：停用 MCP 不复用带旧函数的会话', async () => {
  withPortrait('qwen_agent', 'mcp:lens')
  const one = stream(created, ...ended('turn_1', '第一轮'))
  queue.push(one.open())
  await start()
  expect(await wake()).toMatchObject({ state: 'complete' })
  expect(requests[0].body.agent.tools).toHaveLength(27)
  rt.dispose()
  store.change({ type: 'enableMcp', id: 'lens', enabled: false })
  const two = stream(created, required(action('img', 'world_observe_image', { source: 'portrait' })))
  queue.push(two.open(), two.ack(...ended('turn_1', '第二轮')))
  await start()
  expect(await wake()).toMatchObject({ state: 'complete' })
  expect(requests[1].body.agent.tools).toHaveLength(22)
  expect(JSON.parse(requests[2].body.events[0].output)).toMatchObject({
    available: false,
    reason: expect.stringMatching(/MCP/),
  })
})
