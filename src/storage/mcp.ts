import type { Database } from 'sql.js'
import {
  mcpDraft,
  serverConfig,
  serverSecrets,
  type McpDraft,
  type McpConnection,
  type McpListing,
} from '../shared/mcp'
import { rows } from './sql'

export const mcpTable =
  'CREATE TABLE IF NOT EXISTS mcp_servers(id TEXT PRIMARY KEY, config TEXT NOT NULL, cipher BLOB)'

export class McpDirectory {
  constructor(
    private db: () => Database,
    private encrypt: (s: string) => Uint8Array,
    private decrypt?: (b: Uint8Array) => string,
  ) {}
  list(): McpListing[] {
    return rows(this.db(), 'SELECT config, cipher IS NOT NULL AS locked FROM mcp_servers ORDER BY rowid').map(
      (r) => ({
        ...serverConfig.parse(JSON.parse(String(r.config))),
        hasSecrets: !!r.locked,
      }),
    )
  }
  private stored(id: string) {
    return rows(this.db(), 'SELECT config,cipher FROM mcp_servers WHERE id=?', [id])[0]
  }
  private previous({ config, secrets }: McpDraft) {
    if (secrets !== undefined) return
    const prev = this.stored(config.id)
    if (!(prev?.cipher instanceof Uint8Array)) return
    const old = serverConfig.parse(JSON.parse(String(prev.config)))
    if (
      old.transport === 'http'
        ? config.transport !== 'http' || old.url !== config.url
        : config.transport !== 'stdio' || old.command !== config.command
    )
      throw Error('连接地址或命令已变更，请重新填写或清空加密参数')
    return prev.cipher
  }
  resolve(input: McpDraft): McpConnection {
    const draft = mcpDraft.parse(input),
      cipher = this.previous(draft)
    let secrets = draft.secrets ?? {}
    if (cipher) {
      try {
        if (!this.decrypt) throw Error()
        secrets = serverSecrets.parse(JSON.parse(this.decrypt(cipher)))
      } catch {
        throw Error('MCP 参数解密失败，请重新填写')
      }
    }
    return { config: draft.config, secrets }
  }
  connections(ids: string[], onFailure?: (id: string) => void) {
    const result: McpConnection[] = []
    for (const id of new Set(ids)) {
      const row = this.stored(id)
      if (!row) continue
      const config = serverConfig.parse(JSON.parse(String(row.config)))
      if (!config.enabled) continue
      try {
        result.push(this.resolve({ config }))
      } catch (error) {
        if (!onFailure) throw error
        onFailure(id)
      }
    }
    return result
  }
  save(input: McpDraft) {
    const draft = mcpDraft.parse(input)
    const { config, secrets } = draft
    let cipher = this.previous(draft)
    if (secrets && Object.keys(secrets).length) {
      try {
        cipher = this.encrypt(JSON.stringify(secrets))
        if (!cipher.length) throw Error()
      } catch {
        throw Error('系统加密服务不可用，MCP 参数未保存')
      }
    }
    this.db().run(
      'INSERT INTO mcp_servers VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,cipher=excluded.cipher',
      [config.id, JSON.stringify(config), cipher ?? null],
    )
  }
  enable(id: string, enabled: boolean) {
    const prev = this.stored(id)
    if (!prev) throw Error('MCP 连接不存在')
    const config = serverConfig.parse(JSON.parse(String(prev.config)))
    this.db().run('UPDATE mcp_servers SET config=? WHERE id=?', [JSON.stringify({ ...config, enabled }), id])
  }
  remove(id: string) {
    this.db().run('DELETE FROM mcp_servers WHERE id=?', [id])
  }
}
