import { z } from 'zod'
import { skies, actions, adapters, channels } from './constants'
import { filenameHint, filenamePattern, maxCharacters } from './furniture'

import { identifier as id } from './mods'
import { mcpDraft, serverId } from './mcp'
import { speechDraft } from './speech'
const name = z.string().trim().min(1).max(32)
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/)
const limit = z.int().min(1).max(100)
const cooldown = z.int().min(1).max(3600)
const patrol = z.union([z.literal(0), z.int().min(2).max(120)])
const note = z.string().trim().min(1).max(300)
const xy = { x: z.int().min(0).max(256), y: z.int().min(0).max(256) }
const template = z.object({
  id,
  name,
  description: z.string().max(120),
  skinId: id,
  hair: color,
  clothes: color,
  accent: color,
  spawn: id,
  persona: z.string().max(8000),
  skills: z.array(id).max(100),
  adapter: z.enum(adapters),
  endpoint: z.string().trim().max(512),
  sandbox: z.enum(['read-only', 'workspace-write', 'sandbox', 'ask', 'full']).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
  cwd: z.string().trim().max(1024).optional(),
  provider: z.string().max(128).optional(),
  agentId: z.string().trim().max(64).optional(),
  patrolMinutes: patrol.optional(), // legacy overrides until the owner selects a global policy
  mcpServers: z.array(serverId).max(16).optional(),
  vision: z.union([z.literal('native'), z.string().regex(/^mcp:[A-Za-z0-9-]{1,24}$/)]).optional(),
  sensitive: z.boolean().optional(),
  model: z.string().max(128),
  budget: limit,
  cooldown,
  guard: z.boolean(),
  limit,
})
const skill = z.object({
  id,
  name,
  description: z.string().max(120),
  body: z.string().trim().min(1).max(16000),
  enabled: z.boolean(),
})
const climate = { weatherMode: z.enum(['manual', 'auto']), weatherMinutes: z.int().min(1).max(60) }
const settings = z
  .object({
    zoom: z.int().min(1).max(3),
    interval: z.int().min(2).max(300),
    limit,
    cooldown,
    patrolMinutes: patrol.optional(),
    fuseMinutes: z.int().min(1).max(120).default(5),
    idleChoreography: z.boolean().default(true),
    guard: z.boolean(),
    mailboxCapacity: limit,
    messageCapacity: limit,
    focusContacts: z.boolean(),
    focusInterval: z.int().min(2).max(30),
    focusMinutes: z.int().min(1).max(120),
    focusHeartbeat: z.int().min(15).max(120),
    weather: z.enum(skies),
    ...climate,
    autoWait: z.boolean().default(true),
    listenDefault: z.int().min(1).max(300),
    listenMax: z.int().min(1).max(300),
    listenLimit: limit,
    prompt: z.string().trim().min(1).max(16000),
  })
  .refine((s) => s.listenDefault <= s.listenMax, '监听默认时长不能超过单次上限')
export type Template = z.infer<typeof template>
export type Skill = z.infer<typeof skill>
export type Settings = z.infer<typeof settings>
const axis = z.int().min(-1).max(1)
const quantity = z.int().min(1).max(9).optional()
export const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('climate'), ...climate }),
  z.object({ type: z.enum(['pond', 'reel', 'cancelFishing', 'release_all']) }),
  z.object({ type: z.literal('speed'), multiplier: z.int().min(1).max(3) }),
  z.object({ type: z.literal('walk'), x: axis, y: axis }),
  z.object({ type: z.literal('goto'), ...xy, mapId: id }),
  z.object({ type: z.literal('approach'), target: id }),
  z.object({ type: z.literal('jump') }),
  z.object({
    type: z.literal('interact'),
    action: z.enum(actions),
    target: id,
    turnRevision: z.int().min(0).optional(),
    text: note.optional(),
    item_id: id.optional(),
    count: quantity,
    // Player-only selection in the two-pane storage UI. Agent actions remain item-based.
    slot: z.int().min(0).max(15).optional(),
  }),
  z.strictObject({ type: z.literal('inventory'), op: z.enum(['use', 'drop']), item_id: id, count: quantity }),
  z
    .strictObject({
      type: z.literal('say'),
      scope: z.enum(['auto', ...channels]).optional(),
      target: id.optional(),
      target_ids: z.array(id).min(1).max(32).optional(),
      expected: z.string().max(4096).optional(),
      text: note,
      wake: z.boolean().optional(),
    })
    .refine(
      (c) =>
        (c.scope === 'private' ? !!c.target !== !!c.target_ids : !c.target && !c.target_ids) &&
        (!c.wake || c.scope === 'broadcast'),
    ),
  z.object({ type: z.literal('weather'), weather: z.enum(skies) }),
  z.object({ type: z.literal('travel'), mapId: id }),
  z.object({ type: z.enum(['visit', 'summon']), target: id }),
])
export type Command = z.infer<typeof command>

// Player-only IPC. No save ID, actor identity, filesystem path or image bytes
// are ever accepted from the renderer.
const filename = z.string().regex(filenamePattern, filenameHint)
const revision = z.int().nonnegative()
export const studioRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('image'), revision }),
  z.strictObject({ op: z.enum(['pick', 'import', 'list', 'open_inbox']) }),
  z.strictObject({ op: z.literal('reset'), expected: revision.nullable().optional() }),
  z.strictObject({ op: z.literal('cancel'), ticket: z.uuid() }),
  z.strictObject({
    op: z.literal('hang'),
    expected: revision.nullable().optional(),
    ticket: z.uuid().optional(),
    title: z.string().trim().min(1).max(80),
    caption: z.string().trim().max(500),
  }),
  z.strictObject({
    op: z.literal('save'),
    filename,
    content: z.string().max(maxCharacters * 2, '正文最多 8,000 字'),
    expected: revision.nullable(),
  }),
  z.strictObject({ op: z.enum(['delete', 'export']), filename, expected: revision }),
])

export const change = z.discriminatedUnion('type', [
  z.object({ type: z.literal('settings'), data: settings }),
  z.object({
    type: z.literal('template'),
    data: template,
    key: z.string().max(4096).optional(),
    clear: z.boolean().optional(),
    portraitTicket: z.uuid().nullable().optional(),
  }),
  z.strictObject({ type: z.literal('mcp'), data: mcpDraft }),
  z.strictObject({ type: z.literal('speech'), data: speechDraft }),
  z.strictObject({ type: z.literal('enableMcp'), id: serverId, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('deleteMcp'), id: serverId }),
  z.object({ type: z.literal('skill'), data: skill }),
  z.object({ type: z.enum(['deleteTemplate', 'deleteSkill', 'deleteSave']), id }),
])
export const openSave = z.union([
  z.object({ id: z.uuid() }),
  z.object({ name, members: z.array(id).max(32) }),
])
export const logQuery = z.object({
  kind: z.enum(['book', 'messages']),
  viewer: id.optional(),
  before: z.int().positive().optional(),
  mapId: id.optional(),
  filter: z.string().max(32).optional(),
})
