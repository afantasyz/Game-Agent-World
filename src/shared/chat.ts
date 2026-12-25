import type { Channel, Position } from './model'
import { isInstance } from './constants'

export type ChatScope = Channel | 'auto'
export type Audience = { resolved_scope: Channel; recipients: string[] }
type Speaker = Position & { id: string }

// The UI previews the same calculation that the simulation reruns on send.
// Never use a renderer-provided list as the authority for an automatic message.
export function resolveAudience(
  sender: Speaker,
  actors: readonly Speaker[],
  scope: ChatScope,
  targets?: readonly string[],
  spectator: (id: string) => boolean = () => false,
): Audience {
  if (scope === 'private') {
    if (!targets?.length || targets.includes(sender.id)) throw Error('请勾选私聊伙伴')
    return { resolved_scope: 'private', recipients: [...new Set(targets)] }
  }
  if (targets) throw Error('请先选择私聊频道')
  const peers = actors.filter((b) => b.id !== sender.id)
  if (scope === 'broadcast') {
    if (isInstance(sender.mapId)) throw Error('副本内请使用场内消息')
    return { resolved_scope: scope, recipients: peers.filter((b) => !isInstance(b.mapId)).map((b) => b.id) }
  }
  const room = peers.filter((b) => b.mapId === sender.mapId)
  if (scope === 'auto') {
    const near = room
      .filter((b) => !spectator(b.id))
      .map((b) => ({ id: b.id, d: Math.hypot(b.x - sender.x, b.y - sender.y) }))
      .filter((b) => b.d <= 4.5)
      .sort((l, r) => l.d - r.d || l.id.localeCompare(r.id))
    if (near.length)
      return {
        resolved_scope: 'private',
        recipients: near[0].d <= 1.5 ? [near[0].id] : near.map((b) => b.id),
      }
  }
  return { resolved_scope: 'area', recipients: room.map((b) => b.id) }
}

export function audienceKey(room: string, { resolved_scope, recipients }: Audience) {
  return JSON.stringify([room, resolved_scope, [...recipients].sort()])
}
