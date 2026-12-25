import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { openToolBridge, type Identity } from './bridge'
import { worldToolsVersion, type Template } from '../../shared/model'
import type { AgentAdapter, Binding, Turn } from '..'

const upgrade = '请覆盖安装家园插件 ' + worldToolsVersion + '（22 工具，最低兼容 0.9.0）并重启 DSH'
const taskUpgrade = '家园插件已连接；升级到 ' + worldToolsVersion + ' 后可直接查询主线任务'
const waitUpgrade = '家园插件已连接；当前使用手动监听，升级到 ' + worldToolsVersion + ' 可开启行动后自动等待'
const longTimeout = 310000
// These fields are additive. A legacy or malformed wait offer must not
// prevent the resident from using the old, immediate-result protocol.
const waitOffer = z.object({
  supportsAutoWaitV1: z.literal(true),
  toolTimeouts: z.object({
    world_move_to: z.int().min(longTimeout),
    world_perform_action: z.int().min(longTimeout),
    world_interact: z.int().min(longTimeout),
    world_send_message: z.int().min(longTimeout),
    world_submit_plan: z.int().min(longTimeout),
  }),
})
const capabilities = z.object({
  toolCount: z.literal(22),
  supportsUnifiedStatus: z.literal(true),
  supportsWaitPlan: z.literal(true),
  supportsWakeWhen: z.literal(true),
  supportsEncyclopedia: z.literal(true),
  supportsRecall: z.literal(true),
  supportsObserveImage: z.literal(true),
  supportsAutoMessage: z.literal(true),
  supportsGroupPrivate: z.literal(true),
  supportsTasks: z.boolean().optional(),
  supportsAutoWaitV1: z.unknown().optional(),
  toolTimeouts: z.unknown().optional(),
  supportsFishing: z.literal(true),
  supportsFocus: z.literal(true),
  focusMode: z.literal('wait'),
  supportsTargetStatus: z.literal(true),
  supportsInventory: z.literal(true),
})
const health = capabilities.extend({
  name: z.literal('agent-world-bridge'),
  version: z.literal(1),
})
class Disconnected extends Error {}
const discovery = z.object({
  version: z.literal(1),
  port: z.int().min(1).max(65535),
  token: z.string().regex(/^[a-f0-9]{64}$/),
})
type Channel = { endpoint?: z.infer<typeof discovery> }
const status = z.object({
  state: z.enum(['queued', 'running', 'failed', 'complete', 'unknown', 'stopped']),
  sessionId: z.string().optional(),
  requestId: z.string().optional(),
  activity: z.string().optional(),
  text: z.string().optional(),
  error: z.string().optional(),
  usage: z.record(z.string(), z.number()).optional(),
})
export class DshAdapter implements AgentAdapter {
  readonly negotiatesWait = true
  warning?: string
  constructor(
    private home = process.env.DSH_HOME || join(homedir(), '.dsh'),
    private pollMs = 500,
  ) {}
  private async post(
    route: string,
    data: unknown,
    signal: AbortSignal,
    timeout = 8000,
    channel: Channel = {},
  ): Promise<unknown> {
    signal.throwIfAborted()
    let endpoint
    try {
      endpoint = channel.endpoint ??= discovery.parse(
        JSON.parse(await readFile(join(this.home, 'agent-world-bridge.json'), 'utf8')),
      )
    } catch {
      throw new Disconnected('未发现家园插件，请安装并启动 DSH Desktop')
    }
    let res, value
    try {
      res = await fetch('http://127.0.0.1:' + endpoint.port + route, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        headers: { Authorization: 'Bearer ' + endpoint.token, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      value = await res.json()
    } catch {
      signal.throwIfAborted()
      throw new Disconnected('DSH 桥连接中断')
    }
    if (!res.ok) throw Error('DSH：' + String(value?.error ?? '请求失败').slice(0, 240))
    return value
  }
  async probe(op: 'test' | 'models') {
    const signal = AbortSignal.timeout(10000)
    const check = health.safeParse(await this.post('/health', {}, signal))
    if (!check.success) throw Error(upgrade)
    this.warning = !check.data.supportsTasks
      ? taskUpgrade
      : waitOffer.safeParse(check.data).success
        ? undefined
        : waitUpgrade
    if (op === 'test') return []
    return z
      .array(z.object({ provider: z.string(), model: z.string(), name: z.string() }))
      .parse(await this.post('/models', {}, signal))
  }
  async bind(b: Binding, signal: AbortSignal, t?: Template) {
    await this.handshake(b, signal, t)
  }
  private async handshake(b: Binding, signal: AbortSignal, t?: Template, channel: Channel = {}) {
    const result = capabilities
      .extend({
        sessionId: z.literal(b.sessionId),
        supportsWorldTools: z.literal(true),
        supportsFullAccess: z.boolean().optional(),
        maxRulesLength: z.number().min(9000),
      })
      .safeParse(await this.post('/bind', { ...b, create: true }, signal, 35000, channel))
    if (!result.success) throw Error(upgrade)
    if (t?.sandbox === 'full' && !result.data.supportsFullAccess)
      throw Error('当前 DSH 未开放完全权限预设，请切回原生权限')
    let verified = false
    if (result.data.supportsTasks && waitOffer.safeParse(result.data).success) {
      const live = health.safeParse(await this.post('/health', {}, signal, 8000, channel))
      verified = live.success && !!live.data.supportsTasks && waitOffer.safeParse(live.data).success
    }
    this.warning = !result.data.supportsTasks ? taskUpgrade : verified ? undefined : waitUpgrade
    return verified
  }
  private async status(id: Identity, { signal, disconnectPlan }: Turn) {
    for (let tries = 0; ; tries++) {
      try {
        return status.parse(await this.post('/status', id, signal))
      } catch (e) {
        if (!(e instanceof Disconnected)) throw e
        disconnectPlan?.()
        signal.throwIfAborted()
        if (tries >= 4) throw e
        await delay(500, undefined, { signal })
      }
    }
  }
  async run(t: Turn) {
    const { signal, sessionId, requestId } = t,
      id = { sessionId, requestId }
    // Pin discovery through /send so an upgraded bridge cannot negotiate a
    // long wait on behalf of a hot-swapped 10 s client. Recheck each turn.
    const channel: Channel = {}
    const verified = await this.handshake(t.binding, signal, undefined, channel)
    const copy = t.configureWait?.(verified ? longTimeout : 0)
    const bridge = await openToolBridge(id, signal, t.invoke, t.disconnectPlan)
    const cancel = () => {
      void this.post('/cancel', id, AbortSignal.timeout(5000)).catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      let result
      try {
        result = status.parse(
          await this.post(
            '/send',
            {
              ...id,
              worldTools: bridge.credentials,
              prompt: copy?.prompt ?? t.prompt,
              rules: copy?.rules ?? t.rules,
              selection: t.selection,
              fullAccess: t.fullAccess,
            },
            signal,
            35000,
            channel,
          ),
        )
      } catch (e) {
        if (!(e instanceof Disconnected)) throw e
        t.disconnectPlan?.()
        signal.throwIfAborted()
        t.progress('正在重连 DSH')
        result = await this.status(id, t)
      }
      for (;;) {
        signal.throwIfAborted()
        if (result.state === 'unknown' || result.sessionId !== sessionId || result.requestId !== requestId)
          throw Error('DSH 回合归属或状态不明，请核对原生会话')
        if (result.state === 'complete') return { text: result.text ?? '', usage: result.usage }
        if (result.state === 'stopped') throw new DOMException('DSH 已停止本轮', 'AbortError')
        if (!['running', 'queued'].includes(result.state)) throw Error(result.error || 'DSH 回合未完成')
        t.progress(result.activity || '等待 DSH')
        await delay(this.pollMs, undefined, { signal })
        result = await this.status(id, t)
      }
    } catch (e) {
      if (!signal.aborted && e instanceof Disconnected) cancel()
      throw e
    } finally {
      t.disconnectPlan?.()
      signal.removeEventListener('abort', cancel)
      bridge.close()
    }
  }
}
