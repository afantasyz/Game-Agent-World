import type { Save } from '../storage'
import { HOST, type Settings, type Template } from '../shared/model'
import type { AgentView } from '../shared/agents'
import { ARENA, GAME_CONSOLE, BED_CONSOLE } from '../shared/defense'
import { GOMOKU, GOMOKU_TABLE, type GomokuStatus } from '../shared/gomoku'
import type { Delivery } from '../core/mailbox'
import type { GameToolExecutor } from '../core/tools'
import { deliveryFrame, direct, type ResumeGuard } from '../core/tools/listen'
import { parseCommand } from '../core/minigames/defense/commands'
import type { InvokeMeta } from './adapters/bridge'
import type { WakeupScheduler, Trigger } from './wakeup'
import type { FocusController } from './focus'

type Data = Record<string, unknown>
type Candidate = { item: Delivery; at: number; trigger?: Trigger }
type Receipt = {
  status: string
  causes: string[]
  remaining_waits?: number
  frame?: Data
  trigger?: Trigger
  events?: unknown[]
  messages?: unknown[]
}
type Waiting = {
  deadline: number
  source: string
  battle: boolean
  area: Set<string>
  finish?: (reply: Receipt) => void
}
const sources: Record<string, string> = {
  world_move_to: '移动',
  world_perform_action: '动作',
  world_interact: '互动',
  world_send_message: '发言',
  world_submit_plan: '计划',
}
const terminalActions = new Set(['poke', 'give_item', 'place_item', 'sit', 'release_hands', 'toggle'])
const message = (c: Candidate) => c.item.event.type === 'message'
const byPlayer = (c: Candidate) => c.item.event.actor === HOST && c.item.event.type !== 'weather'

// Only successful object receipts can carry a deferred acknowledgement.
// A plan's final action can qualify, but its internal steps never wait.
function eligible(
  name: string,
  args: Data,
  result: Data,
  origin: { mapId: string; x: number; y: number },
  force: boolean,
): boolean {
  if (
    result.error_code ||
    result.available === false ||
    result.executed === false ||
    result.executed === 'unknown'
  )
    return false
  switch (name) {
    case 'world_move_to':
      if (args.wait === false || result.status !== 'arrived') return false
      return (
        force ||
        (!args.target_entity_id &&
          result.map_id === origin.mapId &&
          (result.x !== origin.x || result.y !== origin.y))
      )
    case 'world_perform_action':
      return force || args.action === 'jump'
    case 'world_send_message':
      return !!result.msg_seq && (force || (Array.isArray(result.recipients) && !!result.recipients.length))
    case 'world_interact':
      return args.action !== 'minigame' && (force || terminalActions.has(String(args.action)))
    case 'world_submit_plan': {
      const results = result.results as Data[],
        steps = args.steps as { tool: string; args: Data }[]
      if (
        result.status !== 'completed' ||
        result.remaining_steps !== 0 ||
        results.length !== steps.length ||
        !results.every((r) => r.status === 'success' && r.executed === true && !r.error_code)
      )
        return false
      const tail = steps.at(-1)!,
        r = results.at(-1)!
      if (tail.tool === 'world_move_to')
        return (
          tail.args.wait !== false && (force || (!tail.args.target_entity_id && r.map_id === origin.mapId))
        )
      return eligible(tail.tool, tail.args, r, origin, force)
    }
    default:
      return false
  }
}

// A gate belongs to one active adapter.run, never to the save or the next
// model turn. The focus branch borrows Session.pending rather than racing it.
export class AutoWaitGate {
  private backlog: Candidate[] = []
  private manualAt?: number
  private current?: Waiting
  private count = 0
  private scheduled = false
  private peerTimer?: ReturnType<typeof setTimeout>
  constructor(
    private save: Save,
    private id: string,
    private template: Template,
    private settings: Settings,
    private scheduler: WakeupScheduler,
    private focus: FocusController,
    private signal: AbortSignal,
    private turnDeadline: number,
    private hostMs: number,
  ) {}
  readonly guard: ResumeGuard = {
    peerAt: (now, ambient) => this.scheduler.resumeAt(this.id, this.template, now, ambient),
    resumed: (player, now) => (player ? this.scheduler.reset(this.id) : this.scheduler.resumed(this.id, now)),
    muted: () => this.scheduler.paused || this.scheduler.playerOnly,
  }
  get waiting() {
    return !!this.current
  }
  view(now = Date.now()): AgentView['autoWait'] {
    const w = this.current
    return (
      w && {
        source: w.source,
        battle: w.battle,
        count: this.count,
        remaining_seconds: Math.max(0, Math.ceil((w.deadline - now) / 1000)),
      }
    )
  }
  // Called at delivery, including the time between wakeup and MCP discovery.
  offer(item: Delivery, trigger?: Trigger, at = Date.now()) {
    if (
      this.signal.aborted ||
      (!trigger && !direct(item) && !(item.event.type === 'message' && item.wake))
    )
      return false
    if (!this.backlog.some((c) => c.item.event.seq === item.event.seq))
      this.backlog.push({ item, trigger, at })
    if (this.backlog.length > this.settings.messageCapacity + this.settings.mailboxCapacity)
      this.backlog.shift()
    this.schedule()
    return true
  }
  manual() {
    if (this.signal.aborted) return false
    this.manualAt = Date.now()
    this.schedule()
    return true
  }
  mute() {
    this.backlog = this.backlog.filter(byPlayer)
  }
  // Message wake fallback is handled by Active.messages, a single owner.
  release(cursor: { mailbox: number; messages: number }) {
    if (this.manualAt !== undefined) this.scheduler.manual(this.id, this.template, this.manualAt)
    for (const c of this.backlog) {
      if (message(c)) continue
      if (c.trigger || c.item.event.seq > cursor.mailbox)
        this.scheduler.receive(c.item, this.template, c.at, c.trigger ?? null)
    }
    this.backlog = []
  }
  yield() {
    if (!this.current) return false
    if (!this.current.finish) return this.focus.yieldWait(this.id)
    this.current.finish({ status: 'yield', causes: [] })
    return true
  }
  private schedule() {
    if (!this.current?.finish || this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.poll()
    })
  }
  private actor?: GameToolExecutor
  poll(now = Date.now()) {
    const w = this.current,
      exec = this.actor
    if (!exec || !w?.finish || this.signal.aborted) return
    const cursor = exec.cursor
    const seen = (c: Candidate) =>
      message(c) ? Number(c.item.event.payload.msgSeq) <= cursor.messages : c.item.event.seq <= cursor.mailbox
    this.backlog = this.backlog.filter((c) => !!c.trigger || !seen(c))
    const batch: Candidate[] = []
    let retry = Infinity
    for (const c of this.backlog) {
      if (c.at > w.deadline) continue
      const ambient = message(c) && c.item.priority === 2 && !c.trigger
      if (ambient && !this.template.sensitive && !w.area.has(c.item.event.actor)) continue
      if (!byPlayer(c)) {
        const due = this.guard.peerAt(now, ambient)
        if (due > now) {
          retry = Math.min(retry, due)
          continue
        }
      }
      batch.push(c)
    }
    const manual = this.manualAt !== undefined && this.manualAt <= w.deadline
    if (!manual && !batch.length) {
      // An expired idle subscription is a real, one-shot trigger. Do not
      // misreport it as a timeout on every subsequent wait in this turn.
      const trigger = this.scheduler.resumeDeadline(this.id, this.template, now, w.deadline)
      if (trigger) {
        w.finish({ status: 'event', causes: ['condition'], trigger })
        return
      }
      if (now >= w.deadline) w.finish({ status: 'timeout', causes: [], remaining_waits: exec.remainingWaits })
      else if (retry < w.deadline && !this.peerTimer)
        this.peerTimer = setTimeout(() => {
          this.peerTimer = undefined
          this.poll()
        }, retry - now)
      return
    }
    this.guard.resumed(manual || batch.some(byPlayer), now)
    if (manual) this.manualAt = undefined
    this.backlog = this.backlog.filter((c) => !batch.includes(c))
    const trigger = batch.find((c) => c.trigger)?.trigger
    const causes = new Set<string>()
    if (manual) causes.add('manual')
    if (trigger) causes.add('condition')
    for (const c of batch)
      if (!seen(c)) causes.add(message(c) ? 'message' : direct(c.item) ? 'contact' : 'change')
    const data = deliveryFrame(
      this.save,
      this.id,
      cursor,
      batch.filter((c) => !seen(c)).map((c) => c.item),
    )
    w.finish({ status: 'event', causes: [...causes], ...data, ...(trigger ? { trigger } : {}) })
  }

  // Validate against the last board delivered to this player, not the
  // revision in a model-provided command or a snapshot taken at dispatch.
  prepare(exec: GameToolExecutor, name: string, input: unknown, meta?: InvokeMeta) {
    const acknowledge = this.focus.prepareGomoku(this.id, name, input)
    if (!Object.hasOwn(sources, name) || !input || typeof input !== 'object') return acknowledge
    const args = input as Data
    const start = Date.now(),
      world = this.save.world
    const a = world.actor(this.id),
      origin = { mapId: a.mapId, x: a.x, y: a.y }
    const game = world.defense?.role(this.id) ? world.defense : undefined
    const gomoku = world.gomoku?.role(this.id) ? world.gomoku : undefined
    const verb =
      name === 'world_interact' && args.target_entity_id === GAME_CONSOLE && typeof args.text === 'string'
        ? parseCommand(args.text).verb
        : ''
    const version = this.focus.boardVersion(this.id)
    if (
      game &&
      version !== undefined &&
      version !== game.battle.turnRevision &&
      (name === 'world_move_to' || (verb && !['status', 'exit', 'start'].includes(verb)))
    )
      throw Error('战棋回合已更新，请先用 status 获取新棋盘')
    return (result: Data) => {
      const mode = exec.phase
      acknowledge?.(result)
      if (game && (verb === 'start' || verb === 'status')) {
        result.battle ??= game.battle.status()
        this.focus.boardDelivered(this.id)
        return
      }
      if (
        mode === 'post_focus_grace' ||
        args.after === 'continue' ||
        meta?.batchTail === false ||
        meta?.batchSucceeded === false ||
        args.target_entity_id === BED_CONSOLE ||
        args.target_entity_id === GOMOKU_TABLE ||
        (name === 'world_move_to' && args.wait === false)
      )
        return
      let battle = false
      if (gomoku) {
        const role = gomoku.role(this.id)
        if (
          mode !== 'focus' ||
          world.gomoku !== gomoku ||
          a.mapId !== GOMOKU ||
          !role ||
          role === 'spectator'
        )
          return
        if (name === 'world_send_message' && result.msg_seq) {
          if (gomoku.phase !== 'playing' || gomoku.turn === role) {
            // The opponent may have played while the model was typing.
            if (version !== gomoku.turnRevision) {
              result.gomoku = gomoku.status(this.id)
              this.focus.boardDelivered(this.id)
            }
            return
          }
        } else {
          // Use the actual command receipt, including the new color on a
          // rematch. A newer move already in the timeline must still interrupt.
          const board = result.gomoku as GomokuStatus | undefined
          if (
            !acknowledge ||
            (result.command !== 'start' && result.command !== 'place') ||
            board?.phase !== 'playing' ||
            board.your_turn
          )
            return
        }
        battle = true
      } else if (game) {
        if (
          mode !== 'focus' ||
          !game.battle.running ||
          world.defense !== game ||
          a.mapId !== ARENA ||
          !game.role(this.id)
        )
          return
        const f = game.battle.fighters.get(this.id)
        if (!f?.hp) return
        if (f.canAct || f.canMove) {
          if (version !== game.battle.turnRevision) {
            result.battle = game.battle.status()
            this.focus.boardDelivered(this.id)
          }
          return
        }
        if (name !== 'world_send_message' && name !== 'world_move_to' && !verb) return
        battle = true
      } else if (!eligible(name, args, result, origin, args.after === 'wait')) return
      const timing = this.focus.timing(this.id)
      if (mode === 'focus' && !timing) return
      const now = Date.now()
      const desired = timing
        ? timing.heartbeat
        : Math.min(this.settings.listenDefault, this.settings.listenMax)
      const ms = Math.min(
        desired * 1000,
        (timing?.deadline ?? this.turnDeadline) - now - 30000,
        start + Math.min(meta?.timeoutMs ?? this.hostMs, this.hostMs) - now - 5000,
      )
      if (!Number.isFinite(ms) || ms < 1000) return
      if (
        exec.remainingCalls < 2 ||
        (meta?.remainingBatches ?? Infinity) < 3 ||
        (!timing && !exec.reserveListen())
      ) {
        return Promise.resolve({ status: 'limit', causes: [] })
      }
      const sent = name === 'world_submit_plan' ? (result.results as Data[]).at(-1)! : result
      const area = new Set<string>(
        sent.resolved_scope === 'area' && Array.isArray(sent.recipients) ? sent.recipients : [],
      )
      return this.wait(
        exec,
        {
          deadline: now + ms,
          source: gomoku ? '等对手落子' : battle ? '守卫战' : sources[name],
          battle,
          area,
        },
        timing ? ms : undefined,
      )
    }
  }

  private async wait(exec: GameToolExecutor, w: Waiting, focusLease?: number): Promise<Receipt> {
    this.signal.throwIfAborted()
    this.current = w
    this.actor = exec
    this.count++
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => {
      if (focusLease) this.focus.close(this.id)
      else w.finish?.({ status: 'stopped', causes: [] })
    }
    this.signal.addEventListener('abort', cancel, { once: true })
    try {
      if (focusLease) {
        const frame = (await this.focus.wait(this.id, {}, focusLease, this.guard)) as Data
        this.signal.throwIfAborted()
        if (frame.status === 'yield') return { status: 'yield', causes: [] }
        const causes = new Set<string>()
        if (frame.trigger) causes.add('condition')
        if (
          (Array.isArray(frame.messages) && frame.messages.length) ||
          (Array.isArray(frame.message_refs) && frame.message_refs.length)
        )
          causes.add('message')
        if (Array.isArray(frame.events))
          for (const e of frame.events)
            causes.add(e.kind === 'turn' || e.kind === 'move' ? 'turn' : e.kind ? 'critical' : 'contact')
        if (!causes.size) causes.add(frame.status === 'event' ? 'manual' : 'change')
        return {
          status: frame.status === 'diff' ? 'event' : String(frame.status),
          causes: [...causes],
          frame,
        }
      }
      const receipt = await new Promise<Receipt>((resolve) => {
        w.finish = (r) => {
          if (!w.finish) return
          w.finish = undefined
          resolve(r)
        }
        timer = setTimeout(() => this.poll(), Math.max(0, w.deadline - Date.now()))
        this.poll()
      })
      this.signal.throwIfAborted()
      // Only this wait expired. The host still owns the decision and can
      // perform another action without losing the rest of its wait budget.
      return receipt
    } finally {
      clearTimeout(timer)
      clearTimeout(this.peerTimer)
      this.peerTimer = undefined
      this.signal.removeEventListener('abort', cancel)
      this.current = undefined
      this.actor = undefined
    }
  }
}
