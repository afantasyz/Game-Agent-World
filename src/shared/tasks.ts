// Home-wide public objectives. No participant, message, file or battle data.
export type WorldTask = {
  task_id: string
  title: string
  description: string
  status: 'ongoing' | 'done'
  progress: { current: number; total: number }
  created_at: number
  completed_at: number | null
  order_index: number
}
export type TaskList = { ongoing: WorldTask[]; done: WorldTask[] }
