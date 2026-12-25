import { randomUUID } from 'node:crypto'
import { ActionError } from '../actionError'
import { grid } from '../world/path'
import { HOST, interactionRole, type Position } from '../../shared/model'
import type { Delivery } from '../mailbox'
import type { WorldCore } from '../world'
import { approachInteraction, perform } from '../tools/actions'
import type { Plan, Step } from '../tools/schema'

export function interrupts(plan: Plan, { event, id, wake, priority }: Delivery) {
  const { actor, type, target, payload } = event
  if (actor === id || (type === 'release_hands' && payload.automatic)) return false
  const contact = interactionRole(type, actor, target, id) === 'passive'
  const chat = type === 'message' && wake
  if (actor === HOST && (contact || chat)) return true
  const flags = plan.interrupt_on ?? []
  if (type === 'weather') return flags.includes('weather_change')
  if (chat && payload.scope === 'area')
    return flags.includes('area_message') || (flags.includes('agent_interact') && priority === 1)
  return (contact || chat) && flags.includes('agent_interact')
}

type Effect = {
  status: 'success' | 'failed' | 'interrupted'
  executed: boolean | 'unknown'
  retryable: boolean
  error_code?: string
  cooldown_left?: number
  error?: string
  target_entity_id?: string
  event_seq?: number
  [key: string]: unknown
}
export type StepResult = Effect & { step: number; tool: Step['tool'] }
export type PlanReceipt = {
  plan_id: string
  status: 'completed' | 'interrupted' | 'timeout'
  completed_steps: number
  total_steps: number
  remaining_steps: number
  results: StepResult[]
  interrupted_by?: string
  interrupt_messages?: Record<string, unknown>[]
  interrupt_event?: { seq: number; type: string; actor: string }
  error_code?: string
}

// Owned by one pending tool call, never a second actor controller. The only
// clock that advances actions is the game's 20 Hz loop.
export class PlanRunner {
  readonly planId = randomUUID()
  readonly started = Date.now()
  readonly results: StepResult[] = []
  private ready = 0
  private attempted = false
  private moving?: { path: Position[]; end: Position; until: number; retried: boolean }
  private terminal?: PlanReceipt
  constructor(
    readonly plan: Plan,
    private world: WorldCore,
    private id: string,
  ) {
    this.stop()
  }
  get progress() {
    return '第 ' + (this.results.length + 1) + '/' + this.plan.steps.length + ' 步 · ' + this.plan.goal
  }
  private stop() {
    const a = this.world.actor(this.id)
    if (!a.following) this.world.motion.walk(a, { x: 0, y: 0 })
  }
  private location() {
    const a = this.world.actor(this.id)
    return { map_id: a.mapId, ...grid(a) }
  }
  private push(fields: Effect) {
    const i = this.results.length
    const { tool, args } = this.plan.steps[i]
    const target =
      'target_entity_id' in args ? args.target_entity_id : 'target_id' in args ? args.target_id : undefined
    this.results.push({
      ...this.location(),
      ...(target ? { target_entity_id: target } : {}),
      ...('action' in args ? { action: args.action } : {}),
      ...fields,
      step: i + 1,
      tool,
    })
    this.attempted = false
    this.moving = undefined
  }
  private outcome() {
    return {
      plan_id: this.planId,
      completed_steps: this.results.filter((r) => r.status === 'success').length,
      total_steps: this.plan.steps.length,
      remaining_steps: this.plan.steps.length - this.results.length,
      results: this.results.slice(),
    }
  }
  // For crash recovery only: completed effects are journalled without any
  // queue, tool input, or instruction that could resume the plan on load.
  snapshot(): PlanReceipt {
    return (
      this.terminal ?? {
        ...this.outcome(),
        status: 'interrupted',
        interrupted_by: '计划未结算，仅保留已确认的步骤',
        error_code: 'INCOMPLETE',
      }
    )
  }
  interrupt(reason: string, code = 'INTERRUPTED'): PlanReceipt {
    if (this.terminal) return this.terminal
    if (this.attempted) {
      const move = this.plan.steps[this.results.length].tool === 'world_move_to'
      this.push({
        status: 'interrupted',
        executed: move && !!this.moving,
        ...(move ? { arrived: false } : {}),
        retryable: false,
        error_code: code,
        error: reason,
      })
    }
    this.stop()
    return (this.terminal = {
      ...this.outcome(),
      status: code === 'TIMEOUT' ? 'timeout' : 'interrupted',
      interrupted_by: reason,
      error_code: code,
    })
  }
  private follow(path: Position[], retried = false) {
    this.moving = { path, end: path.at(-1)!, until: this.world.state.tick + path.length * 7 + 20, retried }
  }
  tick(): PlanReceipt | undefined {
    if (this.terminal) return this.terminal
    if (this.world.state.tick < this.ready) return
    const step = this.plan.steps[this.results.length]
    this.attempted = true
    const seq = this.world.state.eventSeq
    try {
      const data = this.advance(step)
      if (!data) return
      const event = this.world.log.entries.at(-1)
      this.push({
        ...data,
        ...(event && event.seq > seq && event.actor === this.id ? { event_seq: event.seq } : {}),
        status: 'success',
        executed: true,
        retryable: false,
      })
    } catch (e) {
      const known = e instanceof ActionError
      const error_code = known ? e.code : 'ACTION_FAILED'
      const error = e instanceof Error ? e.message : '操作失败'
      const effected = this.world.state.eventSeq > seq
      const move = step.tool === 'world_move_to'
      this.push({
        status: 'failed',
        error,
        error_code,
        executed: effected ? 'unknown' : move && !!this.moving,
        ...(move ? { arrived: false } : {}),
        retryable: !effected && known && e.retryable,
        ...(known && e.cooldownLeft !== undefined ? { cooldown_left: e.cooldownLeft } : {}),
      })
      return this.interrupt(error, error_code)
    }
    this.ready = this.world.state.tick + 12
    if (this.results.length === this.plan.steps.length)
      return (this.terminal = { ...this.outcome(), status: 'completed' })
  }
  private advance(step: Step) {
    const { world, id } = this,
      a = world.actor(id)
    if (this.moving) {
      const { path, end, until, retried } = this.moving
      if (world.motion.of(a).path !== path || world.state.tick > until)
        throw new ActionError('PATH_INTERRUPTED', '路径中断或遇阻', true)
      if (path.length) return
      if (!end || a.mapId !== end.mapId || Math.hypot(a.x - end.x, a.y - end.y) > 0.01)
        throw new ActionError('NOT_ARRIVED', '未到达目的地', true)
      if (step.tool === 'world_move_to') {
        const target = world.state.actors.find((b) => b.id === step.args.target_entity_id)
        if (target && !world.nearby(a).some((t) => t.id === target.id))
          throw new ActionError('TARGET_NOT_VISIBLE', '目标已离开')
        return { arrived: true }
      }
      // One correction for a moving resident. perform() rechecks interaction,
      // current occupancy and stock, even after a correction.
      if (step.tool === 'world_interact' && !retried) {
        const correction = approachInteraction(world, id, step.args)
        if (correction) return this.follow(correction, true)
      }
    } else if (step.tool === 'world_interact') {
      const path = approachInteraction(world, id, step.args)
      if (path) return this.follow(path)
    } else if (step.tool === 'world_move_to') {
      perform(world, id, step)
      return this.follow(world.motion.of(a).path)
    }
    return perform(world, id, step) ?? {}
  }
}
