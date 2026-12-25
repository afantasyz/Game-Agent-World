import { randomUUID } from 'node:crypto'
import type { Approval, Decision } from '../shared/agents'
type Owner = Pick<Approval, 'turnId' | 'characterId' | 'characterName' | 'adapter'>
type Pending = { view: Approval; finish: (decision: Decision) => void; signal: AbortSignal }
export type Approve = (title: string, detail: unknown) => Promise<boolean>
function safeDetail(value: unknown) {
  return (
    JSON.stringify(
      value,
      (key, v) => {
        if (/token|secret|password|api[_-]?key|authorization|cookie|headers|^env$/i.test(key))
          return '【隐藏】'
        if (typeof v !== 'string') return v
        return v
          .replace(/(?:Bearer\s+|Basic\s+|sk-)[\w.+/=-]+/gi, '【隐藏】')
          .replace(
            /((?:[a-z_-]*token|secret|password|api[_-]?key|authorization|cookie)["']?\s*(?:[:=]\s*|\s+))(?:"[^"]*"|'[^']*'|[^,\s]+)/gi,
            '$1【隐藏】',
          )
          .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1【隐藏】@')
          .replace(/\b[a-f0-9]{64}\b/gi, '【隐藏】')
      },
      2,
    ) ?? ''
  )
}
export class ApprovalCenter {
  private pending = new Map<string, Pending>()
  list() {
    return [...this.pending.values()].map((p) => p.view)
  }
  request(owner: Owner, signal: AbortSignal, title: string, info: unknown): Promise<boolean> {
    const detail = safeDetail(info)
    if (signal.aborted || !detail || detail === '{}' || detail.length > 8000 || this.pending.size >= 32)
      return Promise.resolve(false)
    const approvalId = randomUUID()
    return new Promise((resolve) => {
      const cancel = () => finish('deny')
      const finish = (decision: Decision) => {
        if (!this.pending.delete(approvalId)) return
        signal.removeEventListener('abort', cancel)
        resolve(!signal.aborted && decision === 'allow')
      }
      this.pending.set(approvalId, {
        view: { ...owner, approvalId, title, detail, createdAt: Date.now() },
        signal,
        finish,
      })
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  decide(approvalId: string, decision: Decision, current: (id: string) => string | undefined) {
    const pending = this.pending.get(approvalId)
    if (!pending) throw Error('审批已过期')
    if (pending.signal.aborted || current(pending.view.characterId) !== pending.view.turnId) {
      pending.finish('deny')
      throw Error('该回合已结束')
    }
    pending.finish(decision)
  }
}
