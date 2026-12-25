import type { Actor, Template } from '../../shared/model'
import { GAME_CONSOLE } from '../../shared/defense'

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const identityFields = new Set([
  'id',
  'actor',
  'actor_id',
  'author',
  'target',
  'target_id',
  'target_entity_id',
  'sender',
  'sender_id',
  'recipients',
  'holding',
  'holding_ids',
  'occupants',
  'removed',
  'visibleTo',
  'target_ids',
])
const targets = new Set(['target_id', 'target_ids', 'target_entity_id', 'actor_id', 'sender_id'])

// Game protocol only. Storage, template bindings, secrets, access checks and
// the renderer always use original character IDs (including legacy UUIDs).
export class ActorIds {
  private aliases = new Map<string, string>()
  private originals = new Map<string, string>()
  constructor(actors: Actor[], templates: Template[], reserved: string[]) {
    const used = new Set([...actors.map((a) => a.id), ...reserved])
    for (const a of actors) {
      if (!uuid.test(a.id)) continue
      const t = templates.find((t) => t.id === a.id)
      const saved = a.agentAlias
      if (!saved && t?.adapter !== 'external_api') continue
      const base =
        t?.provider === 'qwen' || t?.provider === 'qwen_agent'
          ? 'ai_qwen'
          : t?.provider === 'deepseek'
            ? 'ai_deepseek'
            : /^gpt[-.]/i.test(t?.model ?? '')
              ? 'ai_gpt'
              : 'ai_openai'
      let alias = saved && /^ai_[a-z0-9_]{1,52}$/.test(saved) ? saved : base
      for (let n = 2; used.has(alias); n++) alias = base + '_' + n
      a.agentAlias = alias
      used.add(alias)
      this.aliases.set(a.id, alias)
      this.originals.set(alias, a.id)
    }
  }
  show = (id: string) => this.aliases.get(id) ?? id
  resolve = (id: string) => this.originals.get(id) ?? id

  // Do not replace text in notes, chat, image data, filenames or MCP responses.
  private convert(data: unknown, incoming: boolean, field = ''): unknown {
    if (typeof data === 'string') {
      if (incoming ? targets.has(field) : identityFields.has(field))
        return incoming ? this.resolve(data) : this.show(data)
      if ((field === 'conversation_id' || field === 'conversationId') && data.startsWith('inst_'))
        return data
          .split(':')
          .map(incoming ? this.resolve : this.show)
          .join(':')
      return data
    }
    if (Array.isArray(data)) return data.map((v) => this.convert(v, incoming, field))
    if (!data || typeof data !== 'object' || Object.getPrototypeOf(data) !== Object.prototype) return data
    const result: Record<string, unknown> = { ...data }
    for (const key of Object.keys(result)) result[key] = this.convert(result[key], incoming, key)
    if (
      incoming &&
      result.target_entity_id === GAME_CONSOLE &&
      result.action === 'minigame' &&
      typeof result.text === 'string'
    ) {
      result.text = result.text.replace(
        /^((?:charge|heal)\s+)(ai_\w+)$/i,
        (_, verb, target) => verb + this.resolve(target),
      )
    }
    return result
  }
  input(value: unknown) {
    return this.aliases.size ? this.convert(value, true) : value
  }
  output(value: unknown) {
    return this.aliases.size ? this.convert(value, false) : value
  }
}
