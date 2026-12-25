import type { Database, SqlValue } from 'sql.js'
import { eventNames, HOST } from '../shared/constants'
import { COMPUTER } from '../shared/furniture'
import { recallSources, type ToolArgs } from '../core/tools/schema'
import { rows } from './sql'

type Source = (typeof recallSources)[number]
type Request = ToolArgs<'world_recall'>
type Row = Record<string, SqlValue>
type View = {
  key: string
  from: string
  visible: string
  time: string
  title: string
  body: string
  actor?: string
  target?: string
  recipients?: string
  map?: string
  tags?: string
  scope?: string
  kind?: string
}

// Every path, including a guessed ID and each surrounding message, starts
// with these owner/audience predicates. ?1 is always the bound local actor.
// No conversation keys, session identifiers, event payloads or tool arguments
// are ever projected as content.
const audience = 'EXISTS (SELECT 1 FROM json_each(c.visible_to_json) WHERE value=?1)'
const speaker = `CASE WHEN a.character_id='${HOST}' THEN '用户'
  ELSE coalesce(json_extract(a.appearance_json,'$.name'),'住户') END`
const eventTitles = Object.entries(eventNames)
  .map(([k, v]) => "WHEN '" + k + "' THEN '" + v + "'")
  .join(' ')
const views: Record<Source, View> = {
  message: {
    key: 'm.msg_seq',
    time: 'm.created_at',
    actor: 'm.sender_id',
    scope: 'c.scope',
    from: 'messages m JOIN conversations c USING(conversation_id) LEFT JOIN characters a ON a.character_id=m.sender_id',
    visible: `m.map_id NOT GLOB 'inst_*' AND ${audience}`,
    recipients: "CASE WHEN c.scope='private' THEN c.visible_to_json END",
    map: "CASE WHEN c.scope='area' OR m.sender_id=?1 THEN m.map_id END",
    title:
      speaker +
      "||CASE c.scope WHEN 'private' THEN ' · 私聊' WHEN 'broadcast' THEN ' · 广播' ELSE ' · 区域发言' END",
    body: 'm.content',
  },
  event: {
    key: 'w.event_seq',
    time: 'w.created_at',
    actor: 'w.actor_id',
    target: 'w.target_id',
    map: 'w.map_id',
    kind: 'w.event_type',
    from: 'world_book w LEFT JOIN characters a ON a.character_id=w.actor_id',
    visible: `w.map_id NOT GLOB 'inst_*' AND
      (w.actor_id=?1 OR EXISTS(SELECT 1 FROM mailbox_items i WHERE i.character_id=?1 AND i.event_seq=w.event_seq)
        OR (w.event_type IN ('poke','hold_hands','release_hands','give_item') AND w.target_id=?1)
        OR (w.event_type='sit' AND EXISTS(SELECT 1 FROM json_each(w.payload_json,'$.occupants') WHERE value=?1)))
      AND (w.event_type<>'message' OR EXISTS (
        SELECT 1 FROM messages m JOIN conversations c USING(conversation_id)
        WHERE m.msg_seq=json_extract(w.payload_json,'$.msgSeq') AND m.sender_id=w.actor_id
          AND m.map_id NOT GLOB 'inst_*' AND ${audience}))`,
    title: `CASE w.event_type ${eventTitles} END`,
    // Project legacy speech *before* keyword matching. A computer event may
    // establish that it was used, never the filename, directory or contents.
    body: `CASE WHEN w.event_type='message' THEN ${speaker}||'在'||w.map_id||
        CASE json_extract(w.payload_json,'$.scope') WHEN 'private' THEN '发送了私信' WHEN 'broadcast' THEN '发布了全屋广播' ELSE '发言' END
      WHEN w.target_id='${COMPUTER}' THEN ${speaker}||'使用了书房小电脑'
      WHEN w.actor_id='${HOST}' AND substr(w.summary,1,2)='房东' THEN '用户'||substr(w.summary,3)
      ELSE w.summary END`,
  },
  notebook: {
    key: "'self'",
    from: 'character_notebooks',
    visible: "character_id=?1 AND markdown<>''",
    title: "'记事本'",
    body: 'markdown',
    time: 'updated_at',
    actor: 'character_id',
  },
  diary: {
    key: 'entry_id',
    from: 'character_diaries',
    visible: 'character_id=?1',
    actor: 'character_id',
    time: 'game_time',
    title: 'title',
    body: 'body',
    tags: 'tags_json',
  },
  encyclopedia: {
    key: 'entry_id',
    from: 'character_encyclopedia',
    visible: 'character_id=?1',
    actor: 'character_id',
    time: 'updated_at',
    title: 'title',
    body: 'content',
    tags: 'tags_json',
  },
  turn: {
    // Use a local row number, not a native session or gateway request ID.
    key: 'rowid',
    from: 'agent_turn_logs',
    visible: "character_id=?1 AND state='complete'",
    time: 'ended_at',
    title: "'回合摘要'",
    body: 'summary',
    actor: 'character_id',
  },
  plan: {
    key: 'turn_id',
    from: 'agent_turn_logs',
    visible: `character_id=?1 AND (state IN ('plan_completed','plan_interrupted','plan_timeout') OR
      (reason='后台计划' AND state='stopped'))`,
    time: 'ended_at',
    title: "'计划回执 · '||summary",
    body: 'coalesce(plan_receipt_json,summary)',
    actor: 'character_id',
  },
}
function select(source: Source, byKey = false) {
  const v = views[source]
  return `SELECT '${source}' AS source, ${v.key} AS local_id, ${v.time} AS time,
    ${v.title} AS heading, ${v.body} AS content, ${v.actor ?? 'NULL'} AS actor,
    ${v.target ?? 'NULL'} AS target, ${v.map ?? 'NULL'} AS location, ${v.tags ?? 'NULL'} AS labels,
    ${v.recipients ?? 'NULL'} AS recipients, ${v.scope ?? 'NULL'} AS channel, ${v.kind ?? 'NULL'} AS kind
    FROM ${v.from} WHERE (${v.visible})${byKey ? ' AND ' + v.key + '=?2' : ''}`
}
function meta(row: Row) {
  return {
    record_id: (row.source === 'message' ? 'msg' : row.source) + ':' + row.local_id,
    source: row.source,
    time: row.time,
    time_unit: row.source === 'diary' ? 'game_tick' : 'unix_ms',
    title: Array.from(String(row.heading)).slice(0, 120).join(''),
    ...(row.actor ? { actor_id: row.actor } : {}),
    ...(row.location ? { map_id: row.location } : {}),
    ...(row.channel ? { scope: row.channel } : {}),
    ...(row.recipients
      ? { recipients: (JSON.parse(String(row.recipients)) as string[]).filter((id) => id !== row.actor) }
      : {}),
    ...(row.kind ? { event_type: row.kind } : {}),
  }
}
function excerpt(text: string, query: string) {
  const hit = text.toLowerCase().indexOf(query.toLowerCase())
  const chars = Array.from(text)
  const start = hit > 36 ? Math.max(0, Array.from(text.slice(0, hit)).length - 36) : 0
  return (
    (start ? '…' : '') + chars.slice(start, start + 160).join('') + (chars.length > start + 160 ? '…' : '')
  )
}
function search(db: Database, id: string, a: Request) {
  const { query, limit = 5, cursor = 0, actor_id, map_id, tag, from_time, to_time, from_tick, to_tick } = a
  if (!query) throw Error('请提供回忆关键词')
  const args: SqlValue[] = [id, query]
  const where = ['heading IS NOT NULL']
  if (actor_id) {
    where.push('(actor=? OR target=? OR EXISTS(SELECT 1 FROM json_each(recipients) WHERE value=?))')
    args.push(actor_id, actor_id, actor_id)
  }
  if (map_id) {
    where.push('location=?')
    args.push(map_id)
  }
  if (tag) {
    where.push('EXISTS(SELECT 1 FROM json_each(labels) WHERE value=?)')
    args.push(tag)
  }
  const tick = from_tick !== undefined || to_tick !== undefined
  if (tick || from_time !== undefined || to_time !== undefined) {
    where.push((tick ? "source='diary'" : "source<>'diary'") + ' AND time BETWEEN ? AND ?')
    args.push(from_tick ?? from_time ?? 0, to_tick ?? to_time ?? Number.MAX_SAFE_INTEGER)
  }
  const sources = [...new Set(a.sources ?? recallSources)]
  const records = sources.map((s) => select(s)).join(' UNION ALL ')
  const page = rows(
    db,
    `WITH records AS (${records}), ranked AS (
    SELECT *, CASE WHEN instr(lower(heading),lower(?2))>0 THEN 0
      WHEN labels IS NOT NULL AND EXISTS(SELECT 1 FROM json_each(labels) WHERE instr(lower(value),lower(?2))>0) THEN 1
      WHEN instr(lower(content),lower(?2))>0 THEN 2 ELSE 3 END AS relevance
    FROM records WHERE ${where.join(' AND ')}
  ) SELECT * FROM ranked WHERE relevance<3
    ORDER BY relevance,(source='diary'),time DESC,source,local_id DESC LIMIT ? OFFSET ?`,
    [...args, limit + 1, cursor],
  )
  const results = []
  let remaining = 7200
  for (const row of page.slice(0, limit)) {
    const text = row.relevance === 1 ? JSON.parse(String(row.labels)).join(' · ') : String(row.content)
    const entry = { ...meta(row), excerpt: excerpt(text, query) }
    const n = JSON.stringify(entry).length + 1
    if (n > remaining) break
    remaining -= n
    results.push(entry)
  }
  return { results, ...(page.length > results.length ? { next_cursor: cursor + results.length } : {}) }
}

function context(db: Database, id: string, seq: number, before: boolean, n: number) {
  if (!n) return []
  const data = rows(
    db,
    select('message') +
      ` AND m.conversation_id=(SELECT conversation_id FROM messages WHERE msg_seq=?2)
      AND m.msg_seq${before ? '<' : '>'}?2 ORDER BY m.msg_seq ${before ? 'DESC' : 'ASC'} LIMIT ?3`,
    [id, seq, n],
  )
  if (before) data.reverse()
  return data.map((row) => ({
    ...meta(row),
    content: Array.from(String(row.content)).slice(0, 300).join(''),
  }))
}
function read(db: Database, id: string, a: Request) {
  const { record_id = '', offset = 0, length = 1600 } = a
  const split = record_id.indexOf(':')
  const prefix = record_id.slice(0, split),
    key = record_id.slice(split + 1)
  const source = recallSources.find((s) => (s === 'message' ? 'msg' : s) === prefix)
  const missing = () => Error('未找到可见记录')
  if (!source || split < 1 || !key) throw missing()
  const numeric = source === 'event' || source === 'message' || source === 'turn'
  if (numeric && (!Number.isSafeInteger(Number(key)) || String(Number(key)) !== key)) throw missing()
  const row = rows(db, select(source, true), [id, numeric ? Number(key) : key])[0]
  if (!row || row.heading === null) throw missing()
  // Segment by Unicode code point so a boundary never splits an emoji.
  const content = Array.from(String(row.content))
  if (offset > content.length) throw Error('已超出正文长度')
  const end = offset + length
  return {
    ...meta(row),
    ...(row.labels ? { tags: JSON.parse(String(row.labels)) } : {}),
    content: content.slice(offset, end).join(''),
    offset,
    ...(end < content.length ? { next_offset: end } : {}),
    ...(source === 'message' && a.before ? { before: context(db, id, Number(key), true, a.before) } : {}),
    ...(source === 'message' && a.after ? { after: context(db, id, Number(key), false, a.after) } : {}),
  }
}

export function recall(db: Database, id: string, input: Request) {
  return input.op === 'search' ? search(db, id, input) : read(db, id, input)
}
