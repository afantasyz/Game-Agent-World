import { useEffect, useState } from 'react'
import { CircleCheck, Flag } from 'lucide-react'
import type { TaskList } from '../../shared/tasks'
import { message } from '../errors'

export function TaskCards({ tasks }: { tasks: TaskList }) {
  return (
    <div className="task-list">
      <h3>进行中</h3>
      {tasks.ongoing.map((t) => (
        <article key={t.task_id}>
          <div className="line">
            <Flag />
            <strong className="grow">{t.title}</strong>
            <span>
              {t.progress.current} / {t.progress.total}
            </span>
          </div>
          <p>{t.description}</p>
        </article>
      ))}
      {!tasks.ongoing.length && <p>家园主线已全部完成。</p>}
      <h3>已完成 · {tasks.done.length}</h3>
      {tasks.done.map((t) => (
        <details key={t.task_id}>
          <summary>
            <CircleCheck />
            {t.title}
            {t.completed_at !== null && <time>{new Date(t.completed_at).toLocaleDateString()}</time>}
          </summary>
          <p>{t.description}</p>
        </details>
      ))}
    </div>
  )
}

// Fetch only while either task tab is open; never attach the list to 20 Hz frames.
export function Tasks({ revision }: { revision: number }) {
  const [tasks, show] = useState<TaskList>()
  const [error, report] = useState('')
  useEffect(() => {
    let live = true
    window.agentWorld
      .tasks()
      .then((result) => {
        if (!live) return
        show(result)
        report('')
      })
      .catch((e) => {
        if (live) report(message(e))
      })
    return () => {
      live = false
    }
  }, [revision])
  return error ? <p role="alert">{error}</p> : tasks ? <TaskCards tasks={tasks} /> : <p>读取中…</p>
}
