import { InventoryView } from './Inventory'
import { Tasks } from './Tasks'
import { useEffect, useState } from 'react'
import { Pause, Play, MessagesSquare, Radio, RefreshCcw } from 'lucide-react'
import type {
  Approval,
  AgentView,
  Control,
  Inspector,
  WatchView,
  EncyclopediaQuery,
} from '../../shared/agents'
import { eventGroups, weatherNames, type Snapshot } from '../../shared/model'
import { itemInfo, roomInfo, rooms } from '../game/catalog'
import { isInstance } from '../../shared/constants'
import { GOMOKU } from '../../shared/gomoku'
import { Dialog, Logs } from './Commands'
import { message } from '../errors'
import './agents.css'

function waitLabel(v: AgentView, mapId: string) {
  const turn = mapId === GOMOKU ? '等对手落子' : '等我方回合'
  if (v.autoWait) return v.autoWait.battle ? turn : '等回复'
  if (v.focus?.waiting) return v.focus.turn_driven ? turn : '等变化'
}

function focusText(v: AgentView, mapId: string) {
  const f = v.focus
  if (!f) return ''
  const time = (n: number) =>
    String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
  return (
    '🎯 专注中 · ' +
    (waitLabel(v, mapId) ?? '思考中') +
    ' · 已投递 ' +
    f.frame +
    ' 次 · ' +
    time(f.elapsed_seconds) +
    '/' +
    time(f.max_minutes * 60) +
    (f.turn_driven ? ' · 新回合唤醒 · ' : ' · 间隔 ' + f.interval_seconds + 's · ') +
    f.reason
  )
}
const states = {
  focus: '专注中',
  approval: '待审批',
  listening: '监听中',
  executing_plan: '计划中',
  offline: '离线',
  idle: '挂机',
  error: '连接异常',
  waking: '连接中',
  thinking: '思考中',
  tool: '使用工具',
  paused: '已暂停',
}
type Props = { s: Snapshot; flash: (text: string) => void }
function clock(v: AgentView) {
  if (!v.dueAt) return ''
  const seconds = Math.max(0, Math.ceil((v.dueAt - Date.now()) / 1000))
  return (
    ' · ' +
    (v.timerKind ?? '⏱') +
    ' ' +
    Math.floor(seconds / 60) +
    ':' +
    String(seconds % 60).padStart(2, '0')
  )
}
function state(v: AgentView, mapId: string) {
  if (v.state === 'approval') return '⚠ 待审批'
  const waiting = v.focus ? undefined : waitLabel(v, mapId)
  if (!v.fused) return waiting ?? states[v.state]
  const prefix = waiting ? waiting + ' · ' : ''
  if (!v.fusedUntil) return prefix + '互聊熔断'
  const seconds = Math.max(0, Math.ceil((v.fusedUntil - Date.now()) / 1000))
  return prefix + `熔断 · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} 后自动恢复`
}
function Waiting({ watch, s }: { watch: WatchView; s: Snapshot }) {
  const name = (id: string) => s.roster.find((a) => a.id === id)?.name ?? id
  const labels = watch.wake_when.map((c) => {
    switch (c.type) {
      case 'weather_changed':
        return '转为' + weatherNames[c.target_weather]
      case 'actor_enter_area':
        return name(c.actor_id) + '进房'
      case 'actor_leave_area':
        return name(c.actor_id) + '离房'
      case 'message_match':
        return (
          (c.sender_id ? name(c.sender_id) : '消息') + (c.keywords ? '：' + c.keywords.join(' / ') : '发言')
        )
      case 'item_restocked': {
        const source = c.prop_id
          ? Object.values(rooms)
              .flatMap((r) => r.props)
              .find((p) => p.id === c.prop_id)?.name
          : ''
        return (source ?? c.prop_id) + '补货' + (c.item_id ? '：' + itemInfo(c.item_id).name : '')
      }
    }
  })
  const limits = { paused: '暂停', player_only: '禁互聊', fused: '熔断', cooldown: '冷却中' }
  const text = labels.join(' 或 ')
  return (
    <div className="watch-line">
      <small title={text}>等候 · {text}</small>
      <small>
        {[
          ...watch.restrictions.map((k) => limits[k]),
          new Date(watch.deadline).toLocaleTimeString() + ' 到期',
        ].join(' · ')}
      </small>
    </div>
  )
}
export function AgentBar({ s, open, flash }: Props & { open: (id: string) => void }) {
  const { agents, paused, playerOnly } = s.controls!
  const [connecting, setConnecting] = useState(false)
  const candidates = agents.filter((v) => !v.online && v.state !== 'waking')
  async function connectAll() {
    const names = (list: AgentView[]) =>
      list.map((v) => s.roster.find((a) => a.id === v.id)?.name ?? v.id).join('、')
    const list = candidates.filter((v) => v.available)
    const full = list.filter((v) => v.fullAccess)
    if (!list.length) return flash('没有可上线的角色，请检查人物配置')
    if (
      !confirm(
        '上线 ' +
          list.length +
          ' 位伙伴？自动唤醒会向所选服务发送游戏内容，可能产生费用或调用本机工具。' +
          (full.length
            ? '\n完全权限 · 无需审批：' + names(full) + '。游戏消息也可能触发本机命令或文件修改。'
            : ''),
      )
    )
      return
    setConnecting(true)
    try {
      const results = await Promise.allSettled(
        list.map(async (v) => {
          const status = await window.agentWorld.control({ op: 'online', id: v.id })
          return status.agents.some((a) => a.id === v.id && a.online)
        }),
      )
      const skipped = candidates.filter((v) => !v.available)
      results.forEach((r, i) => {
        if (r.status === 'rejected' || !r.value) skipped.push(list[i])
      })
      flash(
        '已上线 ' +
          (candidates.length - skipped.length) +
          ' 位' +
          (skipped.length ? ' · 跳过 ' + names(skipped) : ''),
      )
    } finally {
      setConnecting(false)
    }
  }
  const change = (c: Control) => window.agentWorld.control(c).catch((e) => flash(message(e)))
  return (
    <div className="agentbar">
      <div className="residents">
        {agents.map((v) => {
          const a = s.roster.find((r) => r.id === v.id)!
          const status = (v.state !== 'approval' && focusText(v, a.mapId)) || state(v, a.mapId)
          return (
            <div className={'resident' + (v.focus ? ' focused' : '')} key={a.id}>
              <button
                title={a.name + ' · ' + status + (v.autoWait ? '' : ' · ' + v.activity)}
                onClick={() => open(a.id)}
              >
                <i className={'light ' + (v.fused && v.state !== 'approval' ? 'paused' : v.state)} />
                <span>
                  {a.name} · {roomInfo(a.mapId).name}
                  <small>
                    {v.focus || v.autoWait ? (
                      status
                    ) : (
                      <>
                        {v.state === 'executing_plan' ? '🗺' : status}
                        {clock(v)}
                        {v.state !== 'executing_plan' && v.usage?.total
                          ? ' · ' + v.usage.total + ' tokens'
                          : ''}
                        {v.online ? ' · ' + v.activity : ''}
                      </>
                    )}
                  </small>
                </span>
              </button>
              {v.focus && (
                <button
                  className="focus-switch"
                  aria-label={a.name + '退出专注'}
                  disabled={paused}
                  onClick={() => change({ op: 'exitFocus', id: v.id })}
                >
                  退出专注
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button
        aria-pressed={playerOnly}
        title="仅允许玩家直接唤醒"
        onClick={() => change({ op: 'playerOnly', value: !playerOnly })}
      >
        <MessagesSquare />
        禁互聊
      </button>
      <button disabled={paused || connecting || !candidates.length} onClick={connectAll}>
        <Radio />
        {connecting ? '上线中…' : '一键上线'}
      </button>
      <button className="brake" aria-pressed={paused} onClick={() => change({ op: 'pause', value: !paused })}>
        {paused ? <Play /> : <Pause />}
        {paused ? '恢复全部' : '暂停全部'}
      </button>
    </div>
  )
}
export function Observer({ s, id, close, flash }: Props & { id: string; close: () => void }) {
  const v = s.controls!.agents.find((r) => r.id === id)!,
    a = s.roster.find((r) => r.id === id)!
  const [data, set] = useState<Inspector>(),
    [tab, choose] = useState(0)
  const [rev, invalidate] = useState(0)
  const [book, page] = useState<EncyclopediaQuery>({ cursor: 0 })
  const encyclopedia = tab === 6 ? book : undefined
  useEffect(() => {
    let live = true
    const update = () =>
      window.agentWorld
        .inspect(id, encyclopedia)
        .then((r) => {
          if (live) set(r)
        })
        .catch((e) => {
          if (live) flash(message(e))
        })
    void update()
    const timer = setInterval(update, 1800)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [id, v.state, rev, s.eventSeq, encyclopedia])
  const act = async (c: Control) => {
    try {
      await window.agentWorld.control(c)
      invalidate((n) => n + 1)
    } catch (e) {
      flash(message(e))
    }
  }
  const [reason, setReason] = useState('')
  const watching = isInstance(a.mapId) && !v.focus
  const wait = v.autoWait
  const busy =
    !!wait ||
    ['focus', 'waking', 'tool', 'thinking', 'executing_plan', 'approval', 'listening'].includes(v.state)
  const request = s.controls?.approvals.find((p) => p.characterId === id)
  const [category, filterCategory] = useState('')
  const entries = data?.mailbox.filter((e) => !category || e.category === category) ?? []
  const txt = ['信箱', '消息', '记事本', '日记本', '回合日志', '物品栏', '百科', '主线任务']
  return (
    <Dialog title={a.name + ' · 角色观测器'} close={close} large>
      <div className="observe">
        <div className="line">
          <i className={'light ' + v.state} />
          <b>
            {roomInfo(a.mapId).name} · {state(v, a.mapId)}
          </b>
          <small className="grow">
            {data && '未读事件 ' + data.counts.mailbox + ' · 消息 ' + data.counts.messages}
            {v.fullAccess ? ' · 完全权限 · 免审批' : ''}
            {clock(v)}
            {v.usage?.total ? ' · ' + v.usage.total + ' tokens' : ''}
            {v.pending ? ' · 待处理 ' + v.pending : ''}
          </small>
          <button
            className="sub"
            disabled={!v.available || (!v.online && (busy || s.controls?.paused))}
            onClick={() => {
              if (
                v.online ||
                confirm(
                  v.fullAccess
                    ? '「' +
                        a.name +
                        '」已开启完全权限，无需审批。自动唤醒与其他角色的消息可能触发游戏外命令和文件读写。确认上线？'
                    : v.api
                      ? '将向 API 发送人设、游戏记忆和互动内容。自动唤醒可能产生费用并调用勾选的 MCP 服务。确认上线？'
                      : v.adapter !== 'dsh'
                        ? '将连接本机 ' +
                          (v.adapter === 'codex' ? 'Codex' : 'Antigravity') +
                          '，允许 ' +
                          a.name +
                          ' 自动调用模型和宿主原生工具。仅宿主发出的权限请求会在游戏中提示。确认上线？'
                        : '将连接本机 DSH，允许 ' +
                          a.name +
                          ' 在收到互动时自动调用模型，沿用 DSH 原生权限和审批。确认上线？',
                )
              )
                void act({ op: v.online ? 'offline' : 'online', id })
            }}
          >
            <Radio />
            {v.online ? '下线' : '上线'}
          </button>
        </div>
        {request && <ApprovalCard key={request.approvalId} item={request} flash={flash} />}
        <p className="activity" role={wait ? 'timer' : undefined}>
          {v.missing
            ? '原模板已删除'
            : wait
              ? `${wait.source} · 剩余 ${wait.remaining_seconds} 秒 · 本轮第 ${wait.count} 次等待`
              : v.activity}
        </p>
        {v.subscription && <Waiting watch={v.subscription} s={s} />}
        {v.warning && <small>{v.warning}</small>}
        {v.online && !watching && (
          <div className="row">
            {v.focus ? (
              <strong className="focus-info">{focusText(v, a.mapId)}</strong>
            ) : (
              <input
                className="grow"
                aria-label="专注原因"
                placeholder="专注原因（可选）"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
            <button
              className="sub"
              disabled={s.controls?.paused}
              onClick={() =>
                act(
                  v.focus
                    ? { op: 'exitFocus', id }
                    : { op: 'enterFocus', id, reason: reason.trim() || undefined },
                )
              }
            >
              {v.focus ? '退出专注' : '进入专注'}
            </button>
          </div>
        )}
        <div className="row buttons">
          {(!v.focus || v.focus.waiting || wait) && (
            <button disabled={!v.online || s.controls?.paused} onClick={() => act({ op: 'wake', id })}>
              立即唤醒
            </button>
          )}
          <button
            disabled={!watching && !busy && !v.pending && !v.dueAt && !v.subscription}
            onClick={() => act({ op: 'stop', id })}
          >
            {watching
              ? '退出观战'
              : busy
                ? '停止本轮'
                : v.subscription
                  ? '取消等候'
                  : v.dueAt
                    ? '取消定时'
                    : '停止本轮'}
          </button>
          {v.fused && <button onClick={() => act({ op: 'reset', id })}>重置熔断</button>}
          <button
            disabled={v.missing}
            onClick={() => {
              if (confirm('停止当前回合并下线，换用新会话？重新上线唤醒时将恢复记事本和最近 5 条日记索引。'))
                void act({ op: 'rebuild', id })
            }}
          >
            <RefreshCcw />
            新建会话
          </button>
          <small className="session-id" title={data?.sessionId}>
            会话 ID · {data?.sessionId.slice(0, 8) ?? '…'}
            {data?.bootstrap ? ' · 待恢复记忆' : ''}
          </small>
        </div>
        <div className="observe-tabs">
          {txt.map((n, i) => (
            <button key={n} aria-pressed={tab === i} onClick={() => choose(i)}>
              {n}
            </button>
          ))}
        </div>
        {tab === 0 && (
          <select aria-label="筛选信箱事件" value={category} onChange={(e) => filterCategory(e.target.value)}>
            <option value="">全部事件</option>
            {Object.entries(eventGroups)
              .filter(([key]) => key !== 'message' && key !== 'start')
              .map(([key, title]) => (
                <option key={key} value={key}>
                  {title}
                </option>
              ))}
          </select>
        )}
        {tab === 1 ? (
          <Logs s={s} book={false} viewer={id} />
        ) : tab === 7 ? (
          <Tasks revision={s.taskRevision ?? 0} />
        ) : tab === 5 ? (
          data && <InventoryView slots={data.inventory ?? []} />
        ) : tab === 6 ? (
          data?.encyclopedia && (
            <div className="records encyclopedia">
              {data.encyclopedia.entries.map((d) => (
                <article key={d.entry_id}>
                  <button
                    className="entry-title"
                    aria-expanded={book.entry_id === d.entry_id}
                    onClick={() =>
                      page({
                        cursor: book.cursor,
                        entry_id: book.entry_id === d.entry_id ? undefined : d.entry_id,
                      })
                    }
                  >
                    <strong>{d.title}</strong>
                    <small>{d.tags.join(' · ')}</small>
                    <time>{new Date(d.updated_at).toLocaleDateString()}</time>
                  </button>
                  {book.entry_id === d.entry_id && data.encyclopedia?.selected?.entry_id === d.entry_id && (
                    <p>{data.encyclopedia.selected.content}</p>
                  )}
                </article>
              ))}
              {!data.encyclopedia.entries.length && <p>暂无词条</p>}
              {(book.cursor > 0 || data.encyclopedia.next_cursor !== undefined) && (
                <div className="row buttons">
                  <button
                    disabled={!book.cursor}
                    onClick={() => page({ cursor: Math.max(0, book.cursor - 10) })}
                  >
                    上一页
                  </button>
                  <small>第 {book.cursor / 10 + 1} 页</small>
                  <button
                    disabled={data.encyclopedia.next_cursor === undefined}
                    onClick={() => page({ cursor: data.encyclopedia!.next_cursor! })}
                  >
                    下一页
                  </button>
                </div>
              )}
            </div>
          )
        ) : (
          data && (
            <div className="records" key={tab}>
              {tab === 0 &&
                entries.map((e) => (
                  <article key={e.seq}>
                    <b>{eventGroups[e.category]}</b> <b>P{e.priority}</b>{' '}
                    {e.interaction_role && (
                      <b>
                        {e.interaction_role === 'passive'
                          ? '被动'
                          : e.interaction_role === 'active'
                            ? '主动'
                            : '旁观'}
                      </b>
                    )}
                    #{e.seq}　{e.summary}
                  </article>
                ))}
              {tab === 2 && (
                <>
                  <small title="近期经过用上下文或 world_recall，家园任务看主线任务，经历写日记，知识进百科。">
                    个人主线 · 约定、目标与中长期计划，完成后由本人更新或清理
                  </small>
                  <p>{data.notebook || '暂无约定'}</p>
                </>
              )}
              {tab === 3 &&
                data.diary.map((d) => (
                  <article key={d.entry_id}>
                    <strong>{d.title}</strong> <small>{d.tags.join(' · ')}</small>
                    <p>{d.content}</p>
                  </article>
                ))}
              {tab === 4 &&
                data.logs.map((l, i) => (
                  <article key={i}>
                    <small>
                      {new Date(l.started).toLocaleString()} · {l.state} · {l.calls} 次工具 ·{' '}
                      {(l.duration / 1000).toFixed(1)}s
                      {l.usage?.total ? ' · ' + l.usage.total + ' tokens' : ''}
                    </small>
                    <p>{l.reason}</p>
                    <p>{l.summary}</p>
                    {l.report && (
                      <small>
                        {l.report.activity}
                        {l.report.fallback ? ' · 自动挂机' : ''} {l.report.next_intent}
                      </small>
                    )}
                  </article>
                ))}
              {tab !== 2 &&
                ![entries.length, 0, data.notebook.length, data.diary.length, data.logs.length][tab] && (
                  <p>暂无记录</p>
                )}
            </div>
          )
        )}
      </div>
    </Dialog>
  )
}

export function ApprovalCard({
  item,
  flash,
  floating = false,
  count = 1,
}: {
  item: Approval
  flash: (msg: string) => void
  floating?: boolean
  count?: number
}) {
  const [sent, setSent] = useState(false)
  async function answer(decision: 'deny' | 'allow') {
    setSent(true)
    try {
      await window.agentWorld.approve({ approvalId: item.approvalId, decision })
    } catch (e) {
      flash(message(e))
      setSent(false)
    }
  }
  return (
    <section
      className={'approval-card' + (floating ? ' floating' : '')}
      role="region"
      aria-label="本机工具审批"
    >
      <strong aria-live="polite">
        ⚠ {item.characterName} · {item.title}
      </strong>
      <pre tabIndex={0}>{item.detail}</pre>
      <div className="row">
        <small className="grow">{count > 1 ? '待处理 ' + count + ' 项' : ''}</small>
        <button disabled={sent} onClick={() => answer('deny')}>
          拒绝
        </button>
        <button disabled={sent} className="primary" onClick={() => answer('allow')}>
          {item.title.includes('本轮权限') ? '允许本轮' : '允许本次'}
        </button>
      </div>
    </section>
  )
}
