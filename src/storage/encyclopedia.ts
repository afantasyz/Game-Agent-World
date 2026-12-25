import { randomUUID } from 'node:crypto'
import type { Database, SqlValue } from 'sql.js'
import type { ToolArgs } from '../core/tools/schema'
import type { EncyclopediaMeta, EncyclopediaQuery } from '../shared/agents'
import { rows } from './sql'

type Request = ToolArgs<'world_manage_encyclopedia'>
const columns = 'entry_id,title,tags_json,created_at,updated_at'
function meta(r: Record<string, SqlValue>): EncyclopediaMeta {
  return {
    entry_id: String(r.entry_id),
    title: String(r.title),
    tags: JSON.parse(String(r.tags_json)),
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  }
}
const clean = (tags: string[]) => [...new Set(tags.map((t) => t.trim()).filter(Boolean))]
const missing = () => Error('未找到本人词条')

export class Encyclopedia {
  constructor(private db: Database) {}
  private get(id: string, entry: string) {
    const r = rows(
      this.db,
      'SELECT ' + columns + ',content FROM character_encyclopedia WHERE character_id=? AND entry_id=?',
      [id, entry],
    )[0]
    if (r) return { ...meta(r), content: String(r.content) }
  }
  private list(id: string, { cursor = 0, limit = 15, tag }: Pick<Request, 'cursor' | 'limit' | 'tag'>) {
    const data = rows(
      this.db,
      'SELECT ' +
        columns +
        ' FROM character_encyclopedia WHERE character_id=?' +
        (tag ? ' AND EXISTS(SELECT 1 FROM json_each(tags_json) WHERE value=?)' : '') +
        ' ORDER BY updated_at DESC,entry_id LIMIT ? OFFSET ?',
      [id, ...(tag ? [tag] : []), limit + 1, cursor],
    )
    return {
      entries: data.slice(0, limit).map(meta),
      ...(data.length > limit ? { next_cursor: cursor + limit } : {}),
    }
  }
  // The observer fetches one small directory page and at most one expanded entry.
  inspect(id: string, query: EncyclopediaQuery) {
    const page = this.list(id, { cursor: query.cursor, limit: 10 })
    return { ...page, selected: query.entry_id ? this.get(id, query.entry_id) : undefined }
  }
  manage(id: string, a: Request) {
    const { op, entry_id, title, content, tags, cursor = 0, limit = 15 } = a
    if (op === 'list') return this.list(id, a)
    if (op === 'list_tags') {
      const data = rows(
        this.db,
        `SELECT value AS tag,count(*) AS count
        FROM character_encyclopedia, json_each(tags_json) WHERE character_id=?
        GROUP BY value ORDER BY count DESC, value LIMIT ? OFFSET ?`,
        [id, limit + 1, cursor],
      )
      return { tags: data.slice(0, limit), ...(data.length > limit ? { next_cursor: cursor + limit } : {}) }
    }
    if (op === 'create') {
      if (!title || !content) throw Error('请填写词条标题和正文')
      const entry = randomUUID(),
        now = Date.now(),
        labels = clean(tags ?? [])
      this.db.run(
        `INSERT INTO character_encyclopedia(entry_id,character_id,title,tags_json,content,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?)`,
        [entry, id, title, JSON.stringify(labels), content, now, now],
      )
      return { entry_id: entry, title, tags: labels, created_at: now, updated_at: now }
    }
    if (!entry_id) throw missing()
    if (op === 'delete') {
      this.db.run('DELETE FROM character_encyclopedia WHERE character_id=? AND entry_id=?', [id, entry_id])
      if (!this.db.getRowsModified()) throw missing()
      return { deleted: true, entry_id }
    }
    const current = this.get(id, entry_id)
    if (!current) throw missing()
    if (op === 'read') return current
    const body = op === 'append' ? current.content + content! : (content ?? current.content)
    if (body.length > 8000) throw Error('词条超过 8000 字符，请先精简')
    const updated: EncyclopediaMeta = {
      entry_id,
      title: title ?? current.title,
      tags: tags ? clean(tags) : current.tags,
      created_at: current.created_at,
      updated_at: Math.max(Date.now(), current.updated_at + 1),
    }
    this.db.run(
      'UPDATE character_encyclopedia SET title=?,tags_json=?,content=?,updated_at=? WHERE character_id=? AND entry_id=?',
      [updated.title, JSON.stringify(updated.tags), body, updated.updated_at, id, entry_id],
    )
    return updated
  }
}
