import type { AgentAdapter, Binding, Turn } from '..'
import type { Template } from '../../shared/model'
import { openMcp } from '../mcp/http'
import { launch, nativeToolBudgetMs, program, type Launch } from './programs'
import { clientInfo, Rpc, RpcError } from './rpc'

export class AcpAdapter implements AgentAdapter {
  constructor(
    private spawn: Launch = launch,
    private readonly toolBudgetMs = spawn === launch ? nativeToolBudgetMs : 0,
  ) {}
  autoWaitMs() {
    return this.toolBudgetMs
  }
  async bind(_: Binding, signal: AbortSignal, t?: Template) {
    signal.throwIfAborted()
    if (!t) throw Error('缺少 ACP 模板')
    if (this.spawn === launch) program(t)
  }
  private async models(t: Template, cwd: string) {
    const child = this.spawn(t, ['models'], cwd)
    child.stdin.end()
    child.stderr.resume()
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk
      if (output.length > 1024 * 1024) child.kill()
    })
    const timer = setTimeout(() => child.kill(), 30000)
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = () => reject(Error('读取模型列表失败，请检查 agy 路径和登录'))
        child.once('error', fail)
        child.once('close', (code) => (code === 0 ? resolve() : fail()))
      })
    } finally {
      clearTimeout(timer)
    }
    return output.split(/\r?\n/).flatMap((line) => {
      const match = line.trim().match(/^([\w.:-]+)\t+(.+)$/)
      return match ? [{ provider: '', model: match[1], name: match[2].trim() }] : []
    })
  }
  private connect(t: Template, cwd: string, signal: AbortSignal) {
    return new Rpc(
      this.spawn(
        t,
        t.sandbox === 'full'
          ? ['acp', '--dangerously-skip-permissions']
          : t.sandbox === 'ask'
            ? ['acp']
            : ['acp', '--sandbox'],
        cwd,
      ),
      signal,
    )
  }
  private init(rpc: Rpc) {
    return rpc.request('initialize', { protocolVersion: 1, clientInfo, clientCapabilities: {} })
  }
  async probe(t: Template, cwd: string, op: 'test' | 'models') {
    if (op === 'models') return this.models(t, cwd)
    const rpc = this.connect(t, cwd, AbortSignal.timeout(32000))
    try {
      await this.init(rpc)
      return []
    } finally {
      await rpc.close()
    }
  }
  async run(turn: Turn) {
    if (!turn.native) throw Error('缺少 ACP 配置')
    const {
      signal,
      binding: { cwd },
      native: { template: t, approve, saveThread },
    } = turn
    const rpc = this.connect(t, cwd, signal)
    let id = turn.native.threadId,
      active = false,
      text = '',
      mcp
    rpc.interrupt = () => {
      if (active) rpc.notify('session/cancel', { sessionId: id })
    }
    rpc.requestHandler = async (method, p) => {
      if (method !== 'session/request_permission') return
      const cancelled = { outcome: { outcome: 'cancelled' } }
      if (!active || signal.aborted || !id || p.sessionId !== id || !Array.isArray(p.options))
        return cancelled
      const option = (kind: string) => p.options.find((o: { kind: string }) => o.kind === kind)
      const once = option('allow_once'),
        reject = option('reject_once')
      const call = p.toolCall
      const allow =
        once &&
        call &&
        (t.sandbox === 'full' ||
          (await approve('Antigravity · 本机操作', {
            title: call.title,
            kind: call.kind,
            locations: call.locations,
            input: call.rawInput,
          })))
      const choice = allow && !signal.aborted && active ? once : reject
      return choice?.optionId ? { outcome: { outcome: 'selected', optionId: choice.optionId } } : cancelled
    }
    rpc.notification = (method, p) => {
      if (!active || method !== 'session/update' || p.sessionId !== id) return
      const u = p.update
      if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
        text = (text + u.content.text).slice(-5000)
        turn.progress('回复：' + text.slice(-110))
      } else if (['tool_call', 'tool_call_update'].includes(u?.sessionUpdate))
        turn.progress('正在使用本机工具')
    }
    try {
      const caps = (await this.init(rpc)).agentCapabilities ?? {}
      if (!(caps.mcpCapabilities?.http || caps.mcp_capabilities?.http))
        throw Error('当前 agy 不支持 HTTP MCP，请升级')
      mcp = await openMcp(
        signal,
        (name, args, meta) => {
          if (!active) throw Error('非当前回合')
          return turn.invoke(name, args, meta)
        },
        turn.disconnectPlan,
        turn.autoWait ? this.autoWaitMs() : 0,
      )
      const append = !!caps._meta?.antigravity?.systemPrompt?.append
      const params = {
        cwd,
        mcpServers: [mcp.config],
        ...(append ? { _meta: { antigravity: { systemPrompt: { append: turn.rules } } } } : {}),
      }
      let session
      if (id) {
        const resume = caps.sessionCapabilities?.resume || caps.session_capabilities?.resume
        const load =
          caps.loadSession ||
          caps.load_session ||
          caps.sessionCapabilities?.load ||
          caps.session_capabilities?.load
        if (!resume && !load) throw Error('当前 ACP 无法恢复会话，请升级或新建会话')
        const restore = (op: string) => rpc.request('session/' + op, { ...params, sessionId: id }, 45000)
        try {
          session = await restore(resume ? 'resume' : 'load')
        } catch (e) {
          if (!resume || !load || !(e instanceof RpcError) || e.code !== -32601) throw e
          session = await restore('load')
        }
        if (session?.sessionId && session.sessionId !== id) throw Error('ACP 返回了其他会话')
      } else {
        session = await rpc.request('session/new', params, 45000)
        id = session.sessionId
        saveThread(session.sessionId)
      }
      if (t.model) {
        const configId =
          session?.configOptions?.find(
            (o: { id: string; category: string }) => o.category === 'model' || o.id === 'model',
          )?.id ?? 'model'
        try {
          await rpc.request('session/set_config_option', { sessionId: id, configId, value: t.model })
        } catch (e) {
          if (!(e instanceof RpcError)) throw e
          await rpc.request('session/set_model', { sessionId: id, modelId: t.model })
        }
      }
      signal.throwIfAborted()
      active = true
      // A resumed session without system-prompt append may remember the
      // previous setting. Keep the session and refresh only the waiting rule.
      let prompt = turn.prompt
      if (!append) {
        const rules =
          !turn.native.threadId || turn.native.bootstrap
            ? turn.rules
            : turn.autoWait
              ? '本轮行动收尾自动等待，要立即继续用 after:"continue"。_wait.status 为 timeout 只表示没有新输入，原动作已执行。请自行决定继续行动、再听或主动挂机。'
              : '本轮禁用自动等待。按需用 world_listen_messages 或专注中的 world_focus_wait。监听超时后自行决定下一步，决定挂机时用 world_enter_idle。'
        prompt = rules + '\n\n' + prompt
      }
      const end = await rpc.request(
        'session/prompt',
        { sessionId: id, prompt: [{ type: 'text', text: prompt }] },
        0, // The runtime signal owns the dynamically extended turn deadline.
      )
      if (end?.stopReason === 'cancelled') throw new DOMException('ACP 已取消', 'AbortError')
      if (end?.stopReason !== 'end_turn') throw Error('ACP 回合未正常结束')
      return { text }
    } finally {
      active = false
      turn.disconnectPlan?.()
      mcp?.close()
      await rpc.close()
    }
  }
}
