import type { Database, SqlValue } from 'sql.js'
export function rows(db: Database, sql: string, args: SqlValue[] = []) {
  const s = db.prepare(sql)
  try {
    s.bind(args)
    const result = []
    while (s.step()) result.push(s.getAsObject())
    return result
  } finally {
    s.free()
  }
}
export function transaction(db: Database, work: () => void) {
  db.run('BEGIN')
  try {
    work()
    db.run('COMMIT')
  } catch (error) {
    db.run('ROLLBACK')
    throw error
  }
}
