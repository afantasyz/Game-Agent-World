import { AutoWaitGate } from './autoWait'
import { PerceptionSensor } from './perception'
import { FocusController, exitNotice, type FocusExit } from './focus'
import type { ToolArgs } from '../core/tools/schema'
import { AcpAdapter } from './adapters/acp'
import { CodexAdapter } from './adapters/codex'
import { ApprovalCenter } from './approvals'
import type { Decision } from '../shared/agents'
import { ApiAdapter, apiScope } from './adapters/api'
import type { Delivery } from '../core/mailbox'
import { createHash, randomUUID } from 'node:crypto'
import { HOST, isDirectContact, worldToolsVersion, type Template, type Snapshot } from '../shared/model'
import type { AgentView, Control, Controls, Shot } from '../shared/agents'
import type { Save, Store } from '../storage'
import { imagePort } from './images'
import { McpTools } from './mcp/client'
import { GameToolExecutor } from '../core/tools'
import { WakeupScheduler, type Trigger, type Wake } from './wakeup'
import { buildPrompt } from './prompts'
import type { AgentAdapter } from './index'
import type { Outcome } from '../storage/memory'
import { workspace } from './workspace'
import { agentArtwork, ArtworkDrafts } from './artwork'
import { GOMOKU } from '../shared/gomoku'
import { presets } from '../assets/home'

type Active = {
  controller: AbortController
  timer?: ReturnType<typeof setTimeout>
  turn?: Outcome
  executor?: GameToolExecutor
  gate?: AutoWaitGate
  tool?: Promise<unknown>
  negotiating?: { manual: boolean; signals: { item: Delivery; at: number; trigger?: Trigger }[] }
  messages?: { item: Delivery; at: number; trigger?: Trigger }[]
}
type Screen = (request: Omit<Shot, 'id'>) => Promise<Uint8Array | undefined>
const toolScope = 'tools-' + worldToolsVersion + '-gomoku-encyclopedia-v1'
const reason = (e: unknown) => (e instanceof Error ? e.message.slice(0, 250) : '连接失败')
export class AgentRuntime {
  readonly focus: FocusController
  private readonly drafts = new ArtworkDrafts()
  private readonly sensors = new Map<string, PerceptionSensor>()
  private readonly idleChoreography: boolean
  // Cancellation invalidates the turn immediately, but the previous adapter
  // must finish closing its bridge before the same character can send again.
  private draining = new Set<string>()
  readonly scheduler = new WakeupScheduler()
  private approvals = new ApprovalCenter()
  private adapters: Record<Template['adapter'], AgentAdapter>
  private views = new Map<string, AgentView>()
  private active = new Map<string, Active>()
  private templates: Template[]
  private disposed = false
  constructor(
    private save: Save,
    private store: Store,
    private root: string,
    dsh: AgentAdapter,
    private screen?: Screen,
    api: AgentAdapter = new ApiAdapter((t) => store.apiKey(t)),
    native: { antigravity_acp: AgentAdapter; codex: AgentAdapter } = {
      antigravity_acp: new AcpAdapter(),
      codex: new CodexAdapter(),
    },
  ) {
    this.focus = new FocusController(save)
    this.adapters = { dsh, external_api: api, ...native }
    const { guard, limit, cooldown, messageCapacity, idleChoreography, patrolMinutes, fuseMinutes } =
      store.settings()
    this.scheduler.fuseMinutes = fuseMinutes
    this.idleChoreography = idleChoreography
    this.templates = store
      .templates()
      .map((t) => ({ ...t, guard, limit, cooldown, patrolMinutes: patrolMinutes ?? t.patrolMinutes ?? 0 }))
    for (const a of save.world.state.actors) {
      if (a.id === HOST) continue
      this.init(a.id)
    }
    save.world.onObjectUse = (id, target) => this.sensors.get(id)?.using(target)
    save.world.supplies.onRestock = (signal) => {
      for (const v of this.views.values()) {
        if (v.online && !this.scheduler.paused && !this.scheduler.playerOnly)
          this.active.get(v.id)?.executor?.restock(signal)
        if (
          !v.online ||
          v.state !== 'idle' ||
          this.active.has(v.id) ||
          !this.scheduler.slot(v.id).subscription ||
          save.world.actor(v.id).mapId !== signal.mapId
        )
          continue
        this.scheduler.restock(v.id, this.template(v), signal)
      }
    }
    save.world.log.onEntry = (entry) => {
      if (this.scheduler.paused) return
      for (const sensor of this.sensors.values()) sensor.event(entry, this.scheduler.playerOnly)
    }
    save.onDelivery = (item) => {
      const v = this.views.get(item.id)
      if (!v?.online || save.world.instance(item.id)) return
      const e = item.event
      // Keep the mailbox entry, but muted peer contacts must not interrupt a plan, listen or focus.
      if (this.scheduler.playerOnly && e.actor !== HOST && (e.type === 'message' || isDirectContact(e.type)))
        return
      const active = this.active.get(v.id)
      // A fused peer still has a real mailbox row, but no resumable signal.
      // Filter before staging for both this turn and the next: a player may
      // reset the fuse later in the very same save transaction.
      if (
        active?.gate &&
        e.actor !== HOST &&
        item.wake &&
        (e.type === 'message' || isDirectContact(e.type)) &&
        active.gate.guard.peerAt(Date.now()) === Infinity
      )
        return
      if (this.focus.has(v.id)) {
        const trigger = this.scheduler.match(item, this.template(v))
        this.focus.deliver(item, trigger)
        return
      }
      if (e.type === 'message' && !this.scheduler.paused) this.sensors.get(v.id)?.message(e)
      if (active?.executor?.interruptPlan(item)) {
        this.scheduler.match(item, this.template(v))
        if (e.actor === HOST && item.wake && e.type !== 'weather') this.scheduler.reset(v.id)
        return
      }
      const listening = active?.executor?.interruptListening(item)
      if (active?.turn && !active.executor?.report) {
        const at = Date.now(),
          t = this.template(v)
        const trigger = this.scheduler.match(item, t, at)
        if (e.actor === HOST && item.wake && e.type !== 'weather') this.scheduler.reset(v.id)
        const held = listening || active.gate?.offer(item, trigger, at)
        if (e.type === 'message') {
          if (item.wake) {
            const messages = (active.messages ??= [])
            messages.push({ item, at, trigger })
            if (messages.length > messageCapacity) messages.shift()
          }
          return
        }
        if (
          !held &&
          active.negotiating &&
          (trigger || (item.wake && item.event.target === v.id && isDirectContact(item.event.type)))
        ) {
          active.negotiating.signals.push({ item, trigger, at })
          if (active.negotiating.signals.length > messageCapacity) active.negotiating.signals.shift()
        } else if (!held) this.scheduler.receive(item, t, at, trigger ?? null)
        return
      }
      this.scheduler.receive(item, this.template(v))
    }
  }
  private watch(v: AgentView) {
    const { id } = v
    this.sensors.set(
      id,
      new PerceptionSensor(this.save.world, id, (actor, level) => {
        // During a live turn facts ride the next tool, never a second queued turn.
        if (v.online && v.state === 'idle' && !this.active.has(id) && !this.focus.has(id))
          this.scheduler.perceive(id, this.template(v), actor, level)
      }),
    )
  }
  private init(id: string) {
    const { templateId, idle } = this.save.memory.session(id),
      t = this.templates.find((t) => t.id === templateId)
    this.views.set(id, {
      id,
      templateId,
      idle,
      missing: !t,
      api: t?.adapter === 'external_api',
      available: !!t,
      adapter: t?.adapter,
      fullAccess: t?.adapter !== 'external_api' && t?.sandbox === 'full',
      online: false,
      state: 'offline',
      fused: false,
      activity: !t ? '原模板已删除' : '离线',
    })
  }
  private template(v: AgentView) {
    const t = this.templates.find((t) => t.id === v.templateId)
    if (!t) throw Error('原模板已删除，请在人物配置中检查模板')
    return t
  }
  private binding(id: string, t: Template) {
    const { sessionId } = this.save.memory.session(id)
    return {
      sessionId,
      cwd: t.adapter === 'external_api' ? '' : workspace(this.root, this.save.id, t.cwd),
      title: '星屿小屋 · ' + this.save.name + ' · ' + this.save.world.actor(id).name,
    }
  }
  private status(v: AgentView, state: AgentView['state'], activity: string) {
    if (v.state === state && v.activity === activity) return
    v.state = state
    v.activity = activity
    this.save.memory.runtime(v.id, state)
  }
  approve(id: string, decision: Decision) {
    this.approvals.decide(id, decision, (actor) => this.active.get(actor)?.turn?.turn)
  }
  snapshot(): Controls {
    const approvals = this.approvals.list()
    return {
      approvals,
      paused: this.scheduler.paused,
      playerOnly: this.scheduler.playerOnly,
      agents: [...this.views.values()].map((v) => {
        const slot = this.scheduler.slot(v.id)
        const dueAt = slot.alarm
          ? Math.max(slot.alarm.due, (slot.last ?? 0) + this.template(v).cooldown * 1000)
          : undefined
        const overlay = approvals.some((p) => p.characterId === v.id)
          ? { state: 'approval' as const, activity: '等待本机工具审批' }
          : this.active.get(v.id)?.executor?.listening
            ? { state: 'listening' as const, activity: '等待消息或事件' }
            : {}
        return {
          ...v,
          ...overlay,
          focus: this.focus.view(v.id),
          autoWait: this.active.get(v.id)?.gate?.view(),
          subscription: slot.subscription ? this.scheduler.watch(v.id, this.template(v)) : undefined,
          dueAt,
          timerKind: slot.alarm?.kind,
          fused: slot.fused,
          fusedUntil: slot.fusedUntil,
          pending: slot.pending?.count,
        }
      }),
    }
  }
  project(s: Snapshot) {
    s.taskRevision = this.save.tasks.revision
    s.controls = this.snapshot()
    for (const a of s.actors) a.agent = s.controls.agents.find((v) => v.id === a.id)
    return s
  }
  private releaseForSleep(v: AgentView) {
    const world = this.save.world,
      a = world.actor(v.id),
      partner = a.following ?? a.partner
    if (v.idle === 'sleep' && partner) world.execute(v.id, { type: 'release_all' })
  }
  private enterFocus(v: AgentView, request: ToolArgs<'world_enter_focus'>) {
    if (this.save.world.instance(v.id)?.role(v.id) === 'spectator') throw Error('观战者不进入对局专注')
    if (!v.online || this.scheduler.paused || v.state === 'error') throw Error('请先上线并恢复运行')
    if (this.focus.has(v.id)) throw Error('已在专注中')
    if (this.active.has(v.id) || this.draining.has(v.id))
      throw Error('角色正在处理本轮，请等待收尾或先停止本轮')
    this.launch(
      v,
      this.template(v),
      {
        reason: '用户开启专注：' + request.reason,
        priority: 0,
        count: 1,
        due: Date.now(),
        previews: [],
        player: true,
      },
      request,
    )
  }
  private stop(v: AgentView, offline: boolean, exit?: FocusExit, pausing = false) {
    const { id } = v,
      run = this.active.get(id)
    this.save.world.idle.cancel(id)
    this.sensors.get(id)?.reset()
    const focused = this.focus.has(id)
    const wasWatching = this.save.world.instance(id)?.role(id) === 'spectator'
    if (focused) {
      this.focus.close(id)
      exit ??= {
        reason: 'focus_stopped',
        summary: offline ? '离线，已结束专注' : this.scheduler.paused ? '暂停，已结束专注' : '用户已退出专注',
      }
    }
    this.scheduler.clear(id, !pausing)
    if (run) {
      clearTimeout(run.timer)
      run.controller.abort()
      this.active.delete(id)
      // MCP discovery can be cancelled before the executor exists. A turn
      // already in the arena must still not enter the home turn history.
      if (run.turn && !run.executor?.instanceTurn && !this.save.world.instance(id)) {
        run.turn.usage = v.usage
        run.turn.calls = run.executor?.calls ?? 0
        this.save.memory.finish({
          ...run.turn,
          reason: exit?.reason ?? run.turn.reason,
          state: 'stopped',
          summary: exit?.summary ?? '已停止',
        })
      }
      this.scheduler.finish(id)
    }
    this.save.world.leaveInstance(id)
    if (v.online && !this.save.world.actor(id).following)
      this.save.world.execute(id, { type: 'walk', x: 0, y: 0 })
    if (offline || !v.online) {
      this.drafts.clear(id)
      this.sensors.delete(id)
      v.online = false
      this.save.world.online.delete(id)
      this.status(v, 'offline', '离线')
    } else
      this.status(
        v,
        this.scheduler.paused ? 'paused' : 'idle',
        this.scheduler.paused ? '已暂停' : (exit?.summary ?? '已停止本轮'),
      )
    if ((focused || wasWatching) && v.online && !this.scheduler.paused)
      this.scheduler.idle(id, this.template(v))
  }
  private syncAppearance(id: string, { skinId, hair, clothes, accent }: Template) {
    Object.assign(this.save.world.actor(id), { skinId, hair, clothes, accent })
  }
  async control(c: Control) {
    if (this.disposed) throw Error('存档已关闭')
    if ('value' in c) {
      if (c.op === 'pause') {
        this.scheduler.paused = c.value
        for (const v of this.views.values())
          if (v.online || this.active.has(v.id)) {
            if (c.value) this.stop(v, false, undefined, true)
            else if (v.state === 'paused') {
              this.sensors.get(v.id)?.reset()
              this.status(v, 'idle', '已恢复')
              this.scheduler.idle(v.id, this.template(v))
            }
          }
      } else {
        this.scheduler.playerOnly = c.value
        for (const sensor of this.sensors.values()) sensor.reset()
        if (c.value)
          for (const run of this.active.values()) {
            run.executor?.stopListening()
            run.gate?.mute()
            if (run.negotiating)
              run.negotiating.signals = run.negotiating.signals.filter((c) => c.item.event.actor === HOST)
            run.messages = run.messages?.filter((m) => m.item.event.actor === HOST)
          }
        for (const v of this.views.values())
          if (c.value && !this.scheduler.slot(v.id).pending?.player) this.scheduler.clear(v.id)
          else if (!c.value && v.state === 'idle') this.scheduler.idle(v.id, this.template(v))
      }
    } else {
      const id = c.id,
        v = this.views.get(id)
      if (!v) throw Error('当前存档找不到角色')
      switch (c.op) {
        case 'enterFocus':
          this.enterFocus(v, { reason: c.reason ?? '用户开启实时协作' })
          break
        case 'exitFocus':
          if (this.focus.has(id)) this.focus.exit(id, { reason: 'user_exit', summary: '用户请求退出专注' })
          break
        case 'reset':
          this.scheduler.reset(id)
          if (v.state === 'idle' && !this.scheduler.slot(id).alarm) this.scheduler.idle(id, this.template(v))
          break
        case 'stop':
        case 'offline':
          this.stop(v, c.op === 'offline')
          break
        case 'skin':
          if (
            c.skinId !== 'guest' &&
            !presets.some((p) => p.skinId === c.skinId) &&
            !Object.hasOwn(this.save.world.registry.skins, c.skinId)
          )
            throw Error('请先启用对应的皮肤资源包')
          this.save.world.actor(id).skinId = c.skinId
          break
        case 'syncAppearance':
          this.syncAppearance(id, this.template(v))
          break
        case 'rebind':
        case 'rebuild': {
          const next = c.op === 'rebind' ? c.templateId : v.templateId
          const template = this.templates.find((t) => t.id === next)
          if (!template) throw Error('请选择有效模板')
          this.stop(v, true)
          this.scheduler.reset(id)
          this.save.memory.reset(id, next)
          if (c.op === 'rebind' && c.syncAppearance !== false) this.syncAppearance(id, template)
          this.init(id)
          break
        }
        case 'online': {
          if (this.scheduler.paused) throw Error('请先恢复全局运行')
          if (v.online || this.active.has(id)) break
          const t = this.template(v),
            controller = new AbortController()
          this.active.set(id, { controller })
          this.status(v, 'waking', '正在登记会话')
          try {
            await this.adapters[t.adapter].bind(this.binding(id, t), controller.signal, t)
            controller.signal.throwIfAborted()
            v.warning = this.adapters[t.adapter].warning
            v.online = true
            this.save.world.online.add(id)
            this.watch(v)
            this.status(v, 'idle', '已上线，等待唤醒')
            this.scheduler.idle(id, t)
          } catch (e) {
            if (controller.signal.aborted) return this.snapshot()
            this.status(v, 'error', reason(e))
            throw e
          } finally {
            if (!controller.signal.aborted) this.active.delete(id)
          }
          break
        }
        case 'wake': {
          if (this.focus.has(id)) {
            this.focus.signal(id, true)
            break
          }
          if (!v.online || this.scheduler.paused) throw Error('请先上线并恢复运行')
          const negotiating = this.active.get(id)?.negotiating
          if (negotiating) {
            this.scheduler.reset(id)
            negotiating.manual = true
            break
          }
          const call = this.active.get(id)?.executor
          if (call?.interruptListening() || call?.interruptPlan() || this.active.get(id)?.gate?.manual()) {
            this.scheduler.reset(id)
            break
          }
          this.scheduler.manual(id, this.template(v))
          break
        }
      }
    }
    this.save.persist()
    this.tick(false)
    return this.snapshot()
  }
  tick(advancePlans = true) {
    if (this.disposed) return
    const now = Date.now()
    if (advancePlans && !this.scheduler.paused) {
      for (const sensor of this.sensors.values()) sensor.tick(this.scheduler.playerOnly, now)
    }
    for (const v of this.views.values()) {
      if (!v.online || this.scheduler.paused) {
        this.scheduler.recover(v.id, now)
        continue
      }
      const available = !this.active.has(v.id) && !this.draining.has(v.id)
      // Busy turns don't poll take(). Keep the displayed deadline truthful
      // even if an in-flight request lasts longer than the fuse.
      if (!available || v.state !== 'idle') this.scheduler.recover(v.id, now)
      const live = this.active.get(v.id)
      live?.executor?.pollListening(now)
      live?.gate?.poll(now)
      if (this.focus.has(v.id)) {
        this.focus.poll(v.id)
        continue
      }
      if (!available) {
        // The adapter is awaiting this very call, not blocking world simulation.
        if (advancePlans) this.active.get(v.id)?.executor?.tickPlan()
        continue
      }
      const slot = this.scheduler.slot(v.id)
      if (v.state !== 'idle') continue
      const role = this.save.world.instance(v.id)?.role(v.id)
      if (role) {
        slot.alarm = undefined
        if (role !== 'spectator') {
          this.enterFocus(v, {
            reason: this.save.world.room(this.save.world.actor(v.id).mapId).name,
            interval_seconds: 3,
          })
          continue
        }
        if (!slot.pending?.player) {
          this.scheduler.recover(v.id, now)
          continue
        }
      }
      if (slot.fused || slot.pending || slot.alarm || slot.subscription) {
        const t = this.template(v),
          wake = this.scheduler.take(v.id, t)
        if (wake) {
          this.launch(v, t, wake)
          continue
        }
      }
      if (slot.pending) this.save.world.idle.cancel(v.id)
      else if (advancePlans && this.idleChoreography) this.save.world.idle.tick(v.id, v.idle)
    }
  }
  private launch(v: AgentView, t: Template, wake: Wake, prearm?: ToolArgs<'world_enter_focus'>) {
    this.save.world.idle.cancel(v.id)
    void this.run(v, t, wake, prearm).catch((e) => {
      if (!this.disposed) {
        this.focus.close(v.id)
        this.save.world.leaveInstance(v.id)
        this.status(v, 'error', reason(e))
        this.drafts.clear(v.id)
        this.sensors.delete(v.id)
        v.online = false
        this.save.world.online.delete(v.id)
      }
    })
  }
  private async run(v: AgentView, t: Template, wake: Wake, prearm?: ToolArgs<'world_enter_focus'>) {
    const { id } = v,
      controller = new AbortController(),
      signal = controller.signal
    const { world, memory } = this.save
    const { sessionId, cursor, responseId, responseScope, threadId, nativeScope, bootstrap } =
      memory.session(id)
    const turn: Outcome = {
      id,
      sessionId,
      turn: randomUUID(),
      calls: 0,
      reason: wake.reason,
      started: Date.now(),
      cursor,
      state: 'failed',
      summary: '',
    }
    const active: Active = { controller, turn }
    this.active.set(id, active)
    v.usage = undefined
    this.status(v, 'waking', '正在唤醒')
    let focusExit: FocusExit | undefined
    active.timer = setTimeout(
      () => controller.abort(new DOMException('模型回合超时', 'TimeoutError')),
      600000,
    )
    const external = t.adapter === 'external_api'
    const settings = this.store.settings()
    const adapter = this.adapters[t.adapter]
    const configure = (ms: number) => {
      active.gate =
        settings.autoWait && ms > 0
          ? new AutoWaitGate(
              this.save,
              id,
              t,
              settings,
              this.scheduler,
              this.focus,
              signal,
              turn.started + 600000,
              ms,
            )
          : undefined
      if (active.executor) {
        active.executor.autoWait = !!active.gate
        active.executor.guard = active.gate?.guard
        active.executor.eventFilters = ms > 0 || !adapter.negotiatesWait
      }
      const early = active.negotiating
      active.negotiating = undefined
      if (early?.manual && !active.gate?.manual()) this.scheduler.manual(id, t)
      for (const c of early?.signals ?? [])
        if (!active.gate?.offer(c.item, c.trigger, c.at))
          this.scheduler.receive(c.item, t, c.at, c.trigger ?? null)
      for (const m of active.messages ?? []) active.gate?.offer(m.item, m.trigger, m.at)
    }
    if (adapter.negotiatesWait) active.negotiating = { manual: false, signals: [] }
    else configure(adapter.autoWaitMs?.(t, sessionId) ?? 0)
    const mcp = new McpTools(external ? (picture) => this.drafts.add(id, picture) : undefined)
    try {
      const binding = this.binding(id, t)
      if (external && t.mcpServers?.length) {
        await mcp.connect(
          this.store.mcp.connections(t.mcpServers, (id) => mcp.failed.push(id)),
          signal,
        )
        signal.throwIfAborted()
      }
      const sensor = this.sensors.get(id)
      const images = imagePort(this.save, this.store, id, t, binding.cwd, signal, mcp, this.screen)
      const executor = (active.executor = new GameToolExecutor(
        this.save,
        id,
        signal,
        t.budget,
        images,
        settings,
        {
          enter: (request, delivered) => {
            const result = this.focus.enter(
              id,
              request,
              settings,
              delivered,
              (exit, notified) => {
                if (this.save.world.instance(id)?.role(id) !== 'spectator') this.save.world.leaveInstance(id)
                sensor?.buffer.consume()
                focusExit = exit
                active.executor!.grace(notified ? undefined : exitNotice(exit))
                this.status(v, 'thinking', '专注已结束，等待主动挂机')
                clearTimeout(active.timer)
                active.timer = setTimeout(() => {
                  if (this.active.get(id) !== active) return
                  this.stop(v, false, { reason: 'focus_grace_timeout', summary: '专注收尾超时' })
                  this.save.persist()
                }, 90000)
              },
              !!active.gate,
            )
            sensor?.buffer.consume() // The full focus baseline replaces earlier signals.
            this.scheduler.clear(id)
            this.scheduler.reset(id)
            this.scheduler.slot(id).busy = true
            v.idle = 'stand'
            this.status(v, 'focus', request.reason)
            clearTimeout(active.timer)
            active.timer = setTimeout(
              () => this.focus.exit(id, { reason: 'focus_timeout', summary: '专注时长已达上限' }),
              result.focus.max_minutes * 60000,
            )
            return result
          },
          exit: (summary) => this.focus.exit(id, { reason: 'agent_exit', summary }, true),
          view: () => this.focus.view(id),
          beforeAction: () => this.focus.beforeAction(id),
          wait: (args) => this.focus.wait(id, args, Infinity, active.gate?.guard),
        },
        (frame) => sensor?.consume(frame) ?? [],
        (target) => this.snapshot().agents.find((a) => a.id === target)?.state,
        agentArtwork(
          this.save,
          this.root,
          binding.cwd,
          !!t.cwd,
          external ? { pool: this.drafts, owner: id } : undefined,
        ),
      ))
      executor.autoWait = !!active.gate
      executor.legacyIdle = t.adapter === 'dsh'
      executor.guard = active.gate?.guard
      executor.onMessagesRead = (through) => sensor?.buffer.acknowledge(through)
      executor.onPlanProgress = (line) => this.status(v, 'executing_plan', line)
      // The host can take another request to acknowledge a sealed turn.
      // Start watching at tool acceptance, not at the later transport EOF.
      executor.onIdle = (report) => this.scheduler.idle(id, t, report, Date.now(), world.state.eventSeq)
      executor.subscription = () => this.scheduler.watch(id, t)
      let enrollment = prearm && !adapter.negotiatesWait ? executor.enter(prearm) : undefined
      const envelope = () =>
        enrollment
          ? '[单回合专注 · 已开启] 直接行动，' +
            (active.gate
              ? '收尾动作自动等待，无动作时可用 world_focus_wait 旁听。'
              : '随后 world_focus_wait 等待增量。') +
            '退出专注后请主动 world_enter_idle。以下为基准游戏数据：\n' +
            JSON.stringify(this.save.actorIds.output(enrollment)) +
            (this.scheduler.playerOnly ? '\n当前已禁互聊，只能私聊用户。' : '')
          : undefined
      const skills = this.store.skills()
      // Managed sessions pin the agent's tools and instructions when created.
      // Changes to active rules require a fresh snapshot, not a stale resume.
      const managed = external && t.provider === 'qwen_agent'
      const config = managed
        ? createHash('sha256')
            .update(
              JSON.stringify([
                toolScope,
                !!active.gate,
                mcp.specs,
                t.vision,
                world.actor(id).name,
                settings.prompt,
                t.persona,
                skills.filter((k) => k.enabled && t.skills.includes(k.id)),
                settings.listenDefault,
                settings.listenMax,
                settings.listenLimit,
              ]),
            )
            .digest('hex')
        : undefined
      const scope = managed || (external && t.provider === 'qwen') ? apiScope(t, config) : undefined
      const previous = scope && scope === responseScope ? responseId : undefined
      const senses = sensor?.consume()
      const assemble = (restore: boolean) =>
        buildPrompt(this.save, id, t, settings.prompt, skills, wake, restore, settings, senses, !!active.gate)
      const local = t.adapter === 'codex' || t.adapter === 'antigravity_acp' ? t.adapter : undefined
      const scopeKey = JSON.stringify([
        local,
        t.endpoint,
        binding.cwd,
        // Codex pins dynamic tool schemas at thread/start. Do not resume a stale schema.
        ...(local === 'codex' ? [toolScope, !!active.gate] : []),
        ...(t.sandbox === 'full' ? ['full'] : []),
      ])
      const resume = local && scopeKey === nativeScope ? threadId : undefined
      const { rules, prompt, warning } = assemble((external && !previous) || (!!local && !resume))
      v.warning =
        [
          this.adapters[t.adapter].warning,
          settings.autoWait && !active.gate && (local || managed)
            ? '宿主工具回执时限未确认，已保留显式等待'
            : undefined,
          warning,
          mcp.failed.length ? '未挂载 MCP：' + mcp.failed.join('、') : undefined,
        ]
          .filter(Boolean)
          .join('；') || undefined
      // Unlike a previous_response_id chain, both remote IDs are mutable.
      // A stopped/crashed turn must not resume a session awaiting old tools.
      // Commit the handle again only alongside a successful turn's cursors.
      if (scope && responseId) {
        memory.forgetResponse(id)
        this.save.persist()
      }
      const transport = adapter.run({
        autoWait: !!active.gate,
        configureWait: (ms) => {
          signal.throwIfAborted()
          configure(ms)
          if (prearm && !enrollment) enrollment = executor.enter(prearm)
          const updated = assemble(false)
          v.warning =
            [
              adapter.warning ||
                (settings.autoWait && !active.gate ? '旧桥未启用自动等待，沿用显式监听' : undefined),
              updated.warning,
            ]
              .filter(Boolean)
              .join('；') || undefined
          return { rules: updated.rules, prompt: envelope() ?? updated.prompt }
        },
        phase: () => executor.phase,
        disconnectPlan: () => {
          if (this.active.get(id) !== active || signal.aborted) return
          if (
            active.tool ||
            executor.planning ||
            executor.listening ||
            active.gate?.waiting ||
            this.focus.view(id)?.waiting
          ) {
            controller.abort(new Error('等待时工具连接已断开'))
            this.focus.close(id)
          }
        },
        native: local
          ? {
              template: t,
              threadId: resume,
              bootstrap,
              saveThread: (nativeId) => {
                signal.throwIfAborted()
                memory.rememberThread(id, sessionId, scopeKey, nativeId)
                this.save.persist()
              },
              approve: (title, detail) =>
                this.approvals.request(
                  { characterId: id, characterName: world.actor(id).name, turnId: turn.turn, adapter: local },
                  signal,
                  title,
                  detail,
                ),
            }
          : undefined,
        api: external
          ? {
              template: t,
              history: memory.history(id),
              extras: mcp.specs,
              rejectVision: (failure) => {
                images.unavailable = failure
              },
              responseId: previous,
              rebuild: () => {
                signal.throwIfAborted()
                return assemble(true).rules
              },
            }
          : undefined,
        sessionId,
        requestId: turn.turn,
        binding,
        signal,
        rules,
        prompt: envelope() ?? prompt,
        fullAccess: v.fullAccess,
        selection: t.model ? { provider: t.provider ?? '', model: t.model } : undefined,
        progress: (activity, usage) => {
          if (!signal.aborted && usage) v.usage = usage
          if (!signal.aborted && v.state !== 'executing_plan')
            this.status(
              v,
              this.focus.has(id) ? 'focus' : activity.startsWith('工具：') ? 'tool' : 'thinking',
              activity.slice(0, 160),
            )
        },
        invoke: async (name, input, meta) => {
          signal.throwIfAborted()
          const check = () => {
            if ((executor.phase !== 'normal' || world.instance(id)) && this.scheduler.playerOnly) {
              const args = input as {
                scope?: string
                target_id?: string
                target_ids?: string[]
                target_entity_id?: string
              }
              if (
                (name === 'world_send_message' &&
                  (args?.scope !== 'private' ||
                    !(
                      args.target_id === HOST ||
                      (args.target_ids?.length === 1 && args.target_ids[0] === HOST)
                    ))) ||
                (name === 'world_interact' &&
                  world.state.actors.some(
                    (a) => a.id === this.save.actorIds.resolve(args?.target_entity_id ?? '') && a.id !== HOST,
                  ))
              )
                throw Error('已禁互聊，专注期间只可与用户直接互动')
            }
            if (name === 'world_listen_messages' && this.scheduler.playerOnly) throw Error('已禁互聊，请挂机')
          }
          if (active.gate?.waiting) {
            check()
            executor.validateSibling(name, input)
            if (active.gate.yield()) {
              await active.tool
              signal.throwIfAborted()
            }
          }
          if (executor.planning) throw Error('请串行调用，等待当前计划返回')
          if (active.tool) throw Error('请串行调用，等待当前工具返回')
          if (this.focus.has(id)) this.focus.poll(id)
          this.status(v, this.focus.has(id) ? 'focus' : 'tool', '工具：' + name.slice(0, 64))
          try {
            const pending = executor.execute(
              name,
              input,
              check,
              external && name.startsWith('mcp_') ? () => mcp.invoke(name, input) : undefined,
              {
                batchId: meta?.batchId,
                afterCommit: active.gate
                  ? active.gate.prepare(executor, name, input, meta)
                  : this.focus.prepareGomoku(id, name, input),
              },
            )
            active.tool = pending
            return await pending
          } finally {
            active.tool = undefined
            if (!signal.aborted) this.status(v, this.focus.has(id) ? 'focus' : 'thinking', '正在整理结果')
          }
        },
      })
      this.draining.add(id)
      const result = await transport.finally(() => this.draining.delete(id))
      signal.throwIfAborted()
      if (executor.planning) throw Error('计划尚未结算，宿主提前结束回合')
      if (active.tool) throw Error('工具回执尚未交付，宿主提前结束回合')
      // A wait timeout is only a tool result, never a substitute for a host decision.
      if (!result.text.trim() && !executor.sealed) throw Error('模型未返回文本或收尾工具')
      turn.responseId = result.responseId
      turn.responseScope = scope
      turn.report =
        executor.report ??
        (active.gate && executor.phase === 'normal'
          ? {
              activity: v.idle === 'sit_rest' && !world.actor(id).seat ? 'stand' : v.idle,
              summary: result.text.trim().slice(0, 500),
            }
          : { activity: 'stand', summary: result.text.slice(0, 500), fallback: true })
      turn.cursor = { ...executor.cursor }
      v.usage = turn.usage = result.usage
      turn.state = 'complete'
      turn.summary = turn.report.summary
      if (focusExit) {
        turn.reason += ' · ' + focusExit.reason
        if (turn.summary !== focusExit.summary)
          turn.summary = (focusExit.summary + ' · ' + turn.summary).slice(0, 800)
      }
    } catch (e) {
      if (this.active.get(id) !== active) return
      const cause = signal.aborted ? signal.reason : e
      turn.state =
        signal.aborted && signal.reason?.name === 'TimeoutError'
          ? 'timeout'
          : cause instanceof Error && cause.name === 'AbortError'
            ? 'stopped'
            : 'failed'
      turn.summary = reason(signal.aborted ? signal.reason : e)
    } finally {
      mcp.close()
      clearTimeout(active.timer)
    }
    if (this.active.get(id) !== active) return
    this.focus.close(id)
    controller.abort()
    this.active.delete(id)
    this.scheduler.finish(id)
    turn.calls = active.executor?.calls ?? 0
    turn.usage ??= v.usage
    // The adapter's free text (including automatic fallbacks) can quote team chat.
    // Keep the original home's acknowledgements, never journal a temporary turn.
    const watching = turn.state === 'complete' && world.instance(id)?.role(id) === 'spectator'
    if (active.executor?.instanceTurn || world.instance(id)) {
      if (!watching) world.leaveInstance(id)
      if (turn.state === 'complete') this.save.checkpoint(id, sessionId, turn.cursor)
      if (turn.state === 'complete')
        turn.summary = watching
          ? '正在观战'
          : active.executor?.instanceMap === GOMOKU
            ? '已返回静谧书房'
            : '已返回温馨卧室'
      turn.report = { activity: 'stand', summary: turn.summary }
      active.messages = undefined
    } else memory.finish(turn)
    if (turn.state === 'complete') {
      if (!active.executor?.instanceTurn) active.gate?.release(turn.cursor)
      for (const { item, at, trigger } of active.messages ?? []) {
        if (Number(item.event.payload.msgSeq) > turn.cursor.messages)
          this.scheduler.receive(item, t, at, trigger ?? null)
      }
      v.idle = turn.report!.activity
      this.releaseForSleep(v)
      this.status(v, 'idle', turn.summary)
      if (watching) this.scheduler.clear(id, true)
      else if (!active.executor?.report || active.executor.instanceTurn)
        this.scheduler.idle(id, t, turn.report)
    } else {
      this.drafts.clear(id)
      this.sensors.delete(id)
      v.online = false
      world.online.delete(id)
      this.scheduler.clear(id, true)
      this.status(v, 'error', turn.summary)
    }
    this.save.persist()
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.save.world.onObjectUse = undefined
    this.save.world.supplies.onRestock = undefined
    this.save.world.log.onEntry = undefined
    this.drafts.clear()
    this.sensors.clear()
    this.save.onDelivery = undefined
    for (const v of this.views.values()) if (this.active.has(v.id) || v.online) this.stop(v, true)
  }
}
