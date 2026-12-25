import { rooms as base } from '../assets/home'
import { isInstance } from '../shared/constants'
import { MailboxDispatcher } from './mailbox'
import { isTaskEvent, type Actor, type Channel, type Entry, type Message, type State } from '../shared/model'
import type { WorldTask } from '../shared/tasks'

export class Chronicle {
  readonly mailbox = new MailboxDispatcher()
  // Optional, transient observer at emission time. No transport state on saved entries.
  onEntry?: (entry: Entry) => void
  onFact?: (entry: Entry) => void
  // Unflushed rows only; historical queries belong to storage.
  entries: Entry[] = []
  messages: Message[] = []
  constructor(
    private state: State,
    private rooms = base,
  ) {}
  task(task: WorldTask) {
    // The task board announces public milestones, never the actor, location
    // or payload of the interaction that advanced them.
    const board = { id: '@home', mapId: 'living_room', ...this.rooms.living_room.entry }
    const done = task.status === 'done'
    this.add(
      board,
      done ? 'task_completed' : 'task_created',
      (done ? '完成主线：' : '接到主线：') + task.title,
      task.task_id,
      { status: task.status },
    )
  }
  add(
    a: Pick<Actor, 'id' | 'mapId' | 'x' | 'y'>,
    type: Entry['type'],
    summary: string,
    target?: string,
    data: Record<string, unknown> = {},
  ) {
    this.entries.push({
      seq: ++this.state.eventSeq,
      type,
      actor: a.id,
      mapId: a.mapId,
      target,
      summary,
      payload: { x: a.x, y: a.y, ...data },
      at: Date.now(),
    })
    const entry = this.entries.at(-1)!
    const message = type === 'message' ? this.messages.at(-1) : undefined
    this.mailbox.dispatch(this.state.actors, entry, message)
    if (isTaskEvent(type)) return
    this.onFact?.(entry)
    // Speech already has a visibility-filtered message stream and wake route.
    if (type !== 'message') this.onEntry?.(entry)
  }
  speech(actorId: string, mapId: string, scope: unknown) {
    const name = this.state.actors.find((a) => a.id === actorId)?.name ?? actorId
    const action = scope === 'private' ? '发送了私信' : scope === 'broadcast' ? '发布了全屋广播' : '发言'
    return name + '在' + (this.rooms[mapId]?.name ?? mapId) + action
  }
  send(a: Actor, scope: Channel, content: string, targets: Actor[], wake = false) {
    const audience = this.state.actors.filter(
      (b) =>
        !isInstance(b.mapId) &&
        (scope === 'broadcast' || (scope === 'area' ? a.mapId === b.mapId : b === a || targets.includes(b))),
    )
    const visibleTo = audience.map((b) => b.id).sort()
    const conversationId = [scope, scope === 'area' ? a.mapId : '', ...visibleTo].join(':')
    const seq = ++this.state.msgSeq
    this.messages.push({
      seq,
      conversationId,
      scope,
      visibleTo,
      sender: a.id,
      content,
      mapId: a.mapId,
      at: Date.now(),
    })
    this.add(
      a,
      'message',
      this.speech(a.id, a.mapId, scope),
      targets.length === 1 ? targets[0].id : undefined,
      { scope, msgSeq: seq, wake },
    )
  }
}
