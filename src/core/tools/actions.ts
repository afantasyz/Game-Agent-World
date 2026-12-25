import { isDirectContact } from '../../shared/model'
import { ActionError } from '../actionError'
import { ARENA, GAME_CONSOLE, inGameHint } from '../../shared/defense'
import { GOMOKU, GOMOKU_BOARD } from '../../shared/gomoku'
import type { WorldCore } from '../world'
import { closest } from '../world/path'
import { pose } from './area'
import type { Step, ToolArgs } from './schema'

// Objects have stable public IDs. A moving resident is only a valid target
// while visible in the caller's room, even when their ID is known.
export function approachInteraction(
  world: WorldCore,
  id: string,
  { target_entity_id: target, action }: ToolArgs<'world_interact'>,
) {
  const a = world.actor(id)
  if (a.mapId === GOMOKU) {
    if (target !== GOMOKU_BOARD || action !== 'minigame') throw Error(inGameHint)
    return
  }
  if (a.mapId === ARENA) {
    if (target !== GAME_CONSOLE || action !== 'minigame') throw Error(inGameHint)
    return
  }
  const near = world.nearby(a).find((t) => t.id === target)
  if (near && (action !== 'give_item' || near.actions.includes(action))) {
    if (!near.actions.includes(action)) throw new ActionError('ACTION_UNAVAILABLE', '目标当前不支持此互动')
    return
  }
  const person = world.state.actors.find((b) => b.id === target && b !== a && b.mapId === a.mapId)
  if (person) {
    if (!isDirectContact(action)) throw new ActionError('ACTION_UNAVAILABLE', '目标当前不支持此互动')
    world.motion.goto(a, person, person)
  } else {
    const mapId = Object.keys(world.rooms).find((k) => world.rooms[k].props.some((p) => p.id === target))
    if (!mapId) throw new ActionError('TARGET_NOT_VISIBLE', '目标不在视野内，请先观察')
    const prop = world.rooms[mapId].props.find((p) => p.id === target)!
    if (!prop.actions.includes(action)) throw new ActionError('ACTION_UNAVAILABLE', '该物品不支持此互动')
    world.motion.goto(a, { mapId, x: prop.x, y: prop.y }, prop)
  }
  return world.motion.of(a).path
}

// Synchronous action dispatch shared by live calls and the 20 Hz planner.
export function perform(world: WorldCore, id: string, step: Step) {
  const { rooms } = world
  const a = world.actor(id)
  if (a.mapId === GOMOKU && (step.tool === 'world_move_to' || step.tool === 'world_perform_action'))
    throw Error(inGameHint)
  switch (step.tool) {
    case 'world_move_to': {
      const { target_entity_id: target, map_id, x, y } = step.args
      if (target && [map_id, x, y].every((v) => v === undefined)) {
        if (a.mapId === ARENA) {
          return world.execute(id, { type: 'approach', target })
        }
        const zone = Object.keys(rooms).find((z) => rooms[z].props.some((p) => p.id === target))
        if (zone && zone !== a.mapId) {
          const p = rooms[zone].props.find((p) => p.id === target)!
          world.motion.goto(a, { ...closest(zone, p, [], rooms), mapId: zone })
        } else {
          if (!zone && !world.state.actors.some((b) => b !== a && b.id === target && b.mapId === a.mapId))
            throw new ActionError('TARGET_NOT_VISIBLE', '目标不在视野内，请先观察或指定房间坐标')
          world.execute(id, { type: 'approach', target })
        }
      } else if (!target && map_id && x !== undefined && y !== undefined)
        return world.execute(id, { type: 'goto', mapId: map_id, x, y })
      else throw Error('请指定实体或完整坐标，二选一')
      return
    }
    case 'world_perform_action': {
      const { action, direction } = step.args
      if (a.mapId === ARENA) world.defense!.checkMove(a)
      if (action === 'jump') world.execute(id, { type: 'jump' })
      else {
        if (!direction) throw Error('转向需要 direction')
        a.facing = direction
      }
      return pose(a)
    }
    case 'world_interact': {
      const { target_entity_id: target, action, text, item_id, count } = step.args
      if (!world.nearby(a).some((t) => t.id === target))
        throw new ActionError('OUT_OF_RANGE', '目标已离开互动范围，请重新观察', true)
      return world.interact(a, { type: 'interact', action, target, text, item_id, count })
    }
    case 'world_send_message': {
      const { scope = 'auto', target_id, target_ids, content } = step.args
      return world.speak(id, scope, content, target_ids ?? (target_id ? [target_id] : undefined))
    }
  }
}
