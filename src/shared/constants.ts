// Shared by the local RPC/MCP clients, pinned tool snapshots and DSH upgrade UI.
export const worldToolsVersion = '0.10.0'
// WorldRegistry reserves this prefix; instance maps never belong to the home graph.
export const isInstance = (mapId: string) => mapId.startsWith('inst_')
export const skies = ['sunny', 'cloudy', 'rainy', 'night_clear'] as const
export const channels = ['area', 'private', 'broadcast'] as const
export const adapters = ['dsh', 'antigravity_acp', 'codex', 'external_api'] as const
export const actions = [
  'sit',
  'stand_up',
  'read',
  'write_note',
  'toggle',
  'inspect_fx',
  'portal',
  'minigame',
  'observe_fish',
  'fish',
  'talk',
  'poke',
  'hold_hands',
  'release_hands',
  'take_item',
  'place_item',
  'give_item',
] as const
export const weatherNames = {
  sunny: '晴朗午后',
  cloudy: '柔和多云',
  rainy: '绵绵细雨',
  night_clear: '静谧晴夜',
}
export const actionNames = {
  sit: '坐下',
  stand_up: '起身',
  read: '阅读',
  write_note: '留言',
  toggle: '开关',
  inspect_fx: '观察',
  portal: '传送',
  minigame: '小游戏',
  observe_fish: '观鱼',
  fish: '钓鱼',
  talk: '对话',
  poke: '拍拍',
  hold_hands: '牵手',
  release_hands: '松手',
  take_item: '拿取',
  place_item: '摆放物品',
  give_item: '赠礼',
}
export const eventNames = {
  ...actionNames,
  move: '跨区',
  teleport: '传送',
  jump: '跳跃',
  weather: '天气',
  message: '发言',
  start: '入住',
  task_created: '接到主线',
  task_completed: '完成主线',
}
// Keep the concrete action in storage and the tool protocol. Group only for
// display, queries and opt-in focus interruption rules.
export const eventGroups = {
  person: '人物互动',
  object: '物品交互',
  travel: '区域变动',
  weather: '天气',
  message: '消息',
  start: '入住',
  task: '主线任务',
} as const
export type EventGroup = keyof typeof eventGroups
export const isTaskEvent = (type: string) => type === 'task_created' || type === 'task_completed'
export function eventGroup(type: string): EventGroup {
  if (isTaskEvent(type)) return 'task'
  if (isContact(type) || type === 'talk') return 'person'
  if (type === 'move' || type === 'teleport' || type === 'portal' || type === 'jump') return 'travel'
  if (type === 'weather' || type === 'message' || type === 'start') return type
  return 'object'
}
// Direction is always relative to the viewer, never an argument supplied by the model.
export type InteractionRole = 'active' | 'passive' | 'observer'
export function isContact(type: string) {
  return type === 'release_hands' || isDirectContact(type)
}
export function isDirectContact(type: string) {
  return type === 'hold_hands' || type === 'poke' || type === 'give_item'
}
export function interactionRole(
  type: string,
  actor: string,
  target: string | undefined,
  viewer: string,
): InteractionRole | undefined {
  if (!target || !isContact(type)) return
  return viewer === actor ? 'active' : viewer === target ? 'passive' : 'observer'
}
export const BITE_WINDOW = 36
export const HOST = 'player_host'
