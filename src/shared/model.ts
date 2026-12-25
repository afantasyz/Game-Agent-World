import type { ItemSlot, ItemSource, SurfaceSlot, Availability } from './items'
import type { DefenseResult, DefenseView, RoleChoice } from './defense'
import type { GomokuChoice, GomokuView, GomokuStatus, GomokuRole, GomokuPhase } from './gomoku'
import type { Artwork, FileInfo, Painting, SharedText, StudioReply } from './furniture'
import type { z } from 'zod'
import type {
  Template,
  Skill,
  Settings,
  Command,
  change,
  openSave,
  logQuery,
  studioRequest,
} from './commands'
import type { Catalog, Mode, ModInfo, ModAction } from './mods'
import type { InteractionRole, skies, channels, actions, eventNames } from './constants'
export * from './constants'
export type { Template, Skill, Settings, Command } from './commands'

export type Zone = string
export type Weather = (typeof skies)[number]
export type Channel = (typeof channels)[number]
export type Action = (typeof actions)[number]
export type Direction = 'up' | 'down' | 'left' | 'right'
export type Point = { x: number; y: number }
export type Position = Point & { mapId: Zone }
export type Prop = Point & {
  id: string
  name: string
  kind: string
  w: number
  h: number
  actions: Action[]
  itemSource?: ItemSource[]
  surfaceCapacity?: number
  storageCapacity?: number
  seats?: (Point & { facing?: Direction })[]
  texture?: string
  offTexture?: string
  renderMode?: Mode
  lightRadius?: number
  lightColor?: string
  title?: string
  maxNotes?: number
  placeholder?: string
  bubbles?: string[]
  recordEvent?: boolean
  portal?: Position & { facing: Direction }
  labels?: Partial<Record<Action, string>>
  gameId?: string
  text?: string[]
}
export type Room = {
  indoor?: boolean
  summary?: string
  renderMode?: Mode
  groundTexture?: string
  backdropTexture?: string
  name: string
  width: number
  height: number
  entry: Point
  props: Prop[]
  exits: (Point & { to: Position; face: Direction; label?: string })[]
  rug?: number[]
  path?: number[]
}
export type SaveInfo = {
  id: string
  name: string
  updated: number
  members: Appearance[]
  mapId: Zone
  weather: Weather
}
export type Library = {
  catalog: Catalog
  mods: ModInfo[]
  saves: SaveInfo[]
  templates: (Template & { hasKey: boolean; hasPortrait?: boolean })[]
  mcpServers: import('./mcp').McpListing[]
  speech: import('./speech').SpeechView
  skills: Skill[]
  settings: Settings
}
export type Appearance = Pick<Template, 'id' | 'name' | 'hair' | 'clothes' | 'accent' | 'skinId'>
export type Actor = Position & { agentAlias?: string } & Appearance & {
    facing: Direction
    seat?: string
    following?: string
    partner?: string
    partners?: string[]
  }
export type ObjectState = {
  on?: boolean
  notes?: string[]
  seats?: Record<string, string>
  stock?: Record<string, number>
  lastRestockTick?: number
  surface?: SurfaceSlot[]
  storage?: ItemSlot[]
  artwork?: Artwork
}
export type State = {
  actors: Actor[]
  objects: Record<string, ObjectState>
  weather: Weather
  tick: number
  eventSeq: number
  msgSeq: number
}
export type Entry = {
  seq: number
  type: keyof typeof eventNames
  actor: string
  mapId: Zone
  target?: string
  summary: string
  payload: Point & Record<string, unknown>
  at: number
}
export type Message = {
  seq: number
  conversationId: string
  scope: Channel
  visibleTo: string[]
  sender: string
  content: string
  mapId: Zone
  at: number
}
export type Target = Availability & {
  roles?: RoleChoice[] | GomokuChoice[]
  id: string
  name: string
  actions: Action[]
  labels?: Prop['labels']
  placeholder?: string
}
export type SpriteState = Actor & {
  agent?: import('./agents').AgentView
  walking: boolean
  jump: number
  bubble?: string
  reaction?: 'happy' | 'surprised' | 'reading'
}
export type Collectible = { id: string; name: string; rarity: string; hint: string; description: string }
export type Score = { attempts: number; caught: number; rare: number; lastAttempt: number }
export type GameRecord = {
  scores: Record<string, Score>
  collection: Record<string, { first: string; count: number }>
}
export type FishResult = {
  caught: boolean
  stored?: boolean
  item: Collectible | null
  first_discovery: boolean
  total_caught_by_actor: number
  pond_collection_progress: { unlocked: number; total: number }
}
export type Snapshot = {
  defense?: DefenseView
  gomoku?: GomokuView
  catalog?: Catalog
  artworkVersion?: number
  folderVersion?: number
  climate: Pick<Settings, 'weatherMode' | 'weatherMinutes'> & { secondsLeft: number }
  pond: GameRecord
  biteTicks?: number

  inventory: ItemSlot[]
  surfaces: Record<string, ItemSlot[]>
  hostSpeed: number
  controls?: import('./agents').Controls
  mapId: Zone
  weather: Weather
  actors: SpriteState[]
  roster: (Appearance & { mapId: Zone })[]
  lights: Record<string, boolean>
  near: Target[]
  goal?: Point
  eventSeq: number
  msgSeq: number
  banner?: string
  taskRevision?: number
  chatBanner?: boolean
}
export type Result = Partial<FishResult & Painting> &
  Omit<DefenseResult, 'role' | 'phase'> & {
    role?: DefenseResult['role'] | GomokuRole
    phase?: DefenseResult['phase'] | GomokuPhase
    turnRevision?: number
    gomoku?: GomokuStatus
    msg_seq?: number
    resolved_scope?: Channel
    recipients?: string[]
    item_id?: string
    count?: number
    remaining?: number
    interaction_role?: InteractionRole
    target?: string
    gameId?: string
    files?: FileInfo[]
    file?: SharedText
    saved?: FileInfo
    text?: string
    notice?: string
  }
import type { AgentBridge } from './agents'
export interface Bridge extends AgentBridge {
  probeSpeech(id: string, data: import('./speech').SpeechDraft): Promise<void>
  transcribe(id: string, wav: Uint8Array): Promise<string>
  cancelSpeech(id: string): Promise<void>
  probeMcp(data: import('./mcp').McpDraft): Promise<string[]>
  portrait(data: {
    op: 'pick' | 'preview'
    id: string
  }): Promise<{ ticket?: string; picture: import('./furniture').Picture } | undefined>
  toggleFullscreen(): Promise<void>
  mods(data: ModAction): Promise<Library>
  document(id: 'protocol' | 'dsh' | 'manual'): Promise<void>
  library(): Promise<Library>
  change(data: z.infer<typeof change>): Promise<Library>
  open(data: z.infer<typeof openSave>): Promise<Snapshot>
  leave(): Promise<Library>
  command(data: Command): Promise<Result>
  studio(data: z.infer<typeof studioRequest>): Promise<StudioReply>
  logs(query: z.infer<typeof logQuery>): Promise<(Entry | Message)[]>
  tasks(): Promise<import('./tasks').TaskList>
  subscribe(fn: (s: Snapshot) => void): () => void
  onMessages(fn: (msgs: Message[]) => void): () => void
  onError(fn: (msg: string) => void): () => void
}
declare global {
  interface Window {
    agentWorld: Bridge
  }
}
