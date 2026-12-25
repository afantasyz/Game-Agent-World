import { useEffect, useState, useMemo, useRef } from 'react'
import { Radio, MapPin, House, Trees } from 'lucide-react'
import { HOST, type Snapshot, type Message } from '../../shared/model'
import { rooms, zones } from '../game/catalog'
import './userExtras.css'

export function useBroadcast() {
  const [enabled, toggle] = useState(() => localStorage.getItem('ticker.enabled') === '1')
  const [seconds, adjust] = useState(() =>
    Math.max(3, Math.min(60, Number(localStorage.getItem('ticker.seconds')) || 10)),
  )
  useEffect(() => {
    localStorage.setItem('ticker.enabled', enabled ? '1' : '0')
    localStorage.setItem('ticker.seconds', String(seconds))
  }, [seconds, enabled])
  return { enabled, toggle, seconds, adjust }
}
export type Broadcast = ReturnType<typeof useBroadcast>
export function BroadcastSettings({ broadcast: b }: { broadcast: Broadcast }) {
  return (
    <div className="ticker-settings">
      <label className="line">
        <b>顶部消息播报</b>
        <input type="checkbox" checked={b.enabled} onChange={(e) => b.toggle(e.target.checked)} />
      </label>
      {b.enabled && (
        <>
          <label>
            <span className="line">
              每条显示时长 <b>{b.seconds} 秒</b>
            </span>
            <input
              type="range"
              min={3}
              max={60}
              value={b.seconds}
              onChange={(e) => b.adjust(Number(e.target.value))}
            />
          </label>
          <div className="choices">
            {[5, 10, 15, 20, 30].map((n) => (
              <button key={n} className={n === b.seconds ? 'active' : ''} onClick={() => b.adjust(n)}>
                {n} 秒
              </button>
            ))}
          </div>
          <small>鼠标悬停可暂停播报。</small>
        </>
      )}
    </div>
  )
}

export function Ticker({ s, seconds, paused }: { s: Snapshot; seconds: number; paused: boolean }) {
  const [queue, set] = useState<Message[]>([])
  useEffect(
    () =>
      window.agentWorld.onMessages((rows) =>
        set((q) => {
          const next = q.concat(rows)
          return next.length <= 100 ? next : [next[0], ...next.slice(-99)]
        }),
      ),
    [],
  )
  const first = queue[0]
  if (!first) return null
  const name = (id: string) => s.roster.find((a) => a.id === id)?.name ?? id
  const label =
    first.scope === 'private'
      ? first.visibleTo.length > 2
        ? '多人私聊'
        : '私聊'
      : first.scope === 'broadcast'
        ? '广播'
        : '同区'
  const target =
    first.sender === HOST && first.scope === 'private'
      ? first.visibleTo
          .filter((id) => id !== HOST)
          .map(name)
          .join('、')
      : undefined
  return (
    <div
      key={first.seq}
      className={'ticker' + (paused ? ' suspended' : '')}
      aria-live="polite"
      style={{ animationDelay: '0s,' + (seconds - 0.3) + 's' }}
      onAnimationEnd={(e) => {
        if (e.animationName === 'ticker-leave') set((q) => q.slice(1))
      }}
    >
      <strong>
        <Radio size={16} />
        {label}
        {queue.length > 1 ? ' +' + (queue.length - 1) : ''}
      </strong>
      <div>
        <b>
          {name(first.sender)}
          {target ? ' → ' + target : ''}：
        </b>
        {first.content}
      </div>
    </div>
  )
}

// Lay out the undirected neighbourhoods first; keep direction on the arrows.
// Starting at a leaf puts the original three rooms on one continuous line.
function layoutGraph() {
  const neighbours = new Map(zones.map((id) => [id, new Set<string>()] as const))
  const links = new Map<string, { from: string; to: string; both: boolean }>()
  for (const from of zones) {
    const room = rooms[from]
    const add = (to: string) => {
      if (to === from || !neighbours.has(to)) return
      neighbours.get(from)!.add(to)
      neighbours.get(to)!.add(from)
      const key = [from, to].sort().join(':')
      const link = links.get(key)
      if (!link) links.set(key, { from, to, both: false })
      else if (link.from !== from) link.both = true
    }
    for (const gate of room.exits) add(gate.to.mapId)
    for (const prop of room.props) if (prop.portal) add(prop.portal.mapId)
  }

  const positions = new Map<string, { x: number; y: number }>()
  const seen = new Set<string>()
  let height = 0,
    width = 0
  // Keep the four exits in their actual compass directions for the base map.
  // More complex Mod graphs use the general column layout below.
  if (zones.length === 5 && links.size === 4 && neighbours.get('living_room')?.size === 4) {
    const offsets = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }
    width = 624
    height = 324
    positions.set('living_room', { x: width / 2, y: height / 2 })
    for (const gate of rooms.living_room.exits) {
      const [dx, dy] = offsets[gate.face]
      positions.set(gate.to.mapId, { x: width / 2 + dx * 208, y: height / 2 + dy * 108 })
    }
    for (const id of positions.keys()) seen.add(id)
  }
  const seeds = [...zones].sort(
    (a, b) => (neighbours.get(a)!.size || Infinity) - (neighbours.get(b)!.size || Infinity),
  )
  for (const root of seeds) {
    if (seen.has(root)) continue
    const columns = [[root]]
    seen.add(root)
    let rows = 1
    for (const col of columns) {
      const next: string[] = []
      for (const id of col)
        for (const other of neighbours.get(id)!) {
          if (seen.has(other)) continue
          seen.add(other)
          next.push(other)
        }
      if (next.length) columns.push(next)
      rows = Math.max(rows, next.length)
    }
    columns.forEach((col, i) =>
      col.forEach((id, j) => {
        positions.set(id, { x: 104 + i * 208, y: height + ((rows - col.length + 1) / 2 + j) * 108 })
      }),
    )
    width = Math.max(width, columns.length * 208)
    height += rows * 108
  }

  const edges = [...links].map(([key, { from, to, both }]) => {
    const a = positions.get(from)!,
      b = positions.get(to)!
    const sign = Math.sign(b.x - a.x)
    const mid = (a.x + b.x) / 2
    // Links in the same column bend around the right edge of the cards.
    const vertical = Math.sign(b.y - a.y)
    const d =
      !sign && Math.abs(b.y - a.y) === 108
        ? `M ${a.x} ${a.y + vertical * 38} V ${b.y - vertical * 38}`
        : sign
          ? 'M ' +
            (a.x + sign * 76) +
            ' ' +
            a.y +
            ' C ' +
            mid +
            ' ' +
            a.y +
            ' ' +
            mid +
            ' ' +
            b.y +
            ' ' +
            (b.x - sign * 76) +
            ' ' +
            b.y
          : 'M ' +
            (a.x + 76) +
            ' ' +
            a.y +
            ' C ' +
            (a.x + 112) +
            ' ' +
            a.y +
            ' ' +
            (b.x + 112) +
            ' ' +
            b.y +
            ' ' +
            (b.x + 76) +
            ' ' +
            b.y
    return { key, d, both, label: rooms[from].name + (both ? ' ↔ ' : ' → ') + rooms[to].name }
  })
  return { positions, edges, width, height }
}

export function RoomGraph({
  current,
  travel,
}: {
  current: string
  travel: (id: string) => Promise<boolean>
}) {
  const { positions, edges, width, height } = useMemo(layoutGraph, [rooms])
  const here = useRef<HTMLButtonElement>(null)
  const [moving, setMoving] = useState(false)
  useEffect(() => {
    here.current?.scrollIntoView({ block: 'center', inline: 'center' })
  }, [current])
  return (
    <section className="graph-viewport" aria-label="箱庭连接图">
      <div className="room-graph" style={{ width, height }}>
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={edges.map((e) => e.label).join('；') || '没有连接'}
        >
          <defs>
            <marker
              id="room-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path fill="#936041" d="M0 0 10 5 0 10 2 5Z" />
            </marker>
          </defs>
          {edges.map((e) => (
            <path
              key={e.key}
              d={e.d}
              stroke="#936041"
              strokeWidth="2.2"
              fill="none"
              markerStart={e.both ? 'url(#room-arrow)' : undefined}
              markerEnd="url(#room-arrow)"
            >
              <title>{e.label}</title>
            </path>
          ))}
        </svg>
        {[...positions].map(([id, { x, y }]) => {
          const room = rooms[id],
            active = id === current,
            Icon = active ? MapPin : room.indoor ? House : Trees
          return (
            <button
              key={id}
              ref={active ? here : undefined}
              className="room-node"
              aria-current={active ? 'location' : undefined}
              aria-label={(active ? '当前位置：' : '传送至') + room.name}
              title={(active ? '当前位置：' : '传送至') + room.name}
              disabled={active || moving}
              onClick={async () => {
                setMoving(true)
                if (!(await travel(id))) setMoving(false)
              }}
              style={{ left: x, top: y }}
            >
              <Icon aria-hidden="true" />
              <b>{room.name}</b>
              {active && <small>当前位置</small>}
            </button>
          )
        })}
      </div>
    </section>
  )
}
