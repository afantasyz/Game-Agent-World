import { useEffect, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Cloud,
  CloudRain,
  MessagesSquare,
  MoonStar,
  Send,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react'
import {
  HOST,
  isContact,
  skies,
  weatherNames,
  eventNames,
  eventGroup,
  eventGroups,
  type Command,
  type Entry,
  type Message,
  type Snapshot,
  type Zone,
} from '../../shared/model'
import { rooms, zones, roomInfo } from '../game/catalog'
import { inGameHint } from '../../shared/defense'
import { isInstance } from '../../shared/constants'

export const weatherIcons = { sunny: Sun, cloudy: Cloud, rainy: CloudRain, night_clear: MoonStar }
const scopes = { area: '区域', private: '私聊', broadcast: '广播' }
export type Dispatch = (c: Command) => Promise<boolean>
export function Dialog({
  title,
  close,
  children,
  large = false,
  className = '',
}: {
  title: string
  close: () => void
  children: ReactNode
  large?: boolean
  className?: string
}) {
  return (
    <div
      className="shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        className={'paper dialog ' + (large ? 'large ' : '') + className}
        role="dialog"
        aria-label={title}
        aria-modal
      >
        <div className="line dialogbar">
          <h2>{title}</h2>
          <button aria-label="关闭" className="icon" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
export function Logs({ s, book, viewer }: { s: Snapshot; book: boolean; viewer?: string }) {
  const [zone, setZone] = useState<Zone | ''>(''),
    [filter, setFilter] = useState(''),
    [before, page] = useState<number[]>([])
  const [rows, set] = useState<(Entry | Message)[]>([]),
    [error, fail] = useState('')
  const rev = book ? s.eventSeq : s.msgSeq
  useEffect(() => {
    let live = true
    window.agentWorld
      .logs({
        kind: book ? 'book' : 'messages',
        viewer,
        before: before.at(-1),
        mapId: zone || undefined,
        filter: filter || undefined,
      })
      .then((r) => {
        if (live) {
          set(r)
          fail('')
        }
      })
      .catch(() => {
        if (live) fail('记录读取失败')
      })
    return () => {
      live = false
    }
  }, [book, zone, filter, rev, before, viewer])
  const name = (id: string) => s.roster.find((a) => a.id === id)?.name ?? id
  return (
    <div className={viewer ? 'logview personal' : 'logview'}>
      <div className="row">
        <select
          aria-label="筛选区域"
          value={zone}
          onChange={(e) => {
            setZone(e.target.value as Zone | '')
            page([])
          }}
        >
          <option value="">所有区域</option>
          {zones.map((z) => (
            <option key={z} value={z}>
              {rooms[z].name}
            </option>
          ))}
        </select>
        <select
          aria-label="筛选类型"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
            page([])
          }}
        >
          <option value="">{book ? '全部事件' : '全部渠道'}</option>
          {Object.entries(book ? eventGroups : scopes).map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
        <span className="grow" />
        <button disabled={!before.length} onClick={() => page(before.slice(0, -1))}>
          较新
        </button>
        <button disabled={rows.length !== 50} onClick={() => page([...before, rows.at(-1)!.seq])}>
          较早
        </button>
      </div>
      <div className="records" key={zone + filter + before.length}>
        {!rows.length && <p>{error || '这里还没有记录。'}</p>}
        {rows.map((r) => (
          <article key={r.seq}>
            <small>
              #{r.seq}　{new Date(r.at).toLocaleString('zh-CN', { hour12: false })}　
              {'summary' in r && r.type === 'message' ? null : (rooms[r.mapId]?.name ?? r.mapId)}
            </small>
            {'summary' in r ? (
              <p>
                <b>{eventGroups[eventGroup(r.type)]}</b>
                {r.target && isContact(r.type)
                  ? name(r.actor) + '（主动）' + eventNames[r.type] + ' → ' + name(r.target) + '（被动）'
                  : r.summary}
              </p>
            ) : (
              <>
                <p>
                  <b className={r.scope}>{scopes[r.scope]}</b>
                  {name(r.sender)}：{r.content}
                </p>
                <small>可见范围 · {r.visibleTo.map(name).join('、')}</small>
              </>
            )}
          </article>
        ))}
      </div>
    </div>
  )
}
const tabs = [
  ['指令', SlidersHorizontal],
  ['世界书', BookOpen],
  ['消息记录', MessagesSquare],
] as const
export function weatherStatus({ weatherMode, secondsLeft }: Snapshot['climate']) {
  return weatherMode === 'manual'
    ? '手动锁定'
    : '变天 ' + Math.floor(secondsLeft / 60) + ':' + String(secondsLeft % 60).padStart(2, '0')
}
export function Climate({ s, send }: { s: Snapshot; send: Dispatch }) {
  const { weatherMinutes, weatherMode } = s.climate
  return (
    <div className="row climate">
      <button
        className={weatherMode === 'auto' ? 'active' : ''}
        onClick={() =>
          send({ type: 'climate', weatherMinutes, weatherMode: weatherMode === 'manual' ? 'auto' : 'manual' })
        }
      >
        {weatherMode === 'auto' ? '自动演进' : '手动锁定'}
      </button>
      <label>
        间隔{' '}
        <select
          aria-label="天气演进间隔（分钟）"
          value={weatherMinutes}
          onChange={(e) => send({ type: 'climate', weatherMode, weatherMinutes: +e.target.value })}
        >
          {Array.from({ length: 60 }, (_, i) => (
            <option key={i} value={i + 1}>
              {i + 1} 分钟
            </option>
          ))}
        </select>
      </label>
      <small>
        {weatherNames[s.weather]} · {weatherMode === 'auto' ? weatherStatus(s.climate) : '已锁定'}
      </small>
    </div>
  )
}
export function Commands({ s, send, close }: { s: Snapshot; send: Dispatch; close: () => void }) {
  const [wake, setWake] = useState(false)
  const [tab, setTab] = useState(0),
    [text, setText] = useState('')
  const travel = async (c: Command) => {
    if (await send(c)) close()
  }
  return (
    <Dialog title="指令面板" close={close} large>
      <nav>
        {tabs.map(([title, Icon], i) => (
          <button key={title} className={tab === i ? 'current' : ''} onClick={() => setTab(i)}>
            <Icon />
            {title}
          </button>
        ))}
      </nav>
      {tab ? (
        <Logs s={s} key={tab} book={tab === 1} />
      ) : (
        <div className="commands">
          <h3>天气与时段</h3>
          <Climate s={s} send={send} />
          <div className="choices">
            {skies.map((k) => {
              const Icon = weatherIcons[k]
              return (
                <button
                  className={s.weather === k ? 'active' : ''}
                  key={k}
                  onClick={() => send({ type: 'weather', weather: k })}
                >
                  <Icon />
                  {weatherNames[k]}
                </button>
              )
            })}
          </div>
          <h3>全屋广播</h3>
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault()
              if (await send({ type: 'say', scope: 'broadcast', text, wake })) setText('')
            }}
          >
            <input
              className="grow"
              aria-label="广播"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={300}
              placeholder="向所有区域的伙伴发言"
            />
            <button className="sub" disabled={!text.trim()}>
              <Send />
              广播
            </button>
          </form>
          <label>
            <input type="checkbox" checked={wake} onChange={(e) => setWake(e.target.checked)} />
            同时唤醒在线伙伴
          </label>
          {s.roster.length > 1 && <h3>寻找伙伴</h3>}
          {s.roster
            .filter((a) => a.id !== HOST)
            .map((a) => (
              <div className="row companion" key={a.id}>
                <strong>{a.name}</strong>
                <small>{roomInfo(a.mapId).name}</small>
                <span className="grow" />
                {isInstance(a.mapId) || isInstance(s.mapId) ? (
                  <small title={inGameHint}>副本中</small>
                ) : (
                  <>
                    <button onClick={() => travel({ type: 'visit', target: a.id })}>去身边</button>
                    <button onClick={() => travel({ type: 'summon', target: a.id })}>召唤</button>
                  </>
                )}
              </div>
            ))}
        </div>
      )}
    </Dialog>
  )
}
