// A real stdio subprocess, no installed Harness or account required.
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const [mode, command] = process.argv.slice(2)
const acp = command === 'acp'
function record(data) {
  appendFileSync('mock.log', JSON.stringify(data) + '\n')
}
if (command === 'models') {
  console.log('mock-model\t演示模型')
  process.exit(0)
}
const send = (data) => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }))
let mcp,
  serial = 1000,
  replyTurn,
  requestSibling
const requests = new Map()
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = ++serial
    requests.set(id, resolve)
    send({ id, method, params })
  })
const ids = { threadId: 'codex-id', turnId: 'turn-1' }
async function invoke(name, args = {}) {
  if (!acp) {
    const res = await ask('item/tool/call', { ...ids, callId: 'call-' + serial, tool: name, arguments: args })
    if (!res.success) throw Error('RPC tool failed')
    return JSON.parse(res.contentItems[0].text)
  }
  const res = await fetch(mcp.url, {
    method: 'POST',
    headers: { Authorization: mcp.headers[0].value, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      id: ++serial,
      params: { name, arguments: args },
    }),
  })
  const { result } = await res.json()
  if (result.isError) throw Error('MCP tool failed')
  return JSON.parse(result.content[0].text)
}
async function prompt() {
  if (mode === 'replay') {
    replyTurn({ stopReason: 'end_turn' })
    return
  }
  if (!acp) {
    const wrong = await ask('item/tool/call', {
      ...ids,
      turnId: 'other',
      tool: 'world_enter_idle',
      arguments: { activity: 'stand', summary: 'wrong' },
    })
    record({ wrong: wrong.success })
  }
  const rows = await invoke('world_read_messages')
  record({ read: rows.length })
  const permission = acp
    ? await ask('session/request_permission', {
        sessionId: 'acp-id',
        toolCall: { title: '读取提案', rawInput: { path: 'demo.txt', apiKey: 'MOCK_SECRET' } },
        options: [
          { kind: 'allow_always', optionId: 'always' },
          { kind: 'allow_once', optionId: 'yes' },
          { kind: 'reject_once', optionId: 'no' },
        ],
      })
    : await ask('item/commandExecution/requestApproval', {
        ...ids,
        command: 'read demo.txt',
        token: 'MOCK_SECRET',
      })
  record({ permission: acp ? permission.outcome.optionId : permission.decision })
  if (mode === 'hold') return
  if (mode === 'auto-wait') {
    const sibling = new Promise((resolve) => {
      requestSibling = resolve
    })
    const [sent, status] = await Promise.all([
      invoke('world_send_message', { scope: 'private', target_id: 'player_host', content: '来啦' }),
      sibling.then(() => invoke('world_get_status')),
    ])
    record({ deferred: sent._wait?.status, msg_seq: sent.msg_seq, actor: status.id })
  }
  if (mode === 'wait-plan') {
    const receipt = await invoke('world_submit_plan', {
      goal: '练习挥手',
      steps: [
        { tool: 'world_send_message', args: { content: '第一步' } },
        { tool: 'world_send_message', args: { content: '第二步' } },
      ],
    })
    const entry = await invoke('world_manage_encyclopedia', {
      op: 'create',
      title: '第一次练习',
      content: receipt.plan_id,
    })
    const hit = await invoke('world_recall', {
      op: 'search',
      query: receipt.plan_id,
      sources: ['encyclopedia'],
    })
    record({ plan: receipt.status, indexed: hit.results[0]?.record_id === 'encyclopedia:' + entry.entry_id })
    await invoke('world_enter_idle', {
      activity: 'stand',
      summary: '完成',
      wake_when: [{ type: 'weather_changed', target_weather: 'rainy' }],
    })
  } else await invoke('world_enter_idle', { activity: 'stand', summary: '完成' })
  if (acp) replyTurn({ stopReason: 'end_turn' })
  else {
    send({
      method: 'thread/tokenUsage/updated',
      params: { ...ids, tokenUsage: { last: { totalTokens: 40, inputTokens: 30, outputTokens: 10 } } },
    })
    send({
      method: 'turn/completed',
      params: { threadId: ids.threadId, turn: { id: ids.turnId, status: 'completed' } },
    })
  }
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params: p, result } = JSON.parse(line)
  if (method === 'fixture/sibling') return requestSibling?.()
  if (!method) {
    requests.get(id)?.(result)
    requests.delete(id)
    return
  }
  record({ method })
  const reply = (result) => send({ id, result })
  switch (method) {
    case 'initialize':
      return reply(
        acp
          ? {
              agentCapabilities: {
                mcpCapabilities: { http: true },
                sessionCapabilities: { resume: mode !== 'replay' },
                loadSession: true,
                _meta: { antigravity: { systemPrompt: { append: true } } },
              },
            }
          : {},
      )
    case 'model/list':
      return reply({ data: [{ model: 'mock-model', displayName: '演示模型' }] })
    case 'initialized':
    case 'session/cancel':
    case 'turn/interrupt':
      return
    case 'session/new':
    case 'session/load':
    case 'session/resume':
      mcp = p.mcpServers[0]
      record({ rules: !!p._meta?.antigravity?.systemPrompt?.append, cwd: p.cwd })
      if (p.sessionId)
        send({
          method: 'session/update',
          params: {
            sessionId: p.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '历史回放' } },
          },
        })
      return reply({ sessionId: 'acp-id' })
    case 'session/prompt':
      replyTurn = reply
      void prompt()
      return
    case 'thread/start':
    case 'thread/resume':
      if (mode === 'conflict' && p.threadId)
        return send({ id, error: { code: -1, message: 'already has an active writer' } })
      record({
        tools: p.dynamicTools?.length,
        rules: !!p.developerInstructions,
        sandbox: p.sandbox,
        policy: p.approvalPolicy,
      })
      return reply({ thread: { id: 'codex-id' } })
    case 'thread/name/set':
      record({ title: p.name })
      return reply({})
    case 'turn/start':
      reply({ turn: { id: ids.turnId } })
      void prompt()
      return
    default:
      reply({})
  }
})
