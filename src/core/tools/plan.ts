import type { Save } from '../../storage'
import type { Cursor } from '../../storage/memory'
import { wakeReason, type Delivery } from '../mailbox'
import { interrupts, PlanRunner, type PlanReceipt } from '../planner'
import type { Plan } from './schema'

// One pending tool, tied to a turn AbortSignal. Neither timeout nor dispatch
// can advance actions; only tick() can. Disposal must settle synchronously
// because the database may be closed as soon as the caller returns.
export class PlanCall {
  private readonly runner: PlanRunner
  private readonly deadline: number
  private readonly timer: ReturnType<typeof setTimeout>
  private settled = false
  private resolve!: (value: PlanReceipt) => void
  private reject!: (e: unknown) => void
  readonly result = new Promise<PlanReceipt>((resolve, reject) => {
    this.resolve = resolve
    this.reject = reject
  })

  constructor(
    plan: Plan,
    private save: Save,
    private id: string,
    private sessionId: string,
    private cursor: Cursor,
    private signal: AbortSignal,
    ms: number,
    private progress: (progress?: string) => void,
  ) {
    this.runner = new PlanRunner(plan, save.world, id)
    this.deadline = Date.now() + ms
    this.timer = setTimeout(this.timeout, ms)
    this.signal.addEventListener('abort', this.cancel, { once: true })
    this.progress(this.runner.progress)
  }
  private timeout = () => this.finish(this.runner.interrupt('计划等待超时', 'TIMEOUT'))
  private cancel = () => this.finish(this.runner.interrupt('本轮已停止或连接已断开', 'CANCELLED'))
  tick() {
    if (this.settled) return
    if (Date.now() >= this.deadline) return this.timeout()
    const previous = this.runner.results.length
    const receipt = this.runner.tick()
    if (receipt) return this.finish(receipt)
    if (this.runner.results.length !== previous) {
      try {
        this.save.memory.recordPlan(this.id, this.sessionId, this.runner)
        this.progress(this.runner.progress)
      } catch {
        this.finish(this.runner.interrupt('计划记录失败，已停止余步', 'SAVE_FAILED'))
      }
    }
  }
  interrupt(item?: Delivery) {
    if (this.settled || (item && !interrupts(this.runner.plan, item))) return false
    const receipt = this.runner.interrupt(item ? wakeReason(item) : '用户手动唤醒')
    this.finish(receipt, item)
    return true
  }
  private finish(receipt: PlanReceipt, item?: Delivery) {
    if (this.settled) return
    this.settled = true
    clearTimeout(this.timer)
    this.signal.removeEventListener('abort', this.cancel)
    this.progress()
    try {
      const event = item?.event
      if (event) receipt.interrupt_event = { seq: event.seq, type: event.type, actor: event.actor }
      // Keep only the message reference in the durable receipt. Its text is
      // visible in this call or via a fresh visibility check on msg:<seq>.
      const seq = event?.type === 'message' ? Number(event.payload.msgSeq) : undefined
      if (seq !== undefined) receipt.interrupt_messages = [{ msg_seq: seq, record_id: 'msg:' + seq }]
      this.save.memory.recordPlan(this.id, this.sessionId, this.runner, receipt)
      if (seq !== undefined) {
        // Only commit a contiguous prefix of actually delivered bodies. A
        // reference beyond a gap never acknowledges the gap or the message.
        const next = { ...this.cursor }
        const [row] = this.save.memory.messages(this.id, next, { limit: 1 })
        if (row?.msg_seq === seq) {
          this.cursor.messages = next.messages
          return this.resolve({ ...receipt, interrupt_messages: [row] })
        }
      }
      this.resolve(receipt)
    } catch {
      this.reject(Error('计划回执保存失败，请先核对已发生的行动，勿重放'))
    }
  }
}
