import type { Entry } from '../shared/model'
import type { TaskList, WorldTask } from '../shared/tasks'
import { COMPUTER, EASEL } from '../shared/furniture'
import { BED_CONSOLE } from '../shared/defense'
import { pond } from './minigames/fishing'

type Step = (event: Entry) => boolean
export type TaskDefinition = Pick<WorldTask, 'task_id' | 'title' | 'description'> & {
  steps: readonly Step[]
}
const drink: Step = (e) => e.payload.item_id === 'item_latte' || e.payload.item_id === 'item_cocoa'

// Append new definitions with stable ids. Each successful fact can only
// advance a single step of the task that was active at emission time.
export const homeStory: readonly TaskDefinition[] = [
  {
    task_id: 'home_hello',
    title: '小屋的第一声招呼',
    description: '在家园里说句话，或轻轻拍拍身边的伙伴。',
    steps: [(e) => e.type === 'message' || e.type === 'poke'],
  },
  {
    task_id: 'home_drinks',
    title: '趁热喝一杯',
    description: '先从餐厨的咖啡角取一杯拿铁或热可可，再把饮品摆出来或送给伙伴。',
    steps: [
      (e) => e.type === 'take_item' && e.target === 'obj_kitchen_coffee' && drink(e),
      (e) => drink(e) && (e.type === 'give_item' || (e.type === 'place_item' && e.payload.storage !== true)),
    ],
  },
  {
    task_id: 'home_study',
    title: '书房的小秘密',
    description: '去静谧书房打开小电脑，或在画架前欣赏一幅画。',
    steps: [
      (e) =>
        (e.target === COMPUTER || e.target === EASEL) &&
        (e.type === 'read' || (e.type === 'write_note' && !e.payload.removed)),
    ],
  },
  {
    task_id: 'home_pond',
    title: '浮漂动了',
    description: '到阳光庭院的池塘边，钓起一件鱼获。',
    steps: [
      (e) =>
        e.type === 'fish' && e.target === pond.objectId && e.payload.gameId === pond.id && !!e.payload.itemId,
    ],
  },
  {
    task_id: 'home_defense',
    title: '今夜一起守星屿',
    description: '从卧室游戏机开启一局《星屿守卫战》，参战或观战都可以。',
    steps: [(e) => e.type === 'minigame' && e.target === BED_CONSOLE && e.payload.phase === 'enter'],
  },
]

export class TaskRegistry {
  private records = new Map<string, WorldTask>()
  private active?: WorldTask
  private definitions = new Map<string, TaskDefinition>()
  readonly dirty = new Set<WorldTask>()
  revision = 0

  constructor(
    restored: WorldTask[],
    private notify: (task: WorldTask) => void,
    private chain = homeStory,
  ) {
    for (const def of chain) {
      if (!def.steps.length || this.definitions.has(def.task_id)) throw Error('主线任务重复或缺少步骤')
      this.definitions.set(def.task_id, def)
    }
    for (const task of restored) {
      this.records.set(task.task_id, task)
      if (task.status === 'ongoing') this.active = task
    }
    this.issueNext()
  }
  private issueNext() {
    if (this.active) return
    const index = this.chain.findIndex((d) => !this.records.has(d.task_id))
    if (index < 0) return
    const { task_id, title, description, steps } = this.chain[index]
    const task: WorldTask = {
      task_id,
      title,
      description,
      status: 'ongoing',
      progress: { current: 0, total: steps.length },
      created_at: Date.now(),
      completed_at: null,
      order_index: index + 1,
    }
    this.records.set(task_id, task)
    this.active = task
    this.revision++
    this.dirty.add(task)
    this.notify(task)
  }
  observe(event: Entry) {
    const task = this.active
    if (!task || event.mapId.startsWith('inst_')) return
    const step = this.definitions.get(task.task_id)?.steps[task.progress.current]
    if (!step?.(event)) return
    this.revision++
    this.dirty.add(task)
    if (++task.progress.current < task.progress.total) return
    task.status = 'done'
    task.completed_at = Math.max(task.created_at, Date.now())
    this.active = undefined
    this.notify(task)
    this.issueNext()
  }
  list(): TaskList {
    const result: TaskList = { ongoing: [], done: [] }
    for (const task of this.records.values()) result[task.status].push(structuredClone(task))
    return result
  }
}
