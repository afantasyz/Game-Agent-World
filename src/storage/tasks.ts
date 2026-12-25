import type { Database } from 'sql.js'
import type { WorldTask } from '../shared/tasks'
import { rows } from './sql'

// Additive v7 extension: old player data and their cursors stay untouched.
export function loadTasks(db: Database): WorldTask[] {
  db.run(`CREATE TABLE IF NOT EXISTS world_tasks (
    task_id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('ongoing','done')),
    progress_json TEXT NOT NULL, created_at INTEGER NOT NULL, completed_at INTEGER,
    order_index INTEGER NOT NULL
  )`)
  return rows(db, 'SELECT * FROM world_tasks ORDER BY order_index').map((row) => ({
    task_id: String(row.task_id),
    title: String(row.title),
    description: String(row.description),
    status: row.status === 'done' ? 'done' : 'ongoing',
    progress: JSON.parse(String(row.progress_json)),
    created_at: Number(row.created_at),
    completed_at: row.completed_at === null ? null : Number(row.completed_at),
    order_index: Number(row.order_index),
  }))
}
export function persistTasks(db: Database, changes: Iterable<WorldTask>) {
  for (const t of changes) {
    db.run(
      `INSERT INTO world_tasks
      (task_id,title,description,status,progress_json,created_at,completed_at,order_index)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET
      status=excluded.status,progress_json=excluded.progress_json,completed_at=excluded.completed_at`,
      [
        t.task_id,
        t.title,
        t.description,
        t.status,
        JSON.stringify(t.progress),
        t.created_at,
        t.completed_at,
        t.order_index,
      ],
    )
  }
}
