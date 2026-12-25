import { WorldRegistry } from '../core/world/registry'
import { ModManager } from './mods'
import { rows, transaction } from './sql'
import { MemoryStore } from './memory'
import { TaskRegistry } from '../core/tasks'
import { loadTasks, persistTasks } from './tasks'
import { COMPUTER, EASEL, type Picture } from '../shared/furniture'
import { Portraits, Uploads } from './uploads'
import { McpDirectory, mcpTable } from './mcp'
import { SpeechDirectory, speechTable } from './speech'
import type { Delivery } from '../core/mailbox'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  rmdirSync,
} from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Database, SqlJsStatic, SqlValue } from 'sql.js'
import { defaults, etiquette, presets, newSkills, previousKeeper } from '../assets/home'
import { currentPrompt } from '../assets/text'
import { WorldCore, createWorld } from '../core/world'
import { ActorIds } from '../core/tools/actorIds'
import {
  HOST,
  eventGroups,
  eventNames,
  eventGroup,
  type Actor,
  type Bridge,
  type Entry,
  type Library,
  type Message,
  type SaveInfo,
  type Settings,
  type Skill,
  type Template,
} from '../shared/model'
import { globalSchema, worldSchema } from './schema'

const json = JSON.stringify
function flush(db: Database, file: string) {
  writeFileSync(file + '.tmp', db.export(), { flush: true })
  renameSync(file + '.tmp', file)
}
function actors(db: Database): Actor[] {
  return rows(db, 'SELECT * FROM characters ORDER BY rowid').map((r) => ({
    ...JSON.parse(String(r.appearance_json)),
    ...(r.character_id === HOST ? { name: '用户' } : {}),
    mapId: r.map_id,
    x: r.x,
    y: r.y,
    facing: r.facing,
    seat: r.object_id ?? undefined,
    partner: r.partner_id ?? undefined,
    following: r.following_id ?? undefined,
  }))
}
function loadCore(db: Database, registry = new WorldRegistry()) {
  const meta = rows(db, 'SELECT * FROM save_meta')[0]
  const seq = rows(
    db,
    'SELECT (SELECT max(event_seq) FROM world_book) e, (SELECT max(msg_seq) FROM messages) m',
  )[0]
  const objects = Object.fromEntries(
    rows(db, 'SELECT * FROM object_states').map((r) => [
      String(r.object_id),
      JSON.parse(String(r.state_json)),
    ]),
  )
  return new WorldCore(
    {
      actors: actors(db),
      weather: meta.weather as Settings['weather'],
      tick: Number(meta.world_tick),
      objects,
      eventSeq: Number(seq.e),
      msgSeq: Number(seq.m),
    },
    registry,
  )
}

export class Save {
  readonly actorIds: ActorIds
  readonly tasks: TaskRegistry
  readonly uploads: Uploads
  readonly memory: MemoryStore
  readonly id: string
  readonly name: string
  onMessages?: (msgs: Message[]) => void
  onDelivery?: (item: Delivery) => void
  constructor(
    private db: Database,
    private file: string,
    readonly world = loadCore(db),
    settings: Settings = defaults,
    templates: Template[] = [],
  ) {
    this.actorIds = new ActorIds(world.state.actors, templates, Object.keys(world.state.objects))
    const meta = rows(db, 'SELECT save_id,name FROM save_meta')[0]
    this.id = String(meta.save_id)
    if (this.id !== basename(dirname(file))) throw Error('存档目录与存档 ID 不匹配')
    this.uploads = new Uploads(dirname(file))
    this.name = String(meta.name)
    this.memory = new MemoryStore(
      db,
      this.id,
      world.state.actors.map((a) => a.id),
      settings,
      world.log,
    )
    // Additive v6 extension. Only a brand-new table gets the welcome file;
    // deleting the last document must not bring it back on the next open.
    if (rows(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='shared_text_files'").length) {
      world.folder.restore(
        rows(db, 'SELECT * FROM shared_text_files WHERE prop_id=?', [COMPUTER]).map((r) => ({
          filename: String(r.filename),
          content: String(r.content),
          author: String(r.author_id),
          updated_at: Number(r.updated_at),
        })),
      )
    } else {
      transaction(db, () => {
        db.run(`CREATE TABLE IF NOT EXISTS shared_text_files (
          prop_id TEXT NOT NULL, filename TEXT NOT NULL, content TEXT NOT NULL,
          author_id TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(prop_id, filename)
        )`)
        this.persistFiles()
      })
      // The table and seed are already paired in the database. The next
      // ordinary save flushes the database image, even with no further edits.
      world.folder.dirty.clear()
    }
    for (const r of rows(db, 'SELECT * FROM character_inventories ORDER BY character_id,slot_index'))
      world.inventory.restore(String(r.character_id), {
        slot: Number(r.slot_index),
        itemId: String(r.item_id),
        count: Number(r.count),
        metaJson: String(r.meta_json),
      })
    const config = rows(db, 'SELECT * FROM save_meta')[0]
    world.climate.reset(
      {
        weatherMode: config.weather_mode === 'auto' ? 'auto' : 'manual',
        weatherMinutes: Number(config.weather_minutes),
      },
      Number(config.weather_remaining),
    )
    for (const row of rows(db, 'SELECT * FROM minigame_records'))
      world.games.restore(String(row.game_id), {
        scores: JSON.parse(String(row.scores_json)),
        collection: JSON.parse(String(row.collection_json)),
      })
    this.tasks = new TaskRegistry(loadTasks(db), (task) => world.log.task(task))
    world.log.onFact = (entry) => this.tasks.observe(entry)
  }
  checkpoint(id: string, sessionId: string, cursor: import('./memory').Cursor) {
    this.memory.checkpoint(id, sessionId, cursor)
    flush(this.db, this.file)
  }
  hangArtwork(
    id: string,
    draft?: { picture?: Picture; title: string; caption: string },
    expected?: number | null,
  ) {
    this.world.requireFurniture(EASEL, id)
    const previous = this.world.state.objects[EASEL].artwork
    if (expected !== undefined && expected !== (previous?.updatedAt ?? null))
      throw Error('画架已换画，请先查看新画作')
    if (id !== HOST && !draft?.picture) throw Error('请提供要上传的图片')
    const updatedAt = Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1)
    const file = draft?.picture ? this.uploads.put(draft.picture, updatedAt) : previous?.file
    const art = draft
      ? {
          file,
          updatedAt,
          title: draft.title,
          caption: draft.caption,
          author: draft.picture ? id : previous?.author,
        }
      : undefined
    const painting = this.world.hangArtwork(art, id)
    this.persist()
    // A failed save must never destroy the last successfully stored image.
    if (previous?.file && previous.file !== art?.file) this.uploads.discard(previous.file)
    return painting
  }
  private persistFiles() {
    for (const { filename, file } of this.world.folder.changes()) {
      if (!file)
        this.db.run('DELETE FROM shared_text_files WHERE prop_id=? AND filename=?', [COMPUTER, filename])
      else
        this.db.run(
          'INSERT OR REPLACE INTO shared_text_files(prop_id,filename,content,author_id,updated_at) VALUES(?,?,?,?,?)',
          [COMPUTER, filename, file.content, file.author, file.updated_at],
        )
    }
  }
  persist() {
    const { state, log } = this.world
    transaction(this.db, () => {
      const { climate, games } = this.world
      if (games.dirty)
        for (const [id, record] of games.entries())
          this.db.run('INSERT OR REPLACE INTO minigame_records VALUES(?,?,?)', [
            id,
            json(record.scores),
            json(record.collection),
          ])
      this.db.run(
        'UPDATE save_meta SET weather_mode=?,weather_minutes=?,weather_remaining=?,world_tick=?,weather=?,updated_at=?',
        [
          climate.weatherMode,
          climate.weatherMinutes,
          climate.remaining,
          state.tick,
          state.weather,
          Date.now(),
        ],
      )
      for (const actor of state.actors) {
        // An autosave, even during a fight, contains only the bedroom return pose.
        const { mapId, x, y, facing, seat, partner, following, ...appearance } = this.world.resident(actor)
        this.db.run(
          `INSERT INTO characters(character_id,map_id,x,y,facing,pose,object_id,appearance_json,partner_id,following_id)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(character_id) DO UPDATE SET map_id=excluded.map_id,x=excluded.x,y=excluded.y,
      facing=excluded.facing,pose=excluded.pose,object_id=excluded.object_id,appearance_json=excluded.appearance_json,partner_id=excluded.partner_id,following_id=excluded.following_id`,
          [
            appearance.id,
            mapId,
            x,
            y,
            facing,
            seat ? 'sitting' : partner || following ? 'holding_hand' : 'standing',
            seat ?? null,
            json(appearance),
            partner ?? null,
            following ?? null,
          ],
        )
      }
      const { inventory } = this.world
      for (const id of inventory.dirty) {
        this.db.run('DELETE FROM character_inventories WHERE character_id=?', [id])
        for (const s of inventory.rows(id))
          this.db.run(
            'INSERT INTO character_inventories(character_id,slot_index,item_id,count,meta_json) VALUES(?,?,?,?,?)',
            [id, s.slot, s.itemId, s.count, s.metaJson],
          )
      }
      this.persistFiles()
      persistTasks(this.db, this.tasks.dirty)
      for (const [id, o] of Object.entries(state.objects))
        this.db.run('INSERT OR REPLACE INTO object_states VALUES(?,?)', [id, json(o)])
      for (const e of log.entries)
        this.db.run('INSERT OR REPLACE INTO world_book VALUES (?,?,?,?,?,?,?,?)', [
          e.seq,
          e.type,
          e.mapId,
          e.actor,
          e.target ?? null,
          e.summary,
          json(e.payload),
          e.at,
        ])
      for (const { id, event, priority } of log.mailbox.pending)
        this.db.run('INSERT OR IGNORE INTO mailbox_items VALUES (?,?,?,?)', [
          id,
          event.seq,
          priority,
          event.at,
        ])
      for (const m of log.messages) {
        this.db.run('INSERT OR IGNORE INTO conversations VALUES(?,?,?)', [
          m.conversationId,
          m.scope,
          json(m.visibleTo),
        ])
        this.db.run('INSERT OR REPLACE INTO messages VALUES(?,?,?,?,?,?)', [
          m.seq,
          m.conversationId,
          m.sender,
          m.content,
          m.mapId,
          m.at,
        ])
      }
      for (const id of new Set(log.mailbox.pending.map((item) => item.id))) this.memory.trimUnread(id)
    })
    flush(this.db, this.file)
    this.tasks.dirty.clear()
    this.world.inventory.dirty.clear()
    this.world.folder.dirty.clear()
    this.world.games.dirty = false
    this.memory.planDirty = false
    log.entries = []
    const visible = log.messages.filter((m) => m.visibleTo.includes(HOST))
    log.messages = []
    if (visible.length) this.onMessages?.(visible)
    for (const item of log.mailbox.pending.splice(0)) this.onDelivery?.(item)
  }
  logs({
    kind,
    viewer,
    before = Number.MAX_SAFE_INTEGER,
    mapId,
    filter,
  }: Parameters<Bridge['logs']>[0]): (Entry | Message)[] {
    const book = kind === 'book'
    const query = book
      ? 'SELECT * FROM world_book WHERE event_seq < ?'
      : 'SELECT * FROM messages JOIN conversations USING(conversation_id) WHERE msg_seq < ?'
    const params: SqlValue[] = [before]
    let where = ''
    if (viewer) {
      this.world.actor(viewer)
      if (book) throw Error('请通过信箱查看角色事件')
      where += ' AND EXISTS (SELECT 1 FROM json_each(visible_to_json) WHERE value=?)'
      params.push(viewer)
    }
    if (mapId) {
      where += ' AND map_id=?'
      params.push(mapId)
    }
    if (filter) {
      if (book && Object.hasOwn(eventGroups, filter)) {
        const types = Object.keys(eventNames).filter((type) => eventGroup(type) === filter)
        where += ' AND event_type IN (' + types.map(() => '?').join(',') + ')'
        params.push(...types)
      } else {
        where += book ? ' AND event_type=?' : ' AND scope=?'
        params.push(filter)
      }
    }
    return rows(
      this.db,
      query + where + (book ? ' ORDER BY event_seq' : ' ORDER BY msg_seq') + ' DESC LIMIT 50',
      params,
    ).map((r) =>
      book
        ? {
            seq: Number(r.event_seq),
            type: r.event_type as Entry['type'],
            actor: String(r.actor_id),
            mapId: r.map_id as Entry['mapId'],
            summary: this.memory.eventSummary(r),
            payload: JSON.parse(String(r.payload_json)),
            at: Number(r.created_at),
            target: r.target_id as string | undefined,
          }
        : {
            seq: Number(r.msg_seq),
            scope: r.scope as Message['scope'],
            conversationId: String(r.conversation_id),
            sender: String(r.sender_id),
            content: String(r.content),
            visibleTo: JSON.parse(String(r.visible_to_json)),
            mapId: r.map_id as Message['mapId'],
            at: Number(r.created_at),
          },
    )
  }
  close() {
    this.world.closeInstances()
    this.persist()
    this.db.close()
  }
}

export class Store {
  readonly mods: ModManager
  readonly mcp: McpDirectory
  readonly speech: SpeechDirectory
  readonly portraits: Portraits
  private global: Database
  private config: string
  private saves: string
  constructor(
    private SQL: SqlJsStatic,
    root: string,
    private encrypt: (secret: string) => Uint8Array,
    private decrypt?: (cipher: Uint8Array) => string,
  ) {
    this.config = join(root, 'global.sqlite')
    this.saves = join(root, 'saves')
    mkdirSync(this.saves, { recursive: true })
    if (existsSync(this.config)) this.global = new SQL.Database(readFileSync(this.config))
    else {
      this.global = new SQL.Database()
      this.global.run(globalSchema)
      this.global.run('INSERT INTO app_settings VALUES(1,?)', [json(defaults)])
      this.global.run('INSERT INTO skills VALUES(?,?)', [etiquette.id, json(etiquette)])
      for (const t of presets) this.global.run('INSERT INTO character_templates VALUES(?,?)', [t.id, json(t)])
    }
    if (Number(rows(this.global, 'PRAGMA user_version')[0].user_version) < 2) {
      for (const s of newSkills) this.global.run('INSERT OR IGNORE INTO skills VALUES(?,?)', [s.id, json(s)])
      this.global.run('PRAGMA user_version=2')
      flush(this.global, this.config)
    }
    this.global.run('CREATE TABLE IF NOT EXISTS mod_settings(id TEXT PRIMARY KEY,enabled INTEGER NOT NULL)')
    this.portraits = new Portraits(root)
    this.mcp = new McpDirectory(() => this.global, encrypt, decrypt)
    this.speech = new SpeechDirectory(() => this.global, encrypt, decrypt)
    if (
      rows(
        this.global,
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('mcp_servers','character_portraits','speech_settings')",
      ).length !== 3
    ) {
      this.global.run(mcpTable)
      this.global.run(speechTable)
      this.global.run(
        'CREATE TABLE IF NOT EXISTS character_portraits(template_id TEXT PRIMARY KEY,file TEXT NOT NULL)',
      )
      flush(this.global, this.config)
    }
    if (!rows(this.global, 'PRAGMA table_info(speech_settings)').some((r) => r.name === 'qwen_key')) {
      this.global.run('ALTER TABLE speech_settings ADD COLUMN qwen_key BLOB')
      flush(this.global, this.config)
    }
    this.mods = new ModManager(
      join(root, 'mods'),
      (id) => !!rows(this.global, 'SELECT enabled FROM mod_settings WHERE id=?', [id])[0]?.enabled,
      (id, enabled) => {
        this.global.run('INSERT OR REPLACE INTO mod_settings VALUES (?,?)', [id, Number(enabled)])
        flush(this.global, this.config)
      },
    )
  }
  private file(id: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw Error('无效存档')
    return join(this.saves, id, 'world.sqlite')
  }
  settings(): Settings {
    const raw = JSON.parse(String(rows(this.global, 'SELECT data FROM app_settings')[0].data))
    const settings = { ...defaults, ...raw }
    // Mixed legacy schedules keep their original opt-ins until the owner
    // explicitly chooses one global schedule. Never wake a previously quiet AI.
    if (raw.patrolMinutes === undefined) {
      const values = new Set(this.templates().map((t) => t.patrolMinutes ?? 0))
      settings.patrolMinutes = values.size > 1 ? undefined : ([...values][0] ?? 0)
    }
    return { ...settings, prompt: currentPrompt(settings.prompt) }
  }
  templates(): Library['templates'] {
    return rows(
      this.global,
      'SELECT data, cipher IS NOT NULL AS hasKey, p.file IS NOT NULL AS hasPortrait FROM character_templates t LEFT JOIN encrypted_secrets e ON t.id=e.template_id LEFT JOIN character_portraits p ON p.template_id=t.id ORDER BY t.rowid',
    ).map((r) => {
      const t = JSON.parse(String(r.data))
      if (t.effort === 'minimal' || t.effort === 'minimum') t.effort = 'low'
      return { ...t, hasKey: !!r.hasKey, hasPortrait: !!r.hasPortrait }
    })
  }
  private portraitFile(id: string) {
    const file = rows(this.global, 'SELECT file FROM character_portraits WHERE template_id=?', [id])[0]?.file
    return typeof file === 'string' ? file : undefined
  }
  portrait(id: string) {
    const file = this.portraitFile(id)
    if (file) return this.portraits.read(file)
  }
  skills(): Skill[] {
    return rows(this.global, 'SELECT data FROM skills ORDER BY rowid').map((r) => {
      const skill: Skill = JSON.parse(String(r.data))
      const stock = newSkills.find((s) => s.id === skill.id)
      if (
        stock &&
        stock.id === 'memory_keeper' &&
        [previousKeeper, previousKeeper.replaceAll('用户', '房东')].includes(skill.body)
      ) {
        skill.body = stock.body
        if (skill.description === '规范记事本与日记本的使用时机，保持记忆精炼不失真')
          skill.description = stock.description
      }
      if (stock && skill.body === stock.body.replaceAll('用户', '房东')) skill.body = stock.body
      return skill
    })
  }
  library(): Library {
    const saves: SaveInfo[] = []
    for (const folder of readdirSync(this.saves, { withFileTypes: true })) {
      if (!folder.isDirectory() || !/^[0-9a-f-]{36}$/.test(folder.name)) continue
      const file = this.file(folder.name)
      if (!existsSync(file)) continue
      const db = new this.SQL.Database(readFileSync(file))
      try {
        const meta = rows(db, 'SELECT * FROM save_meta')[0],
          cast = actors(db)
        saves.push({
          id: folder.name,
          name: String(meta.name),
          updated: Number(meta.updated_at),
          mapId: cast.find((a) => a.id === HOST)!.mapId,
          weather: meta.weather as Settings['weather'],
          members: cast.filter((a) => a.id !== HOST),
        })
      } finally {
        db.close()
      }
    }
    return {
      catalog: this.mods.registry.catalog(),
      mods: this.mods.info,
      saves: saves.sort((a, b) => b.updated - a.updated),
      skills: this.skills(),
      templates: this.templates(),
      mcpServers: this.mcp.list(),
      speech: this.speech.view(),
      settings: this.settings(),
    }
  }
  private sameService(t: Template) {
    const old = this.templates().find((k) => k.id === t.id)
    return old?.adapter === t.adapter && old.provider === t.provider && old.endpoint === t.endpoint
  }
  apiKey(t: Template) {
    if (t.adapter !== 'external_api' || !this.sameService(t)) return ''
    const cipher = rows(this.global, 'SELECT cipher FROM encrypted_secrets WHERE template_id=?', [t.id])[0]
      ?.cipher
    if (!(cipher instanceof Uint8Array)) return ''
    try {
      if (!this.decrypt) throw Error()
      return this.decrypt(cipher)
    } catch {
      throw Error('密钥解密失败，请重新填写')
    }
  }
  change(c: Parameters<Bridge['change']>[0]) {
    if (c.type === 'deleteSave') {
      const file = this.file(c.id)
      const dir = dirname(file)
      let artwork: string | undefined
      try {
        const db = new this.SQL.Database(readFileSync(file))
        try {
          const row = rows(db, 'SELECT state_json FROM object_states WHERE object_id=?', [EASEL])[0]
          if (row) artwork = JSON.parse(String(row.state_json)).artwork?.file
        } finally {
          db.close()
        }
      } catch {
        // A damaged save can still be explicitly deleted. Leave unknown files alone.
      }
      unlinkSync(file)
      if (artwork) new Uploads(dir).discard(artwork)
      if (!readdirSync(dir).length) rmdirSync(dir)
      return
    }
    const db = this.global
    let oldPortrait: string | undefined, newPortrait: string | undefined
    try {
      transaction(db, () => {
        switch (c.type) {
          case 'speech':
            this.speech.save(c.data)
            break
          case 'mcp':
            this.mcp.save(c.data)
            break
          case 'enableMcp':
            this.mcp.enable(c.id, c.enabled)
            break
          case 'deleteMcp':
            this.mcp.remove(c.id)
            for (const { hasKey, hasPortrait, ...t } of this.templates()) {
              if (!t.mcpServers?.includes(c.id) && t.vision !== 'mcp:' + c.id) continue
              t.mcpServers = t.mcpServers?.filter((id) => id !== c.id)
              if (t.vision === 'mcp:' + c.id) delete t.vision
              db.run('UPDATE character_templates SET data=? WHERE id=?', [json(t), t.id])
            }
            break
          case 'template': {
            const t = c.data
            if (t.id === HOST || t.id.startsWith('obj_')) throw Error('保留的角色标识')
            if (c.portraitTicket !== undefined) {
              oldPortrait = this.portraitFile(t.id)
              if (c.portraitTicket) {
                newPortrait = this.portraits.put(t.id, c.portraitTicket)
                db.run('INSERT OR REPLACE INTO character_portraits VALUES(?,?)', [t.id, newPortrait])
              } else db.run('DELETE FROM character_portraits WHERE template_id=?', [t.id])
            }
            if (c.key)
              db.run('INSERT OR REPLACE INTO encrypted_secrets VALUES(?,?)', [t.id, this.encrypt(c.key)])
            else if (c.clear || !this.sameService(t))
              db.run('DELETE FROM encrypted_secrets WHERE template_id=?', [t.id])
            db.run(
              'INSERT INTO character_templates VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
              [t.id, json(t)],
            )
            break
          }
          case 'deleteTemplate':
            oldPortrait = this.portraitFile(c.id)
            db.run('DELETE FROM character_portraits WHERE template_id=?', [c.id])
            db.run('DELETE FROM encrypted_secrets WHERE template_id=?', [c.id])
            db.run('DELETE FROM character_templates WHERE id=?', [c.id])
            break
          case 'settings':
            db.run('UPDATE app_settings SET data=?', [json(c.data)])
            break
          case 'skill':
            db.run('INSERT INTO skills VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', [
              c.data.id,
              json(c.data),
            ])
            break
          case 'deleteSkill':
            db.run('DELETE FROM skills WHERE id=?', [c.id])
            for (const { hasKey, hasPortrait, ...t } of this.templates())
              if (t.skills.includes(c.id)) {
                t.skills = t.skills.filter((id) => id !== c.id)
                db.run('UPDATE character_templates SET data=? WHERE id=?', [json(t), t.id])
              }
        }
      })
      flush(db, this.config)
      if (oldPortrait) this.portraits.discard(oldPortrait)
      if (c.type === 'template' || c.type === 'deleteTemplate') this.portraits.clearSelection()
    } catch (error) {
      if (newPortrait) this.portraits.discard(newPortrait)
      db.close()
      this.global = new this.SQL.Database(readFileSync(this.config))
      throw error
    }
  }
  open(input: Parameters<Bridge['open']>[0]) {
    this.mods.reload()
    const registry = this.mods.registry
    if ('id' in input) {
      const file = this.file(input.id)
      const db = new this.SQL.Database(readFileSync(file))
      try {
        const save = new Save(db, file, loadCore(db, registry), this.settings(), this.templates())
        if (save.tasks.dirty.size) save.persist()
        return save
      } catch (e) {
        db.close()
        throw e
      }
    }
    const cast = this.templates().filter((t) => input.members.includes(t.id))
    if (cast.length !== input.members.length) throw Error('请重新选择入住伙伴')
    const world = createWorld(
      cast.map((t) => (registry.hasRoom(t.spawn) ? t : { ...t, spawn: 'living_room' })),
      this.settings().weather,
      registry,
    )
    const id = randomUUID(),
      file = this.file(id),
      now = Date.now()
    mkdirSync(join(this.saves, id))
    const db = new this.SQL.Database()
    db.run(worldSchema)
    db.run('INSERT INTO save_meta(save_id,name,created_at,updated_at) VALUES(?,?,?,?)', [
      id,
      input.name,
      now,
      now,
    ])
    const save = new Save(db, file, world, this.settings(), cast)
    world.climate.reset(this.settings())
    save.persist()
    return save
  }
}
