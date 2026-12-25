import { ActionError } from './actionError'
import { WorldRegistry } from './world/registry'
import { InventoryStore, quantity } from './world/inventory'
import { FurnitureSupplies } from './world/supplies'
import { SharedFolder } from './world/folder'
import { COMPUTER, EASEL, defaultPaintingTitle, type Artwork, type Painting } from '../shared/furniture'
import { fishItemId } from '../assets/items'
import { host, spawns } from '../assets/home'
import { fish, replies, weatherDetails, switchedOff, readings } from '../assets/text'
import {
  HOST,
  isContact,
  isInstance,
  weatherNames,
  type Actor,
  type Channel,
  type Command,
  type Point,
  type Position,
  type Prop,
  type Result,
  type Snapshot,
  type SpriteState,
  type State,
  type Target,
  type Template,
  type Weather,
} from '../shared/model'
import { closest, distance, edge, grid, floor, propReach, personReach } from './world/path'
import { Movement } from './world/motion'
import { IdleChoreographer } from './world/idle'
import { WeatherClock } from './world/weather'
import { MiniGameRegistry, type MiniGameDefinition } from './minigames'
import { pond } from './minigames/fishing'
import { ARENA, arena, BED_CONSOLE, GAME_CONSOLE, inGameHint } from '../shared/defense'
import { roleChoices, StarDefenseInstance } from './minigames/defense'
import { GOMOKU, GOMOKU_TABLE, GOMOKU_BOARD, gomokuRoom } from '../shared/gomoku'
import { Gomoku, gomokuChoices } from './minigames/gomoku'
import { Chronicle } from './chronicle'
import { audienceKey, resolveAudience, type ChatScope } from '../shared/chat'

function sample(list: string[]) {
  return list[Math.floor(Math.random() * list.length)]
}
export function createWorld(cast: Template[], weather: Weather, registry = new WorldRegistry()) {
  const { rooms } = registry
  const actors: Actor[] = [{ ...host, ...rooms.living_room.entry, mapId: 'living_room', facing: 'down' }]
  for (const { id, name, hair, clothes, accent, skinId, spawn } of cast) {
    registry.require(spawn)
    const p = spawns[id]?.mapId === spawn ? spawns[id] : rooms[spawn].entry
    actors.push({
      id,
      name,
      hair,
      clothes,
      accent,
      skinId,
      mapId: spawn,
      facing: 'down',
      ...closest(
        spawn,
        p,
        actors.filter((a) => a.mapId === spawn),
        rooms,
      ),
    })
  }
  const state: State = { actors, weather, objects: {}, tick: 0, eventSeq: 0, msgSeq: 0 }
  const game = new WorldCore(state, registry)
  game.log.add(actors[0], 'start', actors.map((a) => a.name).join('、') + ' 入住了星屿小屋')
  return game
}
type Effect = {
  chat?: boolean
  until: number
  bubble?: string
  reaction?: SpriteState['reaction']
  visible?: string[]
}
export class WorldCore {
  readonly games = new MiniGameRegistry()
  defense?: StarDefenseInstance
  gomoku?: Gomoku
  instance(id: string) {
    return this.gomoku?.role(id) ? this.gomoku : this.defense?.role(id) ? this.defense : undefined
  }
  entrance(id: string) {
    if (id === BED_CONSOLE) return { roles: roleChoices(this.defense) }
    if (id === GOMOKU_TABLE) return { roles: gomokuChoices(this.gomoku) }
    return {}
  }
  readonly inventory: InventoryStore
  readonly supplies: FurnitureSupplies
  readonly folder = new SharedFolder()
  readonly climate = new WeatherClock()
  paused = false
  readonly online = new Set<string>()
  readonly log: Chronicle
  // A successful object interaction may be purely visual and have no journal entry.
  onObjectUse?: (actorId: string, objectId: string) => void
  readonly motion: Movement
  readonly idle = new IdleChoreographer(this)
  private effects = new Map<string, Effect>()
  private banner?: Effect
  private fishing = pond
  get rooms() {
    return this.registry.rooms
  }
  room(id: string) {
    return id === GOMOKU ? gomokuRoom : id === ARENA ? arena : this.rooms[id]
  }
  resident(a: Actor) {
    return this.instance(a.id)?.resident(a) ?? a
  }
  constructor(
    readonly state: State,
    readonly registry = new WorldRegistry(),
  ) {
    this.games.register(pond)
    this.log = new Chronicle(state, this.rooms)
    this.motion = new Movement(state, this.log, { ...this.rooms, [ARENA]: arena, [GOMOKU]: gomokuRoom })
    if (state.actors.some((a) => a.id === GAME_CONSOLE)) throw Error('住户 ID 与战术控制台冲突')
    delete state.objects[GAME_CONSOLE]
    if (state.actors.some((a) => a.id === GOMOKU_BOARD)) throw Error('住户 ID 与棋盘冲突')
    delete state.objects[GOMOKU_BOARD]
    for (const room of Object.values(this.rooms))
      for (const p of room.props) {
        if (state.actors.some((a) => a.id === p.id))
          throw Error('物品与住户 ID 冲突，请停用对应资源包：' + p.id)
        const value = (state.objects[p.id] ??= {})
        if (p.actions.includes('toggle')) value.on ??= true
        if (p.actions.includes('write_note') && p.id !== COMPUTER && p.id !== EASEL) value.notes ??= []
        if (p.seats) value.seats = {}
      }
    this.inventory = new InventoryStore(
      registry.itemRegistry,
      state.actors.map((a) => a.id),
    )
    this.supplies = new FurnitureSupplies(state, this.rooms, registry.itemRegistry, this.inventory)
    let recovered = false,
      missing = false
    const stranded = new Set(state.actors.filter((a) => a.mapId.startsWith('inst_')).map((a) => a.id))
    for (const a of state.actors) {
      if (a.following && stranded.has(a.following)) delete a.following
      if (stranded.has(a.id)) {
        delete a.following
        delete a.seat
        a.mapId = a.mapId === GOMOKU ? 'study_room' : 'bedroom'
        Object.assign(
          a,
          closest(
            a.mapId,
            this.rooms[a.mapId].entry,
            state.actors.filter((b) => b !== a && b.mapId === a.mapId),
            this.rooms,
          ),
        )
        recovered = true
      }
      const room = registry.hasRoom(a.mapId) ? this.rooms[a.mapId] : undefined
      const seats = room?.props.find((p) => p.id === a.seat)?.seats
      // Preserve the original left/right seat when loading the old tree-side bench.
      if (a.seat === 'obj_yard_bench' && a.y === 10 && (a.x === 3 || a.x === 4)) {
        const moved = seats?.[a.x - 3]
        if (moved) Object.assign(a, { x: moved.x, y: moved.y })
      }
      const seat = seats?.find((q) => q.x === a.x && q.y === a.y)
      const key = a.x + ',' + a.y
      if (seat && a.seat && !Object.values(state.objects[a.seat].seats!).includes(key)) {
        state.objects[a.seat].seats![a.id] = key
      } else if (!room || a.seat || !floor(a.mapId, grid(a), this.rooms)) {
        delete a.seat
        // A new piece of furniture may cover a formerly walkable cell.
        // Keep the resident in the same room unless the room itself disappeared.
        const origin = room ? grid(a) : this.rooms.living_room.entry
        if (!room) {
          a.mapId = 'living_room'
          missing = true
        }
        Object.assign(
          a,
          closest(
            a.mapId,
            origin,
            state.actors.filter((b) => b !== a && b.mapId === a.mapId),
            this.rooms,
          ),
        )
        recovered = true
      }
    }
    for (const a of state.actors) {
      if (
        a.following &&
        !state.actors.some(
          (b) => b.id === a.following && !b.seat && !a.seat && b.mapId === a.mapId && !b.following,
        )
      )
        delete a.following
    }
    for (const a of state.actors) {
      const members = state.actors.filter((b) => b.following === a.id).map((b) => b.id)
      a.partners = members.length
        ? [...new Set([...(a.partners ?? []).filter((id) => members.includes(id)), ...members])]
        : undefined
      a.partner = a.partners?.[0]
    }
    if (recovered)
      this.banner = {
        bubble: missing ? '原区域不可用，相关住户已回到客厅' : '原位置不可用，相关住户已移至空地',
        until: state.tick + 140,
      }
  }
  actor(id: string) {
    const a = this.state.actors.find((b) => b.id === id)
    if (!a) throw Error('没有找到这位伙伴')
    return a
  }
  tick() {
    if (this.paused) return
    this.state.tick++
    this.supplies.refill()
    const emptyHome = (this.defense || this.gomoku) && this.state.actors.every((a) => isInstance(a.mapId))
    const weather = emptyHome ? undefined : this.climate.tick(this.state.weather)
    if (weather) {
      this.state.weather = weather
      const text =
        (weather === 'night_clear' ? '夜幕降临，天空变为' : '天色缓缓变化，变为') + weatherNames[weather]
      this.log.add(this.resident(this.actor(HOST)), 'weather', text, undefined, { weather, automatic: true })
      this.banner = { bubble: text, until: this.state.tick + 90 }
    }
    this.games.expire(HOST, this.state.tick, this.state.weather)
    this.motion.tick(this.defense || this.gomoku ? (a) => (isInstance(a.mapId) ? 0 : undefined) : undefined)
    this.defense?.battle.tick()
    for (const [id, e] of this.effects) if (e.until <= this.state.tick) this.effects.delete(id)
    if (this.banner && this.banner.until <= this.state.tick) this.banner = undefined
  }
  private effect(a: Actor, fields: Omit<Effect, 'until'>, ticks = 104) {
    this.effects.set(a.id, { ...fields, until: this.state.tick + ticks })
  }
  nearby(a: Actor): Target[] {
    if (isInstance(a.mapId)) {
      const { id, name, actions, labels } = this.room(a.mapId).props[0]
      return [{ id, name, actions, labels }]
    }
    const targets: (Target & { dist: number })[] = []
    for (const p of this.rooms[a.mapId].props) {
      const dist = edge(a, p)
      if (dist <= propReach && p.actions.length)
        targets.push({
          id: p.id,
          name: p.name,
          actions:
            a.seat === p.id
              ? ['stand_up', ...p.actions.filter((k) => k === 'place_item' || k === 'take_item')]
              : p.actions,
          ...this.supplies.offer(p),
          ...this.entrance(p.id),
          labels: p.labels,
          placeholder: p.placeholder,
          dist,
        })
    }
    for (const b of this.state.actors) {
      if (b === a || b.mapId !== a.mapId) continue
      const dist = distance(a, b)
      if (dist <= personReach || a.partners?.includes(b.id) || b.id === a.following)
        targets.push({
          id: b.id,
          name: b.name,
          actions: [
            'talk',
            'poke',
            a.partners?.includes(b.id) || b.id === a.following ? 'release_hands' : 'hold_hands',
            ...(dist <= personReach ? ['give_item' as const] : []),
          ],
          dist,
        })
    }
    // Keep the lamp, guide and computer selectable above the newly interactive desk.
    return targets.sort(
      (a, b) => a.dist - b.dist || Number(a.id === 'obj_study_desk') - Number(b.id === 'obj_study_desk'),
    )
  }
  private release(a: Actor, target?: string, automatic = false) {
    const leader = a.following ? this.actor(a.following) : a
    const ids = leader.partners ?? []
    const removing = a !== leader ? [a.id] : target ? [target] : ids
    for (const id of removing) {
      const member = this.actor(id)
      delete member.following
      this.motion.stop(member)
      const b = a === leader ? member : leader
      this.log.add(
        a,
        'release_hands',
        a.name + ' 松开了' + b.name + '的手',
        b.id,
        automatic ? { automatic } : undefined,
      )
    }
    const rest = ids.filter((id) => !removing.includes(id))
    leader.partners = rest.length ? rest : undefined
    leader.partner = rest[0]
    if (removing.length) for (const id of rest) this.motion.of(this.actor(id)).trail = []
  }
  // Seat ownership is shared by explicit interactions and silent idle poses.
  occupy(a: Actor, prop: Prop, seat: NonNullable<Prop['seats']>[number]) {
    this.motion.stop(a)
    this.state.objects[prop.id].seats![a.id] = seat.x + ',' + seat.y
    Object.assign(a, seat, {
      seat: prop.id,
      facing: seat.facing ?? (prop.kind === 'chair' ? 'up' : 'down'),
    })
  }
  vacate(a: Actor, p: Point) {
    delete this.state.objects[a.seat!].seats![a.id]
    delete a.seat
    Object.assign(a, p)
  }
  private stand(a: Actor) {
    if (!a.seat) return
    const id = a.seat
    const p = closest(
      a.mapId,
      a,
      this.state.actors.filter((b) => b.mapId === a.mapId),
      this.rooms,
    )
    this.vacate(a, p)
    this.log.add(a, 'stand_up', a.name + ' 站了起来', id)
  }
  private teleport(a: Actor, to: Position) {
    if (isInstance(a.mapId) || isInstance(to.mapId)) throw Error(inGameHint)
    this.registry.require(to.mapId)
    this.idle.cancel(a.id)
    this.stand(a)
    this.release(a)
    this.motion.stop(a)
    const from = a.mapId
    const pos = closest(
      to.mapId,
      to,
      this.state.actors.filter((b) => b !== a && b.mapId === to.mapId),
      this.rooms,
    )
    Object.assign(a, pos, { mapId: to.mapId })
    this.log.add(a, 'teleport', a.name + ' 传送至' + this.rooms[a.mapId].name, a.mapId, { from })
  }
  speak(id: string, scope: ChatScope, text: string, targets?: string[], wake = false, expected?: string) {
    const actor = this.actor(id)
    const route = resolveAudience(
      actor,
      this.state.actors,
      scope,
      targets,
      (peer) => this.instance(peer)?.role(peer) === 'spectator',
    )
    if (expected !== undefined && expected !== audienceKey(actor.mapId, route))
      throw Error('收件人已变化，请确认后再发送')
    const seq = this.send(
      id,
      route.resolved_scope,
      text,
      route.resolved_scope === 'private' ? route.recipients : undefined,
      wake,
    )
    return { msg_seq: seq, ...route }
  }
  send(id: string, scope: Channel, text: string, target?: string | string[], wake = false) {
    const a = this.actor(id)
    // Resolve the entire private set before cancelling idle actions or emitting any fact.
    const targets =
      scope === 'private'
        ? [...new Set(Array.isArray(target) ? target : target ? [target] : [])].map((t) => this.actor(t))
        : []
    if (!text.trim() || text.length > 300 || targets.includes(a) || (scope === 'private' && !targets.length))
      throw Error('请检查收件人和发言内容')
    const instance = this.instance(id)
    if (instance) {
      if (scope === 'broadcast') throw Error(inGameHint)
      const message = instance.timeline.say(a, scope, text, targets)
      this.effect(a, { bubble: text, visible: message.visibleTo })
      return message.seq
    }
    if (targets.some((b) => isInstance(b.mapId))) throw Error('这位伙伴正在副本中')
    for (const b of targets) this.idle.cancel(b.id)
    this.log.send(a, scope, text, targets, wake)
    const seq = this.state.msgSeq
    const visible = this.log.messages.at(-1)!.visibleTo
    this.effect(a, { bubble: text, visible })
    if (scope === 'broadcast')
      this.banner = { chat: true, bubble: a.name + '：' + text, until: this.state.tick + 110 }
    if (targets.some((b) => b.id === HOST && a.mapId !== b.mapId))
      this.banner = { chat: true, bubble: a.name + ' · 私聊：' + text, until: this.state.tick + 136, visible }
    const b = targets.length === 1 ? targets[0] : undefined
    if (a.id === HOST && b && !this.online.has(b.id)) {
      const reply = sample(replies[b.id] ?? ['在呢！要不要一起去庭院走走？'])
      this.log.send(b, 'private', reply, [a])
      this.effect(b, { bubble: reply, reaction: 'happy', visible }, 136)
      if (a.mapId !== b.mapId)
        this.banner = {
          chat: true,
          bubble: b.name + ' · 私聊：' + reply,
          until: this.state.tick + 136,
          visible,
        }
    }
    return seq
  }
  private joinGomoku(a: Actor, text?: string) {
    if (this.instance(a.id)) throw Error(inGameHint)
    if (a.id === HOST && this.games.round(pond.id)) throw Error('请先结束钓鱼')
    this.idle.cancel(a.id)
    const instance = this.gomoku ?? new Gomoku(this.motion)
    const result = instance.join(a, text)
    this.effects.delete(a.id)
    if (!this.gomoku) {
      this.gomoku = instance
      this.log.add(instance.resident(a), 'minigame', a.name + ' 在静谧书房摆开了五子棋盘', GOMOKU_TABLE, {
        phase: 'enter',
      })
    }
    return result
  }
  private gomokuCommand(a: Actor, text?: string, version?: number) {
    const instance = this.gomoku!
    const result = instance.command(a, text, version)
    if (result.command === 'exit') {
      this.effects.delete(a.id)
      if (instance.empty) {
        this.gomoku = undefined
        this.log.add(
          a,
          'minigame',
          '五子棋已结束（' + instance.summary + '），全员已返回静谧书房',
          GOMOKU_TABLE,
          { phase: 'exit' },
        )
      }
    }
    return result
  }
  leaveInstance(id: string) {
    if (this.gomoku?.role(id)) this.gomokuCommand(this.actor(id), 'exit')
    else this.leaveDefense(id)
  }
  closeInstances() {
    for (const id of this.gomoku?.ids ?? []) this.leaveInstance(id)
    this.closeDefense()
  }
  private joinDefense(a: Actor, text?: string) {
    if (this.instance(a.id)) throw Error(inGameHint)
    if (a.id === HOST && this.games.round(pond.id)) throw Error('请先结束钓鱼')
    this.idle.cancel(a.id)
    const instance = this.defense ?? new StarDefenseInstance(this.motion)
    const result = instance.join(a, text)
    this.effects.delete(a.id)
    if (!this.defense) {
      this.defense = instance
      this.log.add(
        instance.resident(a),
        'minigame',
        a.name + ' 通过卧室游戏机启动了「星屿守卫战」',
        BED_CONSOLE,
        { phase: 'enter' },
      )
    }
    return result
  }
  private defenseCommand(a: Actor, text?: string) {
    const instance = this.defense!
    const result = instance.command(a, text)
    if (result.command === 'exit') {
      this.effects.delete(a.id)
      if (instance.empty) {
        this.defense = undefined
        this.log.add(
          a,
          'minigame',
          '「星屿守卫战」已结束（' + instance.battle.summary + '），全员已返回温馨卧室',
          BED_CONSOLE,
        )
      }
    }
    return result
  }
  leaveDefense(id: string) {
    if (this.defense?.role(id)) this.defenseCommand(this.actor(id), 'exit')
  }
  closeDefense() {
    for (const id of this.defense?.ids ?? []) this.leaveDefense(id)
  }
  private play(a: Actor, game: MiniGameDefinition): Result {
    const outcome =
      a.id === HOST
        ? this.games.finishUser(game, a.id, this.state.tick, this.state.weather)
        : this.games.playAgent(game, a.id, this.state.weather)
    const { summary, bubble, result } = game.present(outcome)
    if (game.id === pond.id) result.stored = false
    if (summary) {
      let stored: boolean | undefined
      if (outcome.item && game.id === pond.id) {
        result.item_id = fishItemId(outcome.item.id)
        stored = result.stored = this.inventory.add(a.id, result.item_id)
        if (!stored) result.notice = '背包已满，鱼获已放生留作图鉴纪念'
      }
      this.log.add(
        a,
        game.action,
        a.name + ' ' + summary + (stored === false ? '，背包已满，已放生' : ''),
        game.objectId,
        {
          stored,
          gameId: game.id,
          itemId: outcome.item?.id,
          first_discovery: outcome.first_discovery,
          weather: this.state.weather,
        },
      )
      this.effect(a, { bubble: result.notice ?? bubble, reaction: 'happy' })
    } else if (a.id !== HOST) this.effect(a, { bubble })
    return result
  }
  useItem(id: string, itemId: string) {
    const a = this.actor(id)
    const result = this.inventory.use(id, itemId)
    this.effect(a, { bubble: result.bubble, reaction: 'happy' })
    return result
  }
  dropItem(id: string, itemId: string, count = 1) {
    const remaining = this.inventory.remove(id, itemId, count)
    return { dropped: count, item_id: itemId, remaining }
  }
  painting(): Painting {
    const art = this.state.objects[EASEL].artwork
    return {
      title: art?.title ?? defaultPaintingTitle,
      caption: art?.caption ?? readings.study_easel[0],
      has_custom_image: !!art?.file,
      ...(art ? { revision: art.updatedAt } : {}),
      ...(art?.file ? { author: art.author ?? HOST } : {}),
    }
  }
  requireFurniture(target: typeof COMPUTER | typeof EASEL, id: string = HOST) {
    const a = this.actor(id)
    if (!this.nearby(a).some((p) => p.id === target)) throw Error('请先走近这件家具')
    return a
  }
  hangArtwork(art?: Artwork, id: string = HOST) {
    const a = this.requireFurniture(EASEL, id)
    this.state.objects[EASEL].artwork = art
    this.onObjectUse?.(a.id, EASEL)
    this.log.add(a, 'write_note', a.name + (art ? ' 更新了书房的画作' : ' 恢复了默认画作'), EASEL, {
      removed: !art,
    })
    return this.painting()
  }
  editDocument(name: string, expected: number | null, content?: string) {
    const a = this.requireFurniture(COMPUTER)
    if (content !== undefined) this.folder.save(name, content, a.id, expected)
    else {
      if (expected === null) throw Error('请先选择文件')
      this.folder.delete(name, expected)
    }
    this.log.add(
      a,
      'write_note',
      a.name + (content === undefined ? ' 删除了 ' : ' 保存了 ') + name,
      COMPUTER,
      { removed: content === undefined },
    )
    return this.folder.list()
  }
  interact(a: Actor, c: Extract<Command, { type: 'interact' }>): Result {
    const { action, target, text } = c
    if (a.mapId === GOMOKU) {
      if (target !== GOMOKU_BOARD || action !== 'minigame') throw Error(inGameHint)
      return this.gomokuCommand(a, text, c.turnRevision)
    }
    if (a.mapId === ARENA) {
      if (target !== GAME_CONSOLE || action !== 'minigame') throw Error(inGameHint)
      return this.defenseCommand(a, text)
    }
    const item = this.nearby(a).find((t) => t.id === target)
    if (!item?.actions.includes(action)) throw new ActionError('OUT_OF_RANGE', '请靠近后再试', true)
    if (target === GOMOKU_TABLE && action === 'minigame') return this.joinGomoku(a, text)
    if (target === BED_CONSOLE && action === 'minigame') return this.joinDefense(a, text)
    if (action === 'hold_hands' || action === 'poke') this.idle.cancel(target)
    const prop = this.rooms[a.mapId].props.find((o) => o.id === target)
    const game =
      action === 'minigame' && prop?.gameId === pond.id
        ? { ...pond, mapId: a.mapId, objectId: target }
        : this.games.find(target, action)
    if (game) {
      if (game.mapId !== a.mapId || a.following || a.seat)
        throw new ActionError('POSE_BLOCKED', '请先起身或松手')
      if (a.id !== HOST) return this.play(a, game)
      this.motion.stop(a)
      this.games.startUser(game, this.state.tick)
      this.fishing = game
      return { gameId: game.id, target }
    }
    const state = this.state.objects[target]
    const record = (verb: string) => {
      if (prop) this.onObjectUse?.(a.id, prop.id)
      this.log.add(a, action, a.name + ' ' + verb, target)
    }
    switch (action) {
      case 'give_item': {
        if (!c.item_id) throw Error('请选择礼物')
        const b = this.actor(target),
          count = quantity(c.count)
        if (b.id === a.id || b.mapId !== a.mapId || distance(a, b) > personReach)
          throw new ActionError('OUT_OF_RANGE', '请靠近同房伙伴再赠送', true)
        const remaining = this.inventory.give(a.id, b.id, c.item_id, count)
        this.idle.cancel(b.id)
        const label = this.registry.itemRegistry.get(c.item_id).name + (count > 1 ? ' ×' + count : '')
        this.log.add(a, action, a.name + ' 送给' + b.name + '一份礼物：' + label, b.id, {
          item_id: c.item_id,
          count,
        })
        this.effect(b, { bubble: '收到了' + label + '！', reaction: 'happy' }, 48)
        return {
          interaction_role: 'active',
          target,
          item_id: c.item_id,
          count,
          remaining,
          notice: '已送给' + b.name + '：' + label,
        }
      }
      case 'take_item':
      case 'place_item': {
        const count = quantity(c.count)
        let id = c.item_id
        if (action === 'take_item') id = this.supplies.take(a.id, prop!, id, count, c.slot)
        else {
          if (!id) throw Error('请选择要摆放的物品')
          this.supplies.place(a.id, prop!, id, count, c.slot)
        }
        const label = this.registry.itemRegistry.get(id).name + (count > 1 ? ' ×' + count : '')
        const taking = action === 'take_item'
        const storing = !!prop?.storageCapacity
        this.onObjectUse?.(a.id, target)
        this.log.add(
          a,
          action,
          a.name +
            (taking
              ? ' 从' + item.name + (storing ? '取出了' : '拿取了') + label
              : ' 将' + label + (storing ? '存入' + item.name : '摆在' + item.name + '上')),
          target,
          { item_id: id, count, ...(storing ? { storage: true } : {}) },
        )
        return {
          item_id: id,
          count,
          remaining: this.inventory.count(a.id, id),
          notice: (taking ? '已收入背包：' : storing ? '已存入冰箱：' : '已摆放：') + label,
        }
      }
      case 'stand_up':
        this.stand(a)
        break
      case 'sit': {
        if (a.seat) throw Error('请先起身')
        const leader = a.following ? this.actor(a.following) : a
        const group = [leader, ...(leader.partners ?? []).map((id) => this.actor(id))]
        if (group.some((m) => m.id === HOST) && this.games.round(pond.id))
          throw Error('用户正在钓鱼，请先松手')
        const seats = prop!
          .seats!.filter((q) => !Object.values(state.seats!).includes(q.x + ',' + q.y))
          .sort((u, v) => distance(a, u) - distance(a, v))
        if (seats.length < group.length)
          throw new ActionError(
            'SEAT_OCCUPIED',
            group.length === 1
              ? '座位已满'
              : '同行 ' + group.length + ' 人，只剩 ' + seats.length + ' 个座位，请先松手',
            true,
          )
        // Reserve all seats before touching any relationship or movement.
        this.release(leader, undefined, true)
        group.forEach((member, i) => this.occupy(member, prop!, seats[i]))
        this.log.add(a, 'sit', group.map((m) => m.name).join('、') + ' 坐在' + item.name + '上', target, {
          occupants: group.map((m) => m.id),
        })
        break
      }
      case 'inspect_fx': {
        const lines =
          (state.on === false ? switchedOff[target] : weatherDetails[target]?.[this.state.weather]) ??
          prop!.bubbles!
        const line = sample(lines)
        this.effect(a, { bubble: line })
        if (prop!.recordEvent) record((prop!.labels?.inspect_fx ?? '观察') + item.name + '：' + line)
        else this.onObjectUse?.(a.id, target)
        return { text: line }
      }
      case 'portal':
        this.teleport(a, prop!.portal!)
        a.facing = prop!.portal!.facing
        return { notice: '已到达' + this.rooms[a.mapId].name }
      case 'toggle':
        state.on = !state.on
        record((state.on ? '点亮了' : '熄灭了') + item.name)
        return { notice: item.name + (state.on ? '已点亮' : '已熄灭') }
      case 'read': {
        const file = target === COMPUTER && text !== undefined ? this.folder.read(text) : undefined
        record((target === EASEL ? '观赏了' : target === COMPUTER ? '打开了' : '阅读了') + item.name)
        this.effect(a, { reaction: 'reading' })
        if (target === COMPUTER) return file ? { file } : { files: this.folder.list() }
        if (target === EASEL) return this.painting()
        return {
          title: prop?.title ?? item.name,
          text: [sample(prop!.text!), ...(state.notes ?? [])].join('\n'),
        }
      }
      case 'write_note':
        if (target === EASEL) throw Error('请从画架上传图片')
        if (!text?.trim()) throw Error('请写下留言')
        if (target === COMPUTER) {
          const saved = this.folder.writeNote(text, a.id)
          record('保存了 ' + saved.filename)
          return { saved }
        }
        if (prop?.maxNotes && state.notes!.length >= prop.maxNotes) throw Error('留言已满')
        state.notes!.push('留言 #' + (state.notes!.length + 2) + '（' + a.name + '）：' + text)
        record('在' + item.name + '留言：' + text)
        return { notice: '便签已贴在' + item.name + '上' }
      case 'observe_fish': {
        const line = sample(fish)
        record('观察锦鲤：' + line)
        this.effect(a, { bubble: line })
        return { text: line }
      }
      case 'release_hands':
        this.release(a, target)
        break
      case 'hold_hands': {
        const b = this.actor(target)
        if (a.seat || a.following || b.seat || b.following || b.partner)
          throw new ActionError('POSE_BLOCKED', '请先起身或松手')
        // The initiator leads, including when a plan takes the user for a walk.
        if (b.id === HOST && this.games.round(pond.id)) throw Error('用户正在钓鱼')
        this.motion.stop(b)
        ;(a.partners ??= []).push(b.id)
        a.partner = a.partners[0]
        b.following = a.id
        record('牵起了' + b.name + '的手')
        if (b.id !== HOST && !this.online.has(b.id))
          this.effect(b, { bubble: '一起走吧！', reaction: 'happy' }, 50)
        break
      }
      case 'poke': {
        const b = this.actor(target)
        record('拍了拍' + b.name)
        if (b.id !== HOST && !this.online.has(b.id))
          this.effect(b, { bubble: '呀！你好呀～', reaction: 'surprised' }, 56)
        break
      }
      case 'talk':
        this.send(a.id, 'private', text ?? '你好！', target)
        break
    }
    return isContact(action) ? { interaction_role: 'active', target } : {}
  }
  execute(id: string, c: Command): Result {
    const a = this.actor(id)
    if (a.mapId === GOMOKU) {
      if (c.type === 'walk' && !c.x && !c.y) return {}
      if (c.type !== 'interact' && c.type !== 'say') throw Error(inGameHint)
    }
    if (a.mapId === ARENA) {
      if (c.type === 'walk' || c.type === 'goto' || c.type === 'approach') {
        return this.defense!.move(a, c)
      }
      if (c.type !== 'interact' && c.type !== 'say') throw Error(inGameHint)
    }
    if ((c.type === 'travel' || c.type === 'goto') && isInstance(c.mapId)) throw Error(inGameHint)
    if (c.type === 'goto') this.registry.require(c.mapId)
    if (id !== HOST && c.type !== 'interact') this.idle.cancel(id)
    // A deliberate movement takes back control. Key-up, focus loss and modal
    // changes also send walk(0,0) and must not break a walk in progress.
    if (
      id === HOST &&
      a.following &&
      ((c.type === 'walk' && (c.x || c.y)) || c.type === 'goto' || c.type === 'approach')
    )
      this.release(a)
    switch (c.type) {
      case 'release_all':
        this.release(a)
        break
      case 'walk':
        this.motion.walk(a, c)
        break
      case 'goto':
        this.motion.goto(a, c)
        break
      case 'approach': {
        const p = this.rooms[a.mapId].props.find((o) => o.id === c.target) ?? this.actor(c.target)
        if ('mapId' in p && p.mapId !== a.mapId) throw Error('伙伴已离开')
        const point =
          'w' in p
            ? {
                x: Math.min(Math.max(a.x, p.x), p.x + p.w - 1),
                y: Math.min(Math.max(a.y, p.y), p.y + p.h - 1),
              }
            : p
        this.motion.goto(a, { ...closest(a.mapId, point, [p], this.rooms), mapId: a.mapId })
        break
      }
      case 'speed':
        if (id !== HOST) throw Error('只有用户可调整移速')
        this.motion.hostSpeed = c.multiplier
        break
      case 'jump': {
        const m = this.motion.of(a)
        if (a.seat || m.jump) break
        m.jump = 10
        break
      }
      case 'interact':
        return this.interact(a, c)
      case 'inventory':
        if (c.op === 'use') return { notice: this.useItem(id, c.item_id).bubble }
        this.dropItem(id, c.item_id, c.count)
        return { notice: '已丢弃' + this.registry.itemRegistry.get(c.item_id).name }
      case 'say':
        return this.speak(
          id,
          c.scope ?? 'auto',
          c.text,
          c.target_ids ?? (c.target ? [c.target] : undefined),
          c.wake,
          c.expected,
        )
      case 'pond':
        if (id !== HOST) throw Error('仅限用户')
        {
          const spot = this.rooms[pond.mapId].props.find((p) => p.id === pond.objectId)!
          const to = closest(
            pond.mapId,
            { x: spot.x + Math.floor(spot.w / 2), y: spot.y + 1 },
            this.state.actors.filter((b) => b !== a && b.mapId === pond.mapId),
            this.rooms,
          )
          if (edge(to, spot) > 1.65) throw Error('池塘边暂时没有空位')
          this.teleport(a, { mapId: pond.mapId, ...to })
          a.facing =
            to.y < spot.y ? 'down' : to.y >= spot.y + spot.h ? 'up' : to.x < spot.x ? 'right' : 'left'
        }
        break
      case 'cancelFishing':
        if (id === HOST) this.games.cancel(pond.id)
        break
      case 'reel':
        if (id !== HOST || !this.games.round(pond.id)) return { caught: false }
        if (!this.nearby(a).some((p) => p.id === this.fishing.objectId)) {
          this.games.cancel(pond.id)
          throw Error('请先靠近池塘')
        }
        return this.play(a, this.fishing)
      case 'climate':
        this.climate.reset(c)
        break
      case 'weather':
        this.climate.reset()
        if (this.state.weather !== c.weather) {
          this.state.weather = c.weather
          this.log.add(a, 'weather', '天气变为' + weatherNames[c.weather], undefined, { weather: c.weather })
        }
        break
      case 'travel':
        this.teleport(a, { ...this.registry.require(c.mapId).entry, mapId: c.mapId })
        break
      case 'visit':
        this.teleport(a, this.actor(c.target))
        break
      case 'summon':
        this.teleport(this.actor(c.target), a)
        break
    }
    return {}
  }
  snapshot(id: string): Snapshot {
    const a = this.actor(id),
      mapId = a.mapId
    const { weather, actors, eventSeq, msgSeq } = this.state
    const lights: Record<string, boolean> = {}
    const temporary = isInstance(mapId)
    for (const p of this.room(mapId).props)
      if (p.actions.includes('toggle')) lights[p.id] = !!this.state.objects[p.id].on
    const goal = this.motion.of(a).path.at(-1)
    const round = this.games.round(pond.id)
    return {
      mapId,
      ...(mapId === ARENA ? { defense: this.defense!.view(id) } : {}),
      ...(mapId === GOMOKU ? { gomoku: this.gomoku!.view(id) } : {}),
      inventory: temporary ? [] : this.inventory.slots(id),
      ...(mapId === 'study_room' && this.state.objects[EASEL].artwork?.file
        ? { artworkVersion: this.state.objects[EASEL].artwork!.updatedAt }
        : {}),
      ...(mapId === 'study_room' ? { folderVersion: this.folder.revision } : {}),
      surfaces: temporary ? {} : this.supplies.visible(this.rooms[mapId]),
      hostSpeed: this.motion.hostSpeed,
      climate: temporary ? { weatherMode: 'manual', weatherMinutes: 0, secondsLeft: 0 } : this.climate.view(),
      pond: this.games.record(pond.id),
      biteTicks: round ? this.state.tick - round.activeAt : undefined,
      weather: temporary ? 'night_clear' : weather,
      lights,
      eventSeq,
      msgSeq,
      near: this.nearby(a),
      goal: goal?.mapId === mapId ? goal : undefined,
      roster: actors.map(({ id, name, mapId, skinId, hair, clothes, accent }) => ({
        id,
        name,
        mapId,
        skinId,
        hair,
        clothes,
        accent,
      })),
      chatBanner: !temporary && this.banner?.chat,
      banner:
        !temporary && (!this.banner?.visible || this.banner.visible.includes(id))
          ? this.banner?.bubble
          : undefined,
      actors: actors
        .filter((b) => b.mapId === mapId)
        .map((b) => {
          const m = this.motion.of(b),
            e: Effect | undefined = this.effects.get(b.id) ?? this.idle.effect(b.id)
          const show = !e?.visible || e.visible.includes(id)
          return {
            ...b,
            walking: m.walking,
            jump: m.jump,
            bubble: show ? e?.bubble : undefined,
            reaction: show ? e?.reaction : undefined,
          }
        }),
    }
  }
}
