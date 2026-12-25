import type { Zone } from './model'
import type { WakeCondition } from '../core/tools/schema'
export type WatchView = {
  wake_when: WakeCondition[]
  deadline: number
  restrictions: ('paused' | 'player_only' | 'fused' | 'cooldown')[]
  cooldown_until?: number
}
export type IdleReport = {
  activity: 'stand' | 'sleep' | 'sit_rest' | 'read_book'
  summary: string
  encyclopedia_updated?: boolean
  diary_updated?: boolean
  wake_after_seconds?: number
  wake_when?: WakeCondition[]
  watch_policy?: 'replace' | 'keep' | 'clear'
  next_intent?: string
  fallback?: boolean
}
export type FocusView = {
  active: true
  reason: string
  frame: number
  interval_seconds: number
  turn_driven?: true
  elapsed_seconds: number
  max_minutes: number
  heartbeat_seconds: number
  waiting: boolean
}
export type AgentView = {
  autoWait?: { source: string; remaining_seconds: number; count: number; battle: boolean }
  subscription?: WatchView
  focus?: FocusView
  id: string
  templateId: string
  missing: boolean
  available: boolean
  online: boolean
  fused: boolean
  fusedUntil?: number
  adapter?: import('./model').Template['adapter']
  api?: boolean
  fullAccess?: boolean
  dueAt?: number
  timerKind?: '闹钟' | '巡检'
  usage?: Record<string, number>
  state:
    | 'focus'
    | 'approval'
    | 'listening'
    | 'executing_plan'
    | 'offline'
    | 'waking'
    | 'thinking'
    | 'tool'
    | 'idle'
    | 'error'
    | 'paused'
  activity: string
  idle: IdleReport['activity']
  warning?: string
  pending?: number
}
export type Approval = {
  approvalId: string
  turnId: string
  characterId: string
  characterName: string
  adapter: 'codex' | 'antigravity_acp'
  title: string
  detail: string
  createdAt: number
}
export type Decision = 'allow' | 'deny'
export type Controls = { approvals: Approval[]; paused: boolean; playerOnly: boolean; agents: AgentView[] }
export type Control =
  | { op: 'pause' | 'playerOnly'; value: boolean }
  | { op: 'enterFocus'; id: string; reason?: string }
  | { op: 'exitFocus' | 'online' | 'offline' | 'wake' | 'stop' | 'reset' | 'rebuild'; id: string }
  | { op: 'skin'; id: string; skinId: string }
  | { op: 'syncAppearance'; id: string }
  | { op: 'rebind'; id: string; templateId: string; syncAppearance?: boolean }
export type Diary = { entry_id: string; title: string; content: string; tags: string[]; game_time: number }
export type EncyclopediaMeta = {
  entry_id: string
  title: string
  tags: string[]
  created_at: number
  updated_at: number
}
export type EncyclopediaQuery = { cursor: number; entry_id?: string }
export type Inspector = {
  encyclopedia?: {
    entries: EncyclopediaMeta[]
    next_cursor?: number
    selected?: EncyclopediaMeta & { content: string }
  }
  inventory?: import('./items').ItemSlot[]
  sessionId: string
  bootstrap: boolean
  notebook: string
  diary: Diary[]
  mailbox: {
    type: string
    category: import('./model').EventGroup
    seq: number
    priority: number
    summary: string
    interaction_role?: import('./model').InteractionRole
  }[]
  counts: { mailbox: number; messages: number }
  logs: {
    reason: string
    state: string
    started: number
    duration: number
    calls: number
    summary: string
    usage?: Record<string, number>
    report?: IdleReport
  }[]
}
export type Shot = { id: string; zone: Zone; scope: 'local' | 'full_room' }
export type ModelChoice = { provider: string; model: string; name: string }
export interface AgentBridge {
  approve: (input: { approvalId: string; decision: Decision }) => Promise<void>
  probeNative: (data: import('./model').Template, op: 'test' | 'models') => Promise<ModelChoice[]>
  probeApi: (data: import('./model').Template, key?: string, clear?: boolean) => Promise<void>
  dsh: (op: 'test' | 'models') => Promise<{ models: ModelChoice[]; warning?: string }>
  control: (action: Control) => Promise<Controls>
  inspect: (id: string, encyclopedia?: EncyclopediaQuery) => Promise<Inspector>
  onShot: (fn: (request: Shot) => Promise<Uint8Array | undefined>) => () => void
}
