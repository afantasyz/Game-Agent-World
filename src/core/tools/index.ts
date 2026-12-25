import { setTimeout as delay } from 'node:timers/promises'
import { defaults } from '../../assets/home'
import { guideFor } from '../../assets/guide'
import { HOST } from '../../shared/model'
import { EASEL, type Picture } from '../../shared/furniture'
import { BED_CONSOLE, GAME_CONSOLE, inGameHint } from '../../shared/defense'
import { GOMOKU_BOARD, GOMOKU_TABLE } from '../../shared/gomoku'
import type { AgentView, FocusView, IdleReport } from '../../shared/agents'
import type { Save } from '../../storage'
import type { Delivery } from '../mailbox'
import { grid } from '../world/path'
import { approachInteraction, perform } from './actions'
import { tools, type ToolArgs } from './schema'
import { EventListener, type ResumeGuard } from './listen'
import { validateConditions } from './conditions'
import type { Restock } from '../world/supplies'
import { PlanCall } from './plan'
import { describeTarget, observe, pose, targetStatus } from './area'

export type ImagePort = {
  unavailable?: string
  read: (
    args: ToolArgs<'world_observe_image'>,
  ) => Promise<{ available: boolean; reason?: string; path?: string }>
}
export type TurnPhase = 'normal' | 'focus' | 'post_focus_grace'
type Cursor = import('../../storage/memory').Cursor
type DeliveryOptions = {
  batchId?: string
  afterCommit?: (result: Record<string, unknown>) => Promise<Record<string, unknown>> | undefined
}
type ArtworkPort = {
  inspect: () => {
    image_path?: string
    upload_dir?: string
    upload_files?: string[]
    upload_hint?: string
    upload_error?: string
  }
  pick: (filename: string) => Picture
}
type FocusPort = {
  enter: (request: ToolArgs<'world_enter_focus'>, cursor: Cursor) => unknown
  view: () => FocusView | undefined
  wait: (args: ToolArgs<'world_focus_wait'>) => Promise<unknown>
  exit: (summary: string) => void
  beforeAction: () => ((arrival?: boolean) => void) | undefined
}
export class GameToolExecutor {
  instanceMap?: string
  get instanceTurn() {
    return !!this.instanceMap
  }
  readonly cursor
  readonly session
  private pendingPlan?: PlanCall
  get planning() {
    return !!this.pendingPlan
  }
  private deadline = Date.now() + 600000
  onMessagesRead?: (through: number) => void
  onPlanProgress?: (progress: string) => void
  onIdle?: (report: IdleReport) => void
  subscription?: () => AgentView['subscription']
  tickPlan() {
    this.pendingPlan?.tick()
  }
  interruptPlan(item?: Delivery) {
    return this.pendingPlan?.interrupt(item) ?? false
  }
  report?: IdleReport
  phase: TurnPhase = 'normal'
  private phaseCalls = 0
  private deliveredCursor?: Cursor
  private deliveredBatch?: string
  autoWait = false
  legacyIdle = false
  eventFilters = true
  guard?: ResumeGuard
  private exitNotice?: unknown
  private viewedArt?: number | null
  private encyclopediaChanged = false
  get sealed() {
    return !!this.report
  }
  enter(request: ToolArgs<'world_enter_focus'>, switchToBattle = false) {
    if (
      this.pendingPlan ||
      !this.focus ||
      (this.phase !== 'normal' && !(switchToBattle && this.phase === 'focus'))
    )
      throw Error('本轮无法重复进入专注')
    const baseline = this.focus.enter(request, this.cursor)
    this.deliveredCursor = { ...this.cursor }
    this.phase = 'focus'
    this.phaseCalls = 0
    return baseline
  }
  grace(notice?: unknown) {
    this.phase = 'post_focus_grace'
    this.deadline = Date.now() + 90000
    this.phaseCalls = 0
    this.exitNotice = notice
  }
  private checkpoint() {
    const c = this.deliveredCursor
    if (!c) return
    const old = this.session.cursor
    if (c.mailbox > old.mailbox || c.messages > old.messages) {
      this.save.checkpoint(this.id, this.session.sessionId, c)
      Object.assign(old, c)
    }
    this.deliveredCursor = undefined
  }
  calls = 0
  private busy = false
  private listens = 0
  private listener?: EventListener
  get listening() {
    return !!this.listener
  }
  get remainingCalls() {
    return (this.phase === 'normal' ? this.budget : this.phase === 'focus' ? 200 : 6) - this.phaseCalls
  }
  get remainingWaits() {
    return Math.max(0, this.settings.listenLimit - this.listens)
  }
  reserveListen() {
    if (!this.remainingWaits) return false
    this.listens++
    return true
  }
  interruptListening(item?: Delivery) {
    return this.listener?.receive(item) ?? false
  }
  stopListening() {
    this.listener?.stop()
  }
  pollListening(now: number) {
    this.listener?.poll(now)
  }
  restock(signal: Restock) {
    this.listener?.restock(signal)
  }
  private async listen(request: ToolArgs<'world_listen_messages'>) {
    if (!this.reserveListen()) throw Error('本轮监听已达上限，仍可继续行动或主动挂机')
    const listener = (this.listener = new EventListener(
      this.save,
      this.id,
      this.cursor,
      request,
      this.settings,
      this.signal,
      this.guard,
    ))
    try {
      return await listener.wait()
    } finally {
      this.listener = undefined
    }
  }
  constructor(
    private save: Save,
    private id: string,
    private signal: AbortSignal,
    private budget: number,
    private images?: ImagePort,
    private settings = defaults,
    private focus?: FocusPort,
    private perceive?: (focusFrame?: Record<string, unknown>) => string[],
    private stateOf?: (id: string) => AgentView['state'] | undefined,
    private artwork?: ArtworkPort,
  ) {
    this.session = save.memory.session(id)
    this.cursor = { ...this.session.cursor }
    if (save.world.instance(id)) this.instanceMap = save.world.actor(id).mapId
  }
  // Only an admissible same-turn request may release a deferred result.
  // No budget, cursor, or business changes in this preflight.
  validateSibling(name: string, input: unknown) {
    if (
      this.sealed ||
      !Object.hasOwn(tools, name) ||
      !tools[name as keyof typeof tools].safeParse(input).success
    )
      throw Error('当前工具或参数无效')
    if (
      this.phase === 'focus' &&
      ['world_enter_idle', 'world_submit_plan', 'world_listen_messages', 'world_enter_focus'].includes(name)
    )
      throw Error('正在专注')
    if (this.phase !== 'focus' && ['world_focus_wait', 'world_exit_focus'].includes(name))
      throw Error('仅在专注中可用')
  }
  async execute(
    name: string,
    input: unknown,
    check?: () => void,
    external?: () => Promise<unknown>,
    delivery?: DeliveryOptions,
  ): Promise<unknown> {
    const value = await this.invoke(name, input, check, external, delivery)
    return external ? value : this.save.actorIds.output(value)
  }
  private async invoke(
    name: string,
    input: unknown,
    check?: () => void,
    external?: () => Promise<unknown>,
    delivery?: DeliveryOptions,
  ): Promise<unknown> {
    this.signal.throwIfAborted()
    if (this.busy || this.sealed) throw Error('请串行调用，收尾后本轮不再接收工具')
    if (this.save.memory.session(this.id).sessionId !== this.session.sessionId) throw Error('会话已失效')
    const taskQuery = name === 'world_read_mailbox' && (input as { mode?: unknown } | null)?.mode === 'tasks'
    // A task lookup must not commit an earlier focus delivery checkpoint.
    check?.()
    const focusing = this.phase === 'focus'
    if (this.phase === 'post_focus_grace' && this.exitNotice && name === 'world_focus_wait') {
      const notice = this.exitNotice
      this.exitNotice = undefined
      return notice
    }
    const cap = focusing ? 200 : this.phase === 'normal' ? this.budget : 6
    const extra =
      !focusing &&
      this.phaseCalls === cap &&
      (name === 'world_enter_idle' || (this.phase === 'normal' && name === 'world_enter_focus'))
    if (this.phaseCalls >= cap && !extra) throw Error('本阶段工具预算已用尽，请用文本收尾')
    this.calls++
    this.phaseCalls++
    if (
      focusing &&
      ['world_enter_idle', 'world_listen_messages', 'world_submit_plan', 'world_enter_focus'].includes(name)
    )
      throw Error('正在专注，请直接行动、world_focus_wait 或先 world_exit_focus')
    if (!focusing && ['world_focus_wait', 'world_exit_focus'].includes(name))
      throw Error('仅在专注中可用；已退出时请主动 world_enter_idle')
    const extension = name.startsWith('mcp_') ? external : undefined
    if (!extension && !Object.hasOwn(tools, name)) throw Error('未知游戏工具')
    if (!extension) {
      // Some API hosts fill unused optional parameters with null. Only
      // normalize these for the easel; its text and file checks still apply.
      const item = input as Record<string, unknown> | null
      const easel = name === 'world_interact' && item?.target_entity_id === EASEL
      if (easel && item) {
        const clean = { ...item }
        for (const key of ['item_id', 'count', 'after', 'text']) if (clean[key] === null) delete clean[key]
        if (clean.action === 'read' && clean.text === '') delete clean.text
        input = clean
      }
      const parsed = tools[name as keyof typeof tools].safeParse(input)
      if (!parsed.success && easel && item?.action === 'write_note')
        throw Error(
          '画架请直接调用 world_interact，复制 read 的 upload_example；text 首行填 upload_files 中的文件名，可另起两行填标题、说明，合计最多300字',
        )
      if (!parsed.success) throw Error('工具参数无效，请按 ' + name + ' 的参数定义重试')
      input = this.save.actorIds.input(parsed.data)
    }
    if (
      name !== 'world_recall' &&
      !taskQuery &&
      (!delivery?.batchId || delivery.batchId !== this.deliveredBatch)
    )
      this.checkpoint()
    this.busy = true
    try {
      const sync =
        focusing && ['world_move_to', 'world_perform_action'].includes(name)
          ? this.focus?.beforeAction()
          : undefined
      const beforeRead = this.cursor.messages,
        beforeMail = this.cursor.mailbox
      const pending = extension ? extension() : this.run(name as keyof typeof tools, input, check)
      // run() performs the command before its first await. Do not attribute
      // world ticks during a blocking walk to this synchronous action.
      sync?.()
      let result = await pending
      this.signal.throwIfAborted()
      if (taskQuery) return result
      if (name === 'world_move_to' && (result as { status: string }).status === 'arrived') sync?.(true)
      if (
        this.save.memory.planDirty ||
        this.save.world.log.entries.length ||
        this.save.world.games.dirty ||
        this.save.world.inventory.dirty.size ||
        this.save.world.folder.dirty.size
      )
        this.save.persist()
      // The world, effects and mailbox must be committed BEFORE delaying a
      // receipt. The ordinary serial lock remains owned by this one invocation.
      let autoFrame: Record<string, unknown> | undefined
      if (
        delivery?.afterCommit &&
        result &&
        typeof result === 'object' &&
        Object.getPrototypeOf(result) === Object.prototype
      ) {
        const pendingFrame = delivery.afterCommit(result as Record<string, unknown>)
        if (pendingFrame) {
          const original = structuredClone(result)
          const wait = await pendingFrame
          this.signal.throwIfAborted()
          if (this.save.memory.session(this.id).sessionId !== this.session.sessionId)
            throw Error('会话已失效')
          autoFrame = (wait.frame ?? wait) as Record<string, unknown>
          result = { ...original, _wait: wait }
        }
      }
      if (this.cursor.messages > beforeRead) this.onMessagesRead?.(this.cursor.messages)
      if (
        ((autoFrame || name === 'world_listen_messages') &&
          (this.cursor.messages > beforeRead || this.cursor.mailbox > beforeMail)) ||
        (focusing && ['world_focus_wait', 'world_read_messages', 'world_read_mailbox'].includes(name))
      ) {
        this.deliveredCursor = { ...this.cursor }
        this.deliveredBatch = delivery?.batchId
      }
      // Preserve the wire shape of arrays, text and special values.
      if (name === 'world_recall' || extension) return result
      const game = this.save.world.instance(this.id)
      if (game) {
        if (result && typeof result === 'object' && Object.getPrototypeOf(result) === Object.prototype) {
          const events = autoFrame?.events
          const lines = game.timeline
            .drain(this.id)
            .filter((line) => !Array.isArray(events) || !events.some((e) => e.summary === line))
          if (lines.length) return { ...result, _perception: lines }
        }
        return result
      }
      if (
        this.perceive &&
        result &&
        typeof result === 'object' &&
        Object.getPrototypeOf(result) === Object.prototype
      ) {
        const frame = result as Record<string, unknown>
        if (autoFrame || name === 'world_focus_wait' || (!focusing && this.phase === 'normal')) {
          const lines = this.perceive(
            autoFrame ?? (focusing || (name === 'world_listen_messages' && frame.events) ? frame : undefined),
          )
          if (lines.length) return { ...frame, _perception: lines }
        }
      }
      return result
    } finally {
      this.busy = false
    }
  }
  // Freeze just the selected, validated bytes before walking. A missing MCP
  // draft or malformed filename should fail immediately, not after a 60s walk.
  private preparePainting(text: string) {
    if (!this.artwork) throw Error('投画目录不可用')
    const [first, heading, ...lines] = text.split(/\r\n?|\n|\\r\\n|\\n/)
    const filename = first.trim().replace(/^(["'`“])(.+)(?:\1|”)$/, '$2')
    const title = heading?.trim() || filename.replace(/\.[^.]+$/, '').slice(0, 80)
    if (!title || title.length > 80) throw Error('画作标题限 1–80 字')
    return { picture: this.artwork.pick(filename), title, caption: lines.join('\n').trim() }
  }
  private async run(name: keyof typeof tools, input: unknown, check?: () => void) {
    const { memory, world } = this.save,
      id = this.id,
      a = world.actor(id)
    const game = world.instance(id)
    const arena = game && 'battle' in game ? game.battle : undefined
    const chess = game && !arena ? world.gomoku : undefined
    if (game && name === 'world_enter_idle' && game.role(id) === 'spectator') {
      // End the model turn without enrolling the ghost in home idling or P3.
      args(name)
      this.report = { activity: 'stand', summary: '正在观战' }
      return { accepted: true, watching: true }
    }
    if (
      game &&
      ['world_enter_idle', 'world_submit_plan', 'world_inventory', 'world_listen_messages'].includes(name)
    )
      throw Error(inGameHint)
    // Personal notes are explicit, character-scoped writes. Never persist the
    // temporary timeline, swap home cursors or schedule a plan for this turn.
    if (this.instanceTurn && name === 'world_submit_plan') throw Error('临时副本回合不提交计划')
    // execute() validates before confirming any earlier delivery.
    function args<K extends keyof typeof tools>(_key: K) {
      return input as ToolArgs<K>
    }
    switch (name) {
      case 'world_get_map_graph':
        args(name)
        if (game)
          return {
            current_map: a.mapId,
            rooms: [{ map_id: a.mapId, name: world.room(a.mapId).name, indoor: true }],
            edges: [],
          }
        return world.registry.graph(a.mapId)
      case 'world_observe_area':
        return observe(world, a, args(name))
      case 'world_observe_image': {
        const request = args(name)
        return (
          this.images?.read(request) ?? {
            available: false,
            reason: '当前未启用识图，请改用 world_observe_area',
          }
        )
      }
      case 'world_get_status': {
        const { target_id: which = 'self' } = args(name)
        if (which === 'nearby') return world.nearby(a).map(describeTarget)
        const targetId = which === 'self' ? id : which
        const target = world.state.actors.find((p) => p.id === targetId)
        if (!target) {
          const enemy = arena
            ?.status()
            .enemies.find(
              (e) => e.id === targetId || e.alias === targetId || (targetId === 'boss' && e.kind === 'boss'),
            )
          return enemy ?? targetStatus(world, a, targetId)
        }
        if (game && !game.role(targetId)) throw Error('目标不在副本中')
        const online = targetId === HOST || world.online.has(targetId)
        const state = this.stateOf?.(targetId) ?? (online ? 'online' : 'offline')
        const battle = game
          ? (arena?.status().fighters.find((f) => f.id === targetId) ?? { role: game.role(targetId) })
          : {}
        if (target !== a) {
          const same_room = target.mapId === a.mapId
          return {
            ...(same_room
              ? {
                  ...pose(target),
                  map_id: target.mapId,
                  ...(game ? battle : targetStatus(world, a, targetId, target)),
                }
              : { id: target.id, name: target.name }),
            online,
            state,
            same_room,
          }
        }
        return {
          ...pose(a),
          online,
          state,
          map_id: a.mapId,
          idle: game ? undefined : this.session.idle,
          subscription: game ? undefined : (this.subscription?.() ?? null),
          ...battle,
          ...(arena ? { phase: arena.phase, turn: arena.turn, wave: arena.wave, tokens: arena.tokens } : {}),
          ...(chess ? { gomoku: chess.status(id) } : {}),
          focus: this.focus?.view() ?? { active: false },
          remaining: world.motion.of(a).path.length,
          unread: game ? undefined : memory.counts(id, this.cursor, true),
          activities: game ? [] : ['stand', 'read_book', 'sleep', 'sit_rest'],
        }
      }
      case 'world_move_to': {
        const data = args(name),
          { wait } = data
        const moved = perform(world, id, { tool: name, args: data })
        if (game) return moved
        const path = world.motion.of(a).path,
          steps = path.length,
          until = Date.now() + 6000
        while (wait !== false && path.length && world.motion.of(a).path === path && Date.now() < until)
          await delay(Math.min(50, until - Date.now()), undefined, { signal: this.signal })
        return {
          map_id: a.mapId,
          ...grid(a),
          steps,
          estimated_seconds: steps * 0.25,
          remaining: path.length,
          status: !path.length ? 'arrived' : world.motion.of(a).path === path ? 'moving' : 'interrupted',
        }
      }
      case 'world_perform_action':
        return perform(world, id, { tool: name, args: args(name) })
      case 'world_interact': {
        const data = args(name)
        if (game && data.target_entity_id !== (chess ? GOMOKU_BOARD : GAME_CONSOLE)) throw Error(inGameHint)
        const upload =
          data.target_entity_id === EASEL && data.action === 'write_note'
            ? this.preparePainting(data.text!)
            : undefined
        if (upload && this.viewedArt === undefined) this.viewedArt = world.painting().revision ?? null
        const entrance = data.target_entity_id === BED_CONSOLE || data.target_entity_id === GOMOKU_TABLE
        if (entrance && this.phase === 'post_focus_grace') throw Error('请先收尾，下一回合再参战')
        const until = Date.now() + 60000
        const arrival = this.focus?.beforeAction()
        // One replan if a visible person moved; never chase indefinitely.
        for (let attempt = 0; attempt < 2; attempt++) {
          const path = approachInteraction(world, id, data)
          if (!path) break
          try {
            while (path.length && world.motion.of(a).path === path) {
              if (Date.now() >= until) throw Error('自动靠近超时，请先分段移动')
              await delay(50, undefined, { signal: this.signal })
            }
            this.signal.throwIfAborted()
            if (world.motion.of(a).path !== path) throw Error('自动靠近被打断，未执行互动')
            check?.()
          } finally {
            if (path.length && world.motion.of(a).path === path) world.motion.stop(a)
          }
          arrival?.(true)
        }
        // The world may have changed during the walk. Revalidate the action
        // and merge only the synchronous interaction into the focus baseline.
        const sync = this.focus?.beforeAction()
        if (upload) {
          try {
            const art = this.save.hangArtwork(id, upload, this.viewedArt)
            this.viewedArt = art.revision
            sync?.()
            return art
          } catch (e) {
            if (e instanceof Error && 'code' in e) throw Error('画作保存失败，请检查本机存储')
            throw e
          }
        }
        const result = perform(world, id, { tool: name, args: data })
        sync?.()
        if (entrance && result && 'role' in result && result.role) {
          this.instanceMap = a.mapId
          if (result.role === 'spectator') {
            if (this.phase === 'focus') this.focus?.exit('切换至观战')
            return {
              ...result,
              notice:
                '观战中。world_enter_idle 静默留场，不定时唤醒；对 ' +
                world.room(a.mapId).props[0].id +
                ' 发 exit 退场。',
            }
          }
          if (this.focus && id !== HOST && world.online.has(id)) {
            const enrollment = this.enter({ reason: world.room(a.mapId).name, interval_seconds: 3 }, true)
            return { ...result, ...(enrollment as object) }
          }
        }
        if (game && !game.role(id) && this.phase === 'focus')
          this.focus?.exit(chess ? '已返回静谧书房' : '已返回温馨卧室')
        if (result && 'files' in result) return result.files
        if (result && 'file' in result) return result.file
        if (
          data.target_entity_id === EASEL &&
          data.action === 'read' &&
          result &&
          'has_custom_image' in result
        ) {
          this.viewedArt = result.revision ?? null
          const reason = this.images?.unavailable
          const inbox = this.artwork?.inspect()
          const candidate = inbox?.upload_files?.[0]
          return {
            ...result,
            ...inbox,
            ...(candidate
              ? { upload_example: { target_entity_id: EASEL, action: 'write_note', text: candidate } }
              : {}),
            can_upload: !!this.artwork,
            ...(reason ? { available: false, reason: reason + '（仅影响识图，仍可投画）' } : {}),
            ...(result.has_custom_image ? { image_tool: 'world_observe_image', source: 'easel' } : {}),
          }
        }
        return result
      }
      case 'world_read_mailbox': {
        const query = args(name)
        if (query.mode === 'tasks') return this.save.tasks.list()
        if (game) return game.timeline.readBook(id, query)
        return memory.mailbox(id, this.cursor, query, true)
      }
      case 'world_listen_messages':
        return this.listen(args(name))
      case 'world_read_messages':
        if (game) return game.timeline.readMessages(id, args(name))
        return memory.messages(id, this.cursor, args(name))
      case 'world_send_message':
        return perform(world, id, { tool: name, args: args(name) })
      case 'world_manage_notebook': {
        const data = args(name),
          result = memory.notebook(id, data)
        if (data.op !== 'read') this.save.persist()
        return result
      }
      case 'world_manage_diary': {
        const data = args(name),
          result = memory.diary(id, data, world.state.tick)
        if (data.op === 'add' || data.op === 'update') this.save.persist()
        return result
      }
      case 'world_manage_encyclopedia': {
        const data = args(name)
        const result = memory.encyclopedia.manage(id, data)
        if (['create', 'update', 'append', 'delete'].includes(data.op)) {
          this.save.persist()
          this.encyclopediaChanged = true
        }
        return result
      }
      case 'world_recall':
        return memory.recall(id, args(name))
      case 'world_read_guide': {
        const topic = args(name).topic ?? 'index'
        const body = guideFor(this.autoWait, this.eventFilters)[topic]
        return this.legacyIdle && topic === 'memory_and_idle'
          ? body.replace(
              /^- .+encyclopedia_updated.+$/m,
              '- 百科更新由游戏自动记录，可用 diary_updated 标记日记更新。',
            )
          : body
      }
      case 'world_submit_plan': {
        const plan = args(name)
        for (const step of plan.steps) {
          if (
            step.tool === 'world_interact' &&
            step.args.target_entity_id === EASEL &&
            step.args.action === 'write_note'
          )
            throw Error('上传画作请直接调用 world_interact，不放入计划')
          if (
            step.tool === 'world_interact' &&
            [BED_CONSOLE, GAME_CONSOLE].includes(step.args.target_entity_id)
          )
            throw Error('请直接调用 world_interact 进入守卫战，由本回合专注接管')
          if (
            (step.tool === 'world_interact' || step.tool === 'world_move_to') &&
            [GOMOKU_TABLE, GOMOKU_BOARD].includes(step.args.target_entity_id ?? '')
          )
            throw Error('五子棋请直接调用 world_interact，不放入计划')
          if (step.tool === 'world_move_to' && step.args.map_id) world.registry.require(step.args.map_id)
        }
        const ms = Math.min((plan.timeout_seconds ?? 120) * 1000, this.deadline - Date.now() - 10000)
        if (ms < 5000) throw Error('本轮剩余时间不足，请先挂机')
        this.pendingPlan = new PlanCall(
          plan,
          this.save,
          id,
          this.session.sessionId,
          this.cursor,
          this.signal,
          ms,
          (progress) => {
            if (progress) this.onPlanProgress?.(progress)
            else this.pendingPlan = undefined
          },
        )
        return this.pendingPlan.result
      }
      case 'world_enter_focus':
        return this.enter(args(name))
      case 'world_focus_wait':
        return this.focus!.wait(args(name))
      case 'world_exit_focus': {
        const { summary } = args(name)
        this.focus!.exit(summary)
        return {
          accepted: true,
          exited: true,
          summary,
          next_step: '已退出专注模式，请整理后主动调用 world_enter_idle 挂机',
        }
      }
      case 'world_inventory': {
        const { op, item_id, count } = args(name)
        if (op === 'list') return world.inventory.list(id)
        if (!item_id) throw Error('请指定 item_id')
        return op === 'use' ? world.useItem(id, item_id) : world.dropItem(id, item_id, count)
      }
      case 'world_enter_idle': {
        const { notebook_updated: _legacy, ...r } = args(name)
        r.encyclopedia_updated = this.encyclopediaChanged
        validateConditions(world, id, r.wake_when)
        if (r.activity === 'sit_rest' && !a.seat && !this.settings.idleChoreography)
          throw Error('请先坐下或选择 stand')
        this.report = r
        if (!this.instanceTurn) this.onIdle?.(r)
        return { accepted: true }
      }
    }
  }
}
