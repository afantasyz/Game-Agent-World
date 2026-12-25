import { z } from 'zod'
import { COMPUTER } from '../../shared/furniture'
import { skies } from '../../shared/constants'
const id = z.string().min(1).max(64)
const limit = z.int().min(1).max(30).optional()
const after_seq = z.int().min(0).optional()
const text = z.string().trim().min(1).max(300)
const target_entity_id = id.optional()
const item_id = id.optional()
const count = z.int().min(1).max(9).optional()
const opt = z.boolean().optional()
const participant = z.string().trim().min(1).max(64)
const wakeCondition = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('weather_changed'), target_weather: z.enum(skies) }),
  z.strictObject({ type: z.literal('actor_enter_area'), actor_id: participant }),
  z.strictObject({ type: z.literal('actor_leave_area'), actor_id: participant }),
  z
    .strictObject({
      type: z.literal('message_match'),
      sender_id: participant.optional(),
      keywords: z.array(z.string().trim().min(1).max(40)).min(1).max(8).optional(),
    })
    .refine((c) => !!(c.sender_id || c.keywords)),
  z.strictObject({
    type: z.literal('item_restocked'),
    prop_id: participant.optional(),
    item_id: participant.optional(),
  }),
])
export type WakeCondition = z.infer<typeof wakeCondition>
const after = z
  .enum(['auto', 'continue', 'wait'])
  .optional()
  .describe('动作后：auto 自动判断；continue 立刻继续；wait 请求同轮等事件。受阶段、能力和预算限制。')
const base = {
  world_observe_area: z
    .strictObject({ format: z.enum(['structured', 'ascii', 'both']).optional(), include_objects: opt })
    .describe('观察所在房间、角色、出口与物品，可附带 ASCII 地图。'),
  world_observe_image: z
    .strictObject({
      source: z.enum(['screenshot', 'portrait', 'easel']),
      scope: z.enum(['local', 'full_room']).optional(),
      target_id: participant.optional(),
    })
    .refine(
      (a) =>
        (a.scope === undefined || a.source === 'screenshot') &&
        (a.target_id === undefined || a.source === 'portrait'),
    )
    .describe(
      '查看图片：screenshot 同房截图（scope 默认 local），portrait 本人或同房可见角色立绘（target_id 默认 self），easel 书房当前画作。available:false 时按原因改用文字观察。',
    ),
  world_get_status: z
    .strictObject({ target_id: id.optional() })
    .describe(
      'target_id 省略或 self：自身状态、未读数与等待条件 subscription；成员 ID：在线状态，同房可看姿态与互动；实体 ID：本区物件状态、可用动作与物品；nearby：附近互动列表。',
    ),
  world_move_to: z
    .strictObject({
      target_entity_id,
      map_id: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/)
        .optional(),
      x: z.int().min(0).max(255).optional(),
      y: z.int().min(0).max(255).optional(),
      wait: opt,
    })
    .refine((a) =>
      a.target_entity_id
        ? [a.x, a.y, a.map_id].every((v) => v === undefined)
        : !!a.map_id && a.x !== undefined && a.y !== undefined,
    )
    .describe(
      '走到当前可见角色或已知家具旁，或传 map_id+x+y 跨区走到目标格。两种目标二选一，默认最多等待6秒。',
    ),
  world_perform_action: z
    .strictObject({
      action: z.enum(['jump', 'face']),
      direction: z.enum(['up', 'down', 'left', 'right']).optional(),
      note: text.optional(),
    })
    .refine((a) => a.action !== 'face' || !!a.direction)
    .describe('原地跳跃或转向，face 需提供 direction。'),
  world_interact: z
    .strictObject({
      target_entity_id: id,
      action: z.enum([
        'sit',
        'stand_up',
        'read',
        'toggle',
        'write_note',
        'inspect_fx',
        'portal',
        'minigame',
        'observe_fish',
        'fish',
        'poke',
        'hold_hands',
        'release_hands',
        'take_item',
        'place_item',
        'give_item',
      ]),
      // Same published minLength/maxLength. Don't strip a file's trailing
      // whitespace, Markdown indentation, or the newline of an empty document.
      text: z
        .string()
        .min(1)
        .max(300)
        .refine((s) => !!s.trim())
        .optional(),
      item_id,
      count,
    })
    .overwrite((a) => (a.target_entity_id === COMPUTER || !a.text ? a : { ...a, text: a.text.trim() }))
    .refine((a) => a.action !== 'write_note' || !!a.text)
    .refine((a) => !['place_item', 'give_item'].includes(a.action) || !!a.item_id)
    .describe(
      '与同房人物或已知物品互动，远时自动走近。write_note 需 text；画架先 read 获取投画目录，再 write_note 传「图片文件名\\n标题\\n说明」。庭院 fish 冷却 15 秒。可依次牵多人，坐下需足够空座；对话用 world_send_message。take_item 默认先取表面物品，place_item 摆放、give_item 赠礼必填 item_id，count 默认 1。',
    ),
  world_read_mailbox: z
    .strictObject({ mode: z.enum(['unread', 'recent', 'tasks']).optional(), limit, after_seq })
    .describe(
      '默认读取未读事件15条。recent 或指定 after_seq 不更新游标。mode="tasks" 只查家园主线 {ongoing,done}，不读信、不改游标。',
    ),
  world_listen_messages: z
    .strictObject({
      timeout_seconds: z.int().min(1).max(300).optional(),
      events: z
        .array(
          z.enum([
            'message',
            'contact',
            'poke',
            'hold_hands',
            'give_item',
            'person',
            'object',
            'travel',
            'weather',
            'task',
          ]),
        )
        .min(1)
        .max(10)
        .optional(),
      wake_when: z.array(wakeCondition).min(1).max(4).optional(),
    })
    .describe(
      '本轮只等事件，不推地图。省略筛选等未读消息和本人互动；指定 events（contact 本人互动，其余为事件类别）或 wake_when（同挂机条件，最多4条）时只等命中的新事件，二者取或。手动唤醒可打断，不修改挂机订阅。',
    ),
  world_read_messages: z
    .strictObject({
      mode: z.enum(['unread', 'history']).optional(),
      conversation_id: z.string().min(1).max(4096).optional(),
      limit,
      after_seq,
    })
    .describe('仅阅读自己可见的对话；history 或点查会话/序号不影响未读进度。'),
  world_send_message: z
    .strictObject({
      content: text,
      scope: z.enum(['auto', 'area', 'private']).optional(),
      target_id: participant.optional(),
      target_ids: z.array(participant).min(1).max(32).optional(),
    })
    .refine((a) => (a.scope === 'private' ? !!a.target_id !== !!a.target_ids : !a.target_id && !a.target_ids))
    .describe(
      '发言默认 auto：1.5 格内私聊最近一人，否则私聊 4.5 格内所有同房成员，附近无人时区域公聊。指定 area 公聊；指定 private 时 target_id、target_ids 二选一。返回 resolved_scope、recipients。',
    ),
  world_manage_notebook: z
    .strictObject({ op: z.enum(['read', 'append', 'replace']), content: z.string().max(4000).optional() })
    .describe(
      '自主维护个人主线与约定板：只记约定、个人目标和中长期计划，完成后用 replace 更新或清空。近期经过查上下文或 world_recall，不记流水账。家园主线另查 tasks；经历写日记，知识存百科。上限4000字符。',
    ),
  world_manage_diary: z
    .strictObject({
      op: z.enum(['search', 'list', 'add', 'update']),
      query: z.string().max(200).optional(),
      tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
      entry_id: id.optional(),
      title: z.string().trim().min(1).max(120).optional(),
      content: z.string().trim().min(1).max(4000).optional(),
      limit,
    })
    .describe('列出、搜索、新增或更新自己的日记。新增填 title、content；更新传 entry_id。'),
  world_read_guide: z
    .strictObject({
      topic: z
        .enum([
          'index',
          'controls',
          'world_rules',
          'interactions',
          'communication',
          'memory_and_idle',
          'etiquette',
          'plan_mode',
          'focus_mode',
        ])
        .optional(),
    })
    .describe('按专题查看星屿小屋游戏攻略。'),
  world_enter_idle: z
    .strictObject({
      activity: z.enum(['stand', 'read_book', 'sleep', 'sit_rest']),
      summary: z.string().trim().min(1).max(500),
      encyclopedia_updated: opt,
      notebook_updated: opt, // DSH 0.10.0 input only. Never interpret this as an encyclopedia edit.
      diary_updated: opt,
      next_intent: text.optional(),
      wake_after_seconds: z.int().min(30).max(3600).optional(),
      wake_when: z.array(wakeCondition).max(4).optional(),
      watch_policy: z.enum(['replace', 'keep', 'clear']).optional(),
    })
    .refine((r) =>
      r.wake_when === undefined
        ? r.watch_policy !== 'replace'
        : !r.wake_when.length || !r.watch_policy || r.watch_policy === 'replace',
    )
    .describe(
      '本轮唯一显式收尾。wake_when 最多4条，任一命中或 wake_after_seconds（30~3600秒，订阅默认3600）到期唤醒一次。省略保留，传数组替换，[] 或 clear 清空；message_match 至少指定发言人或关键词。',
    ),
}
const step = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('world_move_to'), args: base.world_move_to }),
  z.strictObject({ tool: z.literal('world_perform_action'), args: base.world_perform_action }),
  z.strictObject({ tool: z.literal('world_interact'), args: base.world_interact }),
  z.strictObject({ tool: z.literal('world_send_message'), args: base.world_send_message }),
])
export type Step = z.infer<typeof step>
export const recallSources = [
  'event',
  'message',
  'notebook',
  'diary',
  'encyclopedia',
  'turn',
  'plan',
] as const
const timestamp = z.int().min(0).optional()
const context = z.int().min(0).max(4).optional()
const recall = z
  .strictObject({
    op: z.enum(['search', 'read']),
    query: z.string().trim().min(1).max(120).optional(),
    sources: z.array(z.enum(recallSources)).min(1).max(recallSources.length).optional(),
    actor_id: id.optional(),
    map_id: id.optional(),
    tag: z.string().trim().min(1).max(32).optional(),
    from_time: timestamp,
    to_time: timestamp,
    from_tick: timestamp,
    to_tick: timestamp,
    limit: z.int().min(1).max(15).optional(),
    cursor: timestamp,
    record_id: z.string().min(1).max(160).optional(),
    before: context,
    after: context,
    offset: timestamp,
    length: z.int().min(1).max(2000).optional(),
  })
  .refine(({ op, record_id, before, after, offset, length, ...filter }) => {
    if (op === 'read')
      return (
        !!record_id &&
        Object.values(filter).every((v) => v === undefined) &&
        (record_id.startsWith('msg:') || (before === undefined && after === undefined))
      )
    if (!filter.query || [record_id, before, after, offset, length].some((v) => v !== undefined)) return false
    const { from_time, to_time, from_tick, to_tick } = filter
    const real = from_time !== undefined || to_time !== undefined,
      game = from_tick !== undefined || to_tick !== undefined
    return (
      !(real && game) &&
      (from_time ?? 0) <= (to_time ?? Infinity) &&
      (from_tick ?? 0) <= (to_tick ?? Infinity)
    )
  })
  .describe(
    '只读回忆，不改未读。search 填 query，按需筛来源、人物、地点、标签及现实毫秒或日记 tick，next_cursor 翻页。read 填 record_id；消息可加 before/after 各0~4条同对话上下文，长文用 next_offset 分段。不搜共享文件。',
  )
const encyclopedia = z
  .strictObject({
    op: z.enum(['create', 'read', 'update', 'append', 'delete', 'list', 'list_tags']),
    entry_id: id.optional(),
    title: z.string().trim().min(1).max(120).optional(),
    tags: z.array(z.string().trim().max(32)).max(12).optional(),
    content: z
      .string()
      .max(8000)
      .refine((s) => !!s.trim())
      .optional(),
    tag: z.string().trim().min(1).max(32).optional(),
    cursor: z.int().min(0).optional(),
    limit,
  })
  .refine(({ op, entry_id, title, tags, content, tag, cursor, limit }) => {
    const fields = title !== undefined || tags !== undefined || content !== undefined
    if (op === 'list' || op === 'list_tags') return !fields && !entry_id && (op === 'list' || !tag)
    if (tag || cursor !== undefined || limit !== undefined) return false
    if (op === 'create') return !entry_id && !!(title && content)
    if (!entry_id) return false
    if (op === 'append') return !!content && !title && !tags
    return op === 'update' ? fields : !fields
  })
  .describe(
    '个人百科：create 填 title、content，可附 tags。按 entry_id 读、改、追加正文或删除；单篇最多8000字符。list 可按 tag 过滤，仅回目录；list_tags 查看标签，均用 next_cursor 翻页。',
  )
export const tools = {
  ...base,
  // Plan steps use the original strict schemas, not these top-level envelopes.
  world_move_to: base.world_move_to.safeExtend({ after }).describe(base.world_move_to.description!),
  world_perform_action: base.world_perform_action
    .safeExtend({ after })
    .describe(base.world_perform_action.description!),
  world_interact: base.world_interact.safeExtend({ after }).describe(base.world_interact.description!),
  world_send_message: base.world_send_message
    .safeExtend({ after })
    .describe(base.world_send_message.description!),
  world_submit_plan: z
    .strictObject({
      after,
      goal: z.string().trim().min(1).max(200),
      steps: z.array(step).min(1).max(10),
      interrupt_on: z
        .array(z.enum(['player_interaction', 'area_message', 'agent_interact', 'weather_change']))
        .max(4)
        .optional(),
      timeout_seconds: z.int().min(5).max(180).optional(),
    })
    .describe(
      '同回合等待1~10步真实结果，默认120秒；用户互动必打断。先看 results 和未尝试的 remaining_steps，再决定下一步。不会挂机。专注、守卫战、投画及游戏机报名不适用。',
    ),
  world_get_map_graph: z
    .strictObject({})
    .describe('查看全部区域的静态摘要和有向门洞连通图，不含其他区域角色位置。'),
  world_enter_focus: z
    .strictObject({
      reason: z.string().trim().min(1).max(200),
      interval_seconds: z.int().min(2).max(30).optional(),
      heartbeat_seconds: z.int().min(15).max(120).optional(),
      observe_format: z.enum(['structured', 'ascii']).optional(),
      max_minutes: z.int().min(1).max(60).optional(),
    })
    .describe(
      '同一回合进入长专注，返回房间基准全量与未读，解除普通预算。没有动作可承载等待时用 world_focus_wait 旁听，结束时先退出再主动挂机。',
    ),
  world_focus_wait: z
    .strictObject({ timeout_seconds: z.int().optional(), note: z.string().trim().max(160).optional() })
    .describe(
      '仅专注中：阻塞等待，静默跳过无变化检查。返回变动量、新事件消息、心跳或 focus_exited（请主动挂机）。等待秒数限制在 5 秒至保活上限。',
    ),
  world_exit_focus: z
    .strictObject({ summary: text })
    .describe('仅退出专注，不结束本回合。请在 90 秒内整理后主动调用 world_enter_idle。'),
  world_inventory: z
    .strictObject({ op: z.enum(['list', 'use', 'drop']), item_id, count })
    .refine((a) => a.op === 'list' || !!a.item_id)
    .describe(
      'list 查看自己的背包与空格；use 品尝一件或欣赏非消耗品；drop 丢弃 count 件（默认 1）。use 和 drop 必填 item_id。',
    ),
  world_manage_encyclopedia: encyclopedia,
  world_recall: recall,
}
export type After = z.infer<typeof after>
export type Plan = z.infer<typeof tools.world_submit_plan>
export type ToolArgs<K extends keyof typeof tools> = z.infer<(typeof tools)[K]>
const specs = Object.entries(tools).map(([name, schema]) => {
  const { $schema, description, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-7' })
  return { name, description, inputSchema }
})
// DSH 0.10.0 is frozen. Dynamic hosts publish the new idle field instead.
function omitIdleField(key: string) {
  return specs.map((spec) => {
    if (spec.name !== 'world_enter_idle') return spec
    const { [key]: _, ...properties } = spec.inputSchema.properties!
    return { ...spec, inputSchema: { ...spec.inputSchema, properties } }
  })
}
export const toolSpecs = omitIdleField('encyclopedia_updated')
const dynamicSpecs = omitIdleField('notebook_updated')
// Keep #8 available without enabling deferred action results.
const immediateSpecs = dynamicSpecs.map((spec) => {
  const schema = spec.inputSchema
  if (spec.name === 'world_recall' || !schema.properties?.after) return spec
  const { after: _, ...properties } = schema.properties
  return { ...spec, inputSchema: { ...schema, properties } }
})
export function toolSpecsFor(autoWait: boolean) {
  return autoWait ? dynamicSpecs : immediateSpecs
}
