import { randomUUID } from 'node:crypto'
import type { Database, SqlValue } from 'sql.js'
import { HOST, eventGroup, interactionRole, type Settings } from '../shared/model'
import type { Diary, IdleReport, Inspector } from '../shared/agents'
import type { ToolArgs } from '../core/tools/schema'
import type { PlanReceipt, PlanRunner } from '../core/planner'
import type { Chronicle } from '../core/chronicle'
import { rows, transaction } from './sql'
import { encyclopediaSchema } from './schema'
import { Encyclopedia } from './encyclopedia'
import { recall } from './recall'

export type Cursor = { mailbox: number; messages: number }
export type Outcome = {
  turn: string
  id: string
  sessionId: string
  reason: string
  started: number
  calls: number
  state: 'complete' | 'failed' | 'stopped' | 'timeout'
  summary: string
  responseId?: string
  responseScope?: string
  report?: IdleReport
  cursor: Cursor
  usage?: Record<string, number>
}
const mailFrom = ' FROM mailbox_items i JOIN world_book w USING(event_seq) WHERE i.character_id=?'
const msgFrom =
  ' FROM messages m JOIN conversations c USING(conversation_id) WHERE EXISTS (SELECT 1 FROM json_each(c.visible_to_json) WHERE value=?)'
export class MemoryStore {
  readonly encyclopedia: Encyclopedia
  constructor(
    private db: Database,
    private saveId: string,
    ids: string[],
    private limits: Pick<Settings, 'mailboxCapacity' | 'messageCapacity'>,
    private log: Chronicle,
  ) {
    this.encyclopedia = new Encyclopedia(db)
    transaction(db, () => {
      if (Number(rows(db, 'PRAGMA user_version')[0].user_version) < 2) {
        db.run(`ALTER TABLE agent_sessions ADD COLUMN template_id TEXT;
    ALTER TABLE agent_sessions ADD COLUMN needs_memory_bootstrap INTEGER DEFAULT 1;
    ALTER TABLE agent_sessions ADD COLUMN remind INTEGER DEFAULT 0;
    ALTER TABLE agent_turn_logs ADD COLUMN state TEXT;
    CREATE INDEX diary_owner ON character_diaries(character_id,game_time);
    CREATE INDEX turn_owner ON agent_turn_logs(character_id,started_at);
    PRAGMA user_version=2;`)
      }
      if (Number(rows(db, 'PRAGMA user_version')[0].user_version) < 3) {
        db.run(
          'ALTER TABLE agent_sessions ADD COLUMN response_scope TEXT; ALTER TABLE agent_turn_logs ADD COLUMN session_id TEXT; PRAGMA user_version=3;',
        )
      }
      if (Number(rows(db, 'PRAGMA user_version')[0].user_version) < 4)
        db.run('ALTER TABLE agent_sessions ADD COLUMN native_scope TEXT; PRAGMA user_version=4;')
      if (Number(rows(db, 'PRAGMA user_version')[0].user_version) < 5)
        db.run(`ALTER TABLE save_meta ADD COLUMN weather_mode TEXT NOT NULL DEFAULT 'manual';
 ALTER TABLE save_meta ADD COLUMN weather_minutes INTEGER NOT NULL DEFAULT 4;
 ALTER TABLE save_meta ADD COLUMN weather_remaining INTEGER NOT NULL DEFAULT 4800;
 CREATE TABLE minigame_records(game_id TEXT PRIMARY KEY, scores_json TEXT NOT NULL, collection_json TEXT NOT NULL);
 PRAGMA user_version=5;`)
      if (Number(rows(db, 'PRAGMA user_version')[0].user_version) < 6)
        db.run(`CREATE TABLE IF NOT EXISTS character_inventories (
          character_id TEXT NOT NULL, slot_index INTEGER NOT NULL CHECK(slot_index BETWEEN 0 AND 11),
          item_id TEXT NOT NULL, count INTEGER NOT NULL CHECK(count > 0),
          meta_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(character_id,slot_index)
        ); PRAGMA user_version=6;`)
      // Legacy queues are not runnable. A crash never leaves a resumable action.
      db.run('DELETE FROM active_plans')
      if (Number(rows(db, 'PRAGMA user_version')[0].user_version) < 7) {
        db.run(encyclopediaSchema)
        if (!rows(db, 'PRAGMA table_info(agent_turn_logs)').some((r) => r.name === 'plan_receipt_json'))
          db.run('ALTER TABLE agent_turn_logs ADD COLUMN plan_receipt_json TEXT')
        db.run('PRAGMA user_version=7')
      }
      db.run("UPDATE agent_turn_logs SET state='plan_interrupted' WHERE state='plan_running'")
      for (const id of ids)
        if (id !== HOST)
          db.run(
            "INSERT OR IGNORE INTO agent_sessions(save_id,character_id,session_id,status,template_id) VALUES(?,?,?,'offline',?)",
            [saveId, id, randomUUID(), id],
          )
      db.run("UPDATE agent_sessions SET status='offline'")
      db.run("UPDATE characters SET runtime='offline'")
      for (const id of ids) if (id !== HOST) this.trimUnread(id)
    })
  }
  // Drop the oldest excess unread entries, never the history. The OFFSET is
  // applied after recipient and sender filtering, inside the save transaction.
  trimUnread(id: string) {
    const cursor = rows(
      this.db,
      'SELECT mailbox_cursor,message_cursor FROM characters WHERE character_id=?',
      [id],
    )[0]
    if (!cursor) return
    const mail = rows(
      this.db,
      'SELECT event_seq' +
        mailFrom +
        " AND event_type<>'message' AND event_seq>? ORDER BY event_seq DESC LIMIT 1 OFFSET ?",
      [id, cursor.mailbox_cursor, this.limits.mailboxCapacity],
    )[0]
    const msg = rows(
      this.db,
      'SELECT msg_seq' + msgFrom + ' AND msg_seq>? AND sender_id<>? ORDER BY msg_seq DESC LIMIT 1 OFFSET ?',
      [id, cursor.message_cursor, id, this.limits.messageCapacity],
    )[0]
    if (mail || msg)
      this.db.run('UPDATE characters SET mailbox_cursor=?,message_cursor=? WHERE character_id=?', [
        mail?.event_seq ?? cursor.mailbox_cursor,
        msg?.msg_seq ?? cursor.message_cursor,
        id,
      ])
  }
  // A long turn may hold a cursor older than the latest overflow cutoff.
  private refresh(id: string, cursor: Cursor) {
    const row = rows(this.db, 'SELECT mailbox_cursor,message_cursor FROM characters WHERE character_id=?', [
      id,
    ])[0]
    if (!row) return
    cursor.mailbox = Math.max(cursor.mailbox, Number(row.mailbox_cursor))
    cursor.messages = Math.max(cursor.messages, Number(row.message_cursor))
  }
  session(id: string) {
    const r = rows(
      this.db,
      'SELECT * FROM agent_sessions JOIN characters USING(character_id) WHERE save_id=? AND character_id=?',
      [this.saveId, id],
    )[0]
    if (!r) throw Error('当前存档没有该 Agent')
    return {
      threadId: r.thread_id ? String(r.thread_id) : undefined,
      nativeScope: r.native_scope ? String(r.native_scope) : undefined,
      responseId: r.response_id ? String(r.response_id) : undefined,
      responseScope: r.response_scope ? String(r.response_scope) : undefined,
      sessionId: String(r.session_id),
      templateId: String(r.template_id),
      bootstrap: !!r.needs_memory_bootstrap,
      remind: !!r.remind,
      idle: r.idle as IdleReport['activity'],
      cursor: { mailbox: Number(r.mailbox_cursor), messages: Number(r.message_cursor) },
    }
  }
  reset(id: string, templateId = this.session(id).templateId) {
    this.db.run(
      "UPDATE agent_sessions SET thread_id=NULL,native_scope=NULL,response_id=NULL,response_scope=NULL,session_id=?,template_id=?,needs_memory_bootstrap=1,remind=0,status='offline' WHERE save_id=? AND character_id=?",
      [randomUUID(), templateId, this.saveId, id],
    )
  }
  rememberThread(id: string, sessionId: string, scope: string, threadId: string) {
    if (typeof threadId !== 'string' || !threadId.trim() || threadId.length > 512)
      throw Error('宿主会话标识无效')
    this.db.run(
      'UPDATE agent_sessions SET thread_id=?,native_scope=? WHERE character_id=? AND session_id=? AND save_id=?',
      [threadId, scope, id, sessionId, this.saveId],
    )
    if (!this.db.getRowsModified()) throw Error('会话已重建')
  }
  runtime(id: string, status: string) {
    this.db.run('UPDATE characters SET runtime=? WHERE character_id=?', [status, id])
    this.db.run('UPDATE agent_sessions SET status=? WHERE save_id=? AND character_id=?', [
      status,
      this.saveId,
      id,
    ])
  }
  counts(id: string, cursor: Cursor, eventsOnly = false) {
    this.refresh(id, cursor)
    const count = (sql: string, args: SqlValue[]) =>
      Number(rows(this.db, 'SELECT count(*) n' + sql, args)[0].n)
    return {
      mailbox: count(mailFrom + (eventsOnly ? " AND event_type<>'message'" : '') + ' AND event_seq>?', [
        id,
        cursor.mailbox,
      ]),
      messages: count(msgFrom + ' AND msg_seq>? AND sender_id<>?', [id, cursor.messages, id]),
    }
  }
  // Old saves may contain the original dialogue in world_book.summary.
  // Project it on read for both history views without rewriting the save.
  eventSummary(r: Record<string, SqlValue>) {
    if (r.event_type === 'message')
      return this.log.speech(
        String(r.actor_id),
        String(r.map_id),
        JSON.parse(String(r.payload_json ?? '{}'))?.scope,
      )
    return r.actor_id === HOST ? String(r.summary).replace(/^房东/, '用户') : String(r.summary)
  }
  mailbox(
    id: string,
    cursor: Cursor,
    { mode, limit = 15, after_seq }: ToolArgs<'world_read_mailbox'> = {},
    eventsOnly = false,
  ) {
    if (mode === 'tasks') throw Error('主线任务请查询独立任务列表')
    const unread = mode !== 'recent' && after_seq === undefined
    if (unread) this.refresh(id, cursor)
    const recent = !unread && after_seq === undefined
    const result = rows(
      this.db,
      'SELECT event_seq,priority,event_type,actor_id,target_id,summary,created_at,w.map_id,w.payload_json' +
        mailFrom +
        (eventsOnly ? " AND event_type<>'message'" : '') +
        ' AND event_seq>? ORDER BY event_seq ' +
        (recent ? 'DESC' : 'ASC') +
        ' LIMIT ?',
      [id, after_seq ?? (unread ? cursor.mailbox : 0), limit],
    ).map((r) => {
      const target = typeof r.target_id === 'string' ? r.target_id : undefined
      const role = interactionRole(String(r.event_type), String(r.actor_id), target, id)
      return {
        seq: Number(r.event_seq),
        priority: Number(r.priority),
        type: String(r.event_type),
        category: eventGroup(String(r.event_type)),
        actor: String(r.actor_id),
        ...(role ? { target, interaction_role: role } : {}),
        summary: this.eventSummary(r),
        at: Number(r.created_at),
      }
    })
    if (unread && result.length) cursor.mailbox = result.at(-1)!.seq
    return result
  }
  messages(
    id: string,
    cursor: Cursor,
    { mode, limit = 15, conversation_id, after_seq }: ToolArgs<'world_read_messages'> = {},
    newestUnread = false,
  ) {
    const unread = mode !== 'history' && !conversation_id && after_seq === undefined
    if (unread) this.refresh(id, cursor)
    const args: SqlValue[] = [id, after_seq ?? (unread ? cursor.messages : 0)]
    let where = ' AND msg_seq>?'
    if (unread) {
      where += ' AND sender_id<>?'
      args.push(id)
    }
    // M1 conversation keys contain the entire audience. Never return those keys to an agent.
    if (conversation_id) {
      where += " AND ('c-'||c.rowid)=?"
      args.push(conversation_id)
    }
    const result = rows(
      this.db,
      "SELECT msg_seq,'c-'||c.rowid AS conversation_id,sender_id,scope,content,created_at,CASE WHEN scope='private' THEN visible_to_json END AS audience" +
        msgFrom +
        where +
        ' ORDER BY msg_seq ' +
        ((unread && newestUnread) || (!unread && after_seq === undefined) ? 'DESC' : 'ASC') +
        ' LIMIT ?',
      [...args, limit],
    )
    if (unread && newestUnread) result.reverse()
    if (unread && result.length) cursor.messages = Number(result.at(-1)!.msg_seq)
    return result.map(({ audience, ...m }) => ({
      msg_seq: Number(m.msg_seq),
      conversation_id: String(m.conversation_id),
      sender_id: String(m.sender_id),
      scope: String(m.scope),
      content: String(m.content),
      created_at: Number(m.created_at),
      ...(audience
        ? { recipients: (JSON.parse(String(audience)) as string[]).filter((t) => t !== m.sender_id) }
        : {}),
    }))
  }
  notebook(id: string, { op, content }: ToolArgs<'world_manage_notebook'> = { op: 'read' }) {
    const current = String(
      rows(this.db, 'SELECT markdown FROM character_notebooks WHERE character_id=?', [id])[0]?.markdown ?? '',
    )
    if (op === 'read') return current
    if (content === undefined) throw Error('请提供 content')
    const value = op === 'replace' ? content : current + content
    if (value.length > 4000) throw Error('记事本超过 4000 字，请先精简')
    this.db.run('INSERT OR REPLACE INTO character_notebooks VALUES(?,?,?)', [id, value, Date.now()])
    return value
  }
  diary(id: string, a: ToolArgs<'world_manage_diary'>, tick = 0): Diary[] {
    const { op, entry_id, title, content, tags, query = '', limit = 15 } = a
    if (op === 'add') {
      if (!title || !content) throw Error('请提供标题和正文')
      const entry = randomUUID()
      this.db.run("INSERT INTO character_diaries VALUES(?,?,?,?,?,'[]',?)", [
        entry,
        id,
        title,
        JSON.stringify(tags ?? []),
        content,
        tick,
      ])
      return [{ entry_id: entry, title, content, tags: tags ?? [], game_time: tick }]
    }
    if (op === 'update') {
      if (!entry_id || !(title || content || tags)) throw Error('请提供日记 ID 和修改内容')
      this.db.run(
        'UPDATE character_diaries SET title=coalesce(?,title),body=coalesce(?,body),tags_json=coalesce(?,tags_json) WHERE character_id=? AND entry_id=?',
        [title ?? null, content ?? null, tags ? JSON.stringify(tags) : null, id, entry_id],
      )
      if (!this.db.getRowsModified()) throw Error('未找到这篇日记')
    }
    const params: SqlValue[] = [id]
    let where = ' WHERE character_id=?'
    if (op === 'update') {
      where += ' AND entry_id=?'
      params.push(entry_id!)
    } else {
      where += " AND instr(lower(title||' '||body||' '||tags_json),lower(?))>0"
      params.push(query)
      for (const tag of tags ?? []) {
        where += ' AND EXISTS(SELECT 1 FROM json_each(tags_json) WHERE value=?)'
        params.push(tag)
      }
    }
    return rows(
      this.db,
      'SELECT * FROM character_diaries' + where + ' ORDER BY game_time DESC,rowid DESC LIMIT ?',
      [...params, limit],
    ).map((r) => ({
      entry_id: String(r.entry_id),
      title: String(r.title),
      content: String(r.body),
      game_time: Number(r.game_time),
      tags: JSON.parse(String(r.tags_json)),
    }))
  }
  recall(id: string, input: ToolArgs<'world_recall'>) {
    return recall(this.db, id, input)
  }
  history(id: string) {
    return rows(
      this.db,
      "SELECT summary FROM agent_turn_logs WHERE character_id=? AND session_id=? AND state='complete' ORDER BY started_at DESC,rowid DESC LIMIT 6",
      [id, this.session(id).sessionId],
    )
      .reverse()
      .map((r) => String(r.summary).slice(0, 350))
  }
  forgetResponse(id: string) {
    this.db.run(
      'UPDATE agent_sessions SET response_id=NULL,response_scope=NULL,needs_memory_bootstrap=1 WHERE character_id=?',
      [id],
    )
  }
  planDirty = false
  // Persist effects independently of the final model acknowledgement. Never
  // store a plan script, file contents, image paths or incoming chat bodies.
  recordPlan(id: string, sessionId: string, runner: PlanRunner, final?: PlanReceipt) {
    const receipt = final ?? runner.snapshot()
    const results = receipt.results.map(({ file, files, saved, ...step }) => step)
    const summary =
      '「' + runner.plan.goal + '」已完成 ' + receipt.completed_steps + '/' + receipt.total_steps
    this.db.run(
      `INSERT INTO agent_turn_logs(turn_id,character_id,session_id,reason,started_at,ended_at,tool_count,summary,state,plan_receipt_json)
       VALUES(?,?,?,'同回合计划',?,?,0,?,?,?)
       ON CONFLICT(turn_id) DO UPDATE SET ended_at=excluded.ended_at,summary=excluded.summary,
       state=excluded.state,plan_receipt_json=excluded.plan_receipt_json`,
      [
        receipt.plan_id,
        id,
        sessionId,
        runner.started,
        Date.now(),
        summary + (final && receipt.interrupted_by ? '，' + receipt.interrupted_by : ''),
        final ? 'plan_' + receipt.status : 'plan_running',
        JSON.stringify({ goal: runner.plan.goal, ...receipt, results }),
      ],
    )
    this.planDirty = true
  }
  checkpoint(id: string, sessionId: string, cursor: Cursor) {
    transaction(this.db, () => {
      if (this.session(id).sessionId !== sessionId) throw Error('会话已重建')
      this.db.run(
        'UPDATE characters SET mailbox_cursor=max(mailbox_cursor,?),message_cursor=max(message_cursor,?) WHERE character_id=?',
        [cursor.mailbox, cursor.messages, id],
      )
    })
  }
  finish(o: Outcome) {
    const { id, sessionId, state, report, cursor } = o
    transaction(this.db, () => {
      if (this.session(id).sessionId !== sessionId) throw Error('会话已重建')
      if (state === 'complete') {
        if (!report) throw Error('缺少挂机报告')
        this.db.run(
          'UPDATE characters SET mailbox_cursor=max(mailbox_cursor,?),message_cursor=max(message_cursor,?),idle=? WHERE character_id=?',
          [cursor.mailbox, cursor.messages, report?.activity ?? 'stand', id],
        )
        this.db.run(
          'UPDATE agent_sessions SET response_id=?,response_scope=?,needs_memory_bootstrap=0,remind=?,tool_stats_json=? WHERE save_id=? AND character_id=?',
          [
            o.responseId ?? null,
            o.responseScope ?? null,
            report?.fallback ? 1 : 0,
            JSON.stringify({ calls: o.calls }),
            this.saveId,
            id,
          ],
        )
      }
      this.db.run(
        'INSERT INTO agent_turn_logs(turn_id,character_id,reason,started_at,ended_at,tool_count,summary,idle_report,usage_json,state,session_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [
          o.turn,
          id,
          o.reason,
          o.started,
          Date.now(),
          o.calls,
          o.summary,
          report ? JSON.stringify(report) : null,
          JSON.stringify(o.usage ?? {}),
          state,
          sessionId,
        ],
      )
    })
  }
  inspect(id: string, eventsOnly = true): Inspector {
    const { sessionId, bootstrap, cursor } = this.session(id)
    return {
      sessionId,
      bootstrap,
      counts: this.counts(id, cursor, eventsOnly),
      mailbox: this.mailbox(id, cursor, { mode: 'recent', limit: 30 }, eventsOnly),
      notebook: this.notebook(id),
      diary: this.diary(id, { op: 'list', limit: 30 }),
      logs: rows(
        this.db,
        'SELECT usage_json,reason,state,started_at,ended_at,tool_count,summary,idle_report FROM agent_turn_logs WHERE character_id=? ORDER BY started_at DESC,rowid DESC LIMIT 20',
        [id],
      ).map((r) => ({
        usage: JSON.parse(String(r.usage_json ?? '{}')),
        reason: String(r.reason),
        state: String(r.state),
        started: Number(r.started_at),
        duration: Number(r.ended_at) - Number(r.started_at),
        calls: Number(r.tool_count),
        summary: String(r.summary),
        report: r.idle_report ? JSON.parse(String(r.idle_report)) : undefined,
      })),
    }
  }
}
