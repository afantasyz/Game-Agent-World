import { HOST, actionNames, type Actor, type Target } from '../../shared/model'
import { GOMOKU_BOARD } from '../../shared/gomoku'
import type { WorldCore } from '../world'
import { grid } from '../world/path'
import type { ToolArgs } from './schema'

export function pose(a: Actor) {
  return {
    id: a.id,
    name: a.name,
    ...grid(a),
    facing: a.facing,
    pose: a.seat ? 'sitting' : a.partner || a.following ? 'holding_hand' : 'stand',
    seat: a.seat,
    holding_ids: a.partners ?? (a.following ? [a.following] : []),
    holding: a.partner ?? a.following,
    holding_role: a.partner ? 'leader' : a.following ? 'follower' : undefined,
  }
}
export function describeTarget({ actions, labels, ...info }: Target) {
  return {
    ...info,
    actions: actions
      .filter((k) => k !== 'talk')
      .map((action) => ({
        action,
        label: labels?.[action] ?? actionNames[action],
      })),
  }
}

// A single target has the same action shape before and after walking over.
export function targetStatus(world: WorldCore, a: Actor, id: string, person?: Actor) {
  const near = world.nearby(a).find((t) => t.id === id)
  const approach = near ? {} : { condition: 'world_interact 将自动走近后互动' }
  if (person)
    return {
      ...describeTarget(near ?? { id, name: person.name, actions: ['poke', 'hold_hands', 'give_item'] }),
      ...approach,
    }
  const p = world.room(a.mapId).props.find((p) => p.id === id)
  if (!p) throw Error('当前区域看不到目标')
  const { on, seats, notes } = world.state.objects[id] ?? {}
  return {
    ...describeTarget(
      near ?? {
        id,
        name: p.name,
        actions: p.actions,
        labels: p.labels,
        placeholder: p.placeholder,
        ...world.entrance(id),
        ...world.supplies.offer(p),
      },
    ),
    ...(id === GOMOKU_BOARD ? { gomoku: world.gomoku?.status(a.id) } : {}),
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
    on,
    seats,
    capacity: p.seats?.length,
    notes: notes?.length,
    ...(p.actions.length ? approach : {}),
  }
}
export function observe(
  world: WorldCore,
  a: Actor,
  { format = 'structured', include_objects = true }: ToolArgs<'world_observe_area'>,
  includePresence = true,
) {
  const room = world.room(a.mapId)
  const instance = world.instance(a.id)
  const actors = world.state.actors
    .filter((o) => o.mapId === a.mapId && instance?.role(o.id) !== 'spectator')
    .map((o) => ({
      ...pose(o),
      ...(includePresence ? { online: o.id === HOST || world.online.has(o.id) } : {}),
      ...(instance ? { role: instance.role(o.id) } : {}),
    }))
  const base = {
    map_id: a.mapId,
    name: room.name,
    width: room.width,
    height: room.height,
    weather: instance ? 'night_clear' : world.state.weather,
    climate: instance ? undefined : world.climate.view(),
    self: pose(a),
    exits: room.exits,
  }
  const objects = room.props.map((prop) => {
    const { name, id, x, y, w, h, actions, labels, seats: places } = prop
    const { on, seats, notes } = world.state.objects[id] ?? {}
    return {
      name,
      id,
      x,
      y,
      w,
      h,
      actions,
      labels,
      capacity: places?.length,
      on,
      seats,
      notes: notes?.length,
      ...world.supplies.offer(prop),
    }
  })
  const structured = {
    ...base,
    actors,
    objects: include_objects ? objects : undefined,
    ...(instance && includePresence
      ? 'battle' in instance
        ? { battle: instance.battle.status() }
        : { gomoku: instance.status(a.id) }
      : {}),
  }
  if (format === 'structured') return structured
  const tiles: string[][] = Array.from({ length: room.height }, (_, y) =>
    Array.from({ length: room.width }, (_, x) =>
      !x || !y || x === room.width - 1 || y === room.height - 1 ? '#' : '.',
    ),
  )
  for (const p of objects)
    for (let i = p.y; i < p.y + p.h; i++)
      for (let j = p.x; j < p.x + p.w; j++) tiles[i][j] = p.actions.length ? '*' : 'X'
  for (const p of room.exits) tiles[p.y][p.x] = '>'
  if (instance && 'battle' in instance)
    for (const e of instance.battle.enemies) tiles[Math.round(e.y)][Math.round(e.x)] = 'E'
  for (const p of actors) tiles[p.y][p.x] = 'A'
  const { x, y } = grid(a)
  tiles[y][x] = '@'
  const axis = (fn: (n: number) => number) => '   ' + tiles[0].map((_, i) => fn(i)).join('')
  const ascii = [
    axis((i) => Math.floor(i / 10)),
    axis((i) => i % 10),
    ...tiles.map((line, i) => String(i).padStart(2, '0') + ' ' + line.join('')),
  ].join('\n')
  return {
    ...(format === 'ascii' ? base : structured),
    ascii,
    legend:
      '@ 自己 A 其他角色 . 可走 # 边界 X 障碍 * 交互物 > 门；横 x 纵 y，角色覆盖地物' +
      (instance && 'battle' in instance ? ' E 敌人' : ''),
  }
}
