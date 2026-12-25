import type { Template } from '../shared/model'
import type { Identity, Invoke } from './adapters/bridge'
export type Binding = { sessionId: string; title: string; cwd: string }
export type Turn = Identity & {
  binding: Binding
  rules: string
  prompt: string
  signal: AbortSignal
  autoWait?: boolean
  configureWait?: (timeoutMs: number) => { rules: string; prompt: string }
  disconnectPlan?: () => void
  fullAccess?: boolean
  phase?: () => import('../core/tools').TurnPhase
  selection?: { model: string; provider: string }
  native?: {
    template: Template
    threadId?: string
    bootstrap?: boolean
    saveThread: (id: string) => void
    approve: import('./approvals').Approve
  }
  api?: {
    template: Template
    history: string[]
    responseId?: string
    rebuild: () => string
    extras?: import('../shared/mcp').ExtraTool[]
    rejectVision?: (reason: string) => void
  }
  progress: (activity: string, usage?: Record<string, number>) => void
  invoke: Invoke
}
export interface AgentAdapter {
  readonly warning?: string
  readonly negotiatesWait?: boolean
  autoWaitMs?(t: Template, sessionId: string): number
  bind(binding: Binding, signal: AbortSignal, template?: Template): Promise<void>
  run(turn: Turn): Promise<{ text: string; responseId?: string; usage?: Record<string, number> }>
}
