import { useState, useEffect, useRef } from 'react'
import { RoomGraph, BroadcastSettings, type Broadcast } from './UserExtras'
import { Inventory } from './Inventory'
import { SlidersHorizontal, MessagesSquare, Network, Backpack, Flag } from 'lucide-react'
import { Tasks } from './Tasks'
import { BITE_WINDOW, HOST, type Snapshot, type Result } from '../../shared/model'
import { Climate, Dialog, Logs, type Dispatch } from './Commands'
import { message } from '../errors'
import './pond.css'

const scales: Record<string, [string, string]> = {
  carp_common: ['#74bcaf', '#458380'],
  koi_tancho: ['#fff6e7', '#eb5b3c'],
  koi_gold: ['#ffdb59', '#e98829'],
  loach_rain: ['#b59666', '#715347'],
  koi_starlight: ['#938be1', '#4e4e9c'],
}
function Icon({ id }: { id: string }) {
  const [body, trim] = scales[id] ?? []
  return (
    <svg className="trophy" viewBox="0 0 24 18" shapeRendering="crispEdges" aria-hidden fill="#493549">
      <path fill="#407385" opacity=".2" d="M3 16h17v1H3z" />
      {id === 'boot_moss' ? (
        <>
          <path d="M4 2h12v4h-1v3h4v2h2v5H4z" />
          <path fill="#c97b46" d="M6 5h7v6h5v1h1v2H6z" />
          <path fill="#855333" d="M7 3h7v2H7zm0 6h6v1H7z" />
          <path fill="#8aba47" d="M3 3h3V1h5v2h5v2h-3v2h-2V5H8v2H6V5H3zm11 8h5v2h-5z" />
        </>
      ) : id === 'bottle_note' ? (
        <>
          <path d="M14 1h5v2h2v3h-3v2h-2v3h-2v2h-2v2h-2v1H5v-2H3v-4h2V8h2V6h3V4h4z" />
          <path fill="#83dbcd" d="M14 4h4v2h-3v4h-2v2h-2v2H6v-1H5v-3h2V8h2V6h5z" />
          <path fill="#ffedbe" d="M9 7h3v2h2v1h-2v2h-2v1H8v-2H7v-2h2z" />
          <path fill="#ca823f" d="M16 1h3v2h2v2h-3V3h-2z" />
        </>
      ) : id === 'crab_tiny' ? (
        <>
          <path d="M1 3h2v2h2V3h2v5H6v1h2V6h2v2h4V6h2v3h2V8h-1V3h2v2h2V3h2v6h-2v2h2v2h-4v2h-2v-2H7v2H5v-2H1v-2h2V9H1z" />
          <path fill="#ed744b" d="M2 6h4v2H2zm16 0h4v2h-4zM5 10h14v2H5z" />
          <path fill="#ffc26a" d="M8 10h8v1H8z" />
        </>
      ) : id === 'loach_rain' ? (
        <>
          <path d="M1 8h2V6h7v2h3v2h5V8h2V5h3v7h-3v2h-9v-2H8v-1H4v2H3v-2H1z" />
          <path fill={body} d="M2 8h7v1h3v2h7v-1h3v1h-3v2h-7v-2H9v-1H2z" />
          <path d="M4 8h2v2H4z" />
        </>
      ) : (
        <>
          <path d="M1 8h2V6h3V4h4V2h5v3h2v2h2V5h2V3h2v12h-2v-2h-2v-2h-2v2h-5v2H9v-2H5v-1H3v-2H1z" />
          <path fill={trim} d="M10 3h4v3h-4zm8 5h2V6h2v6h-2v-2h-2zm-9 3h2v3H9z" />
          <path fill={body} d="M2 8h2V7h3V5h6v1h3v2h2v2h-2v2H6v-1H4v-1H2z" />
          <path fill={trim} d="M6 5h4v2H6zm5 4h3v2h-3z" />
          <path fill="#fff8d9" d="M6 10h4v1H6zm7-3h2v1h-2z" />
          <path d="M5 8h2v2H5z" />
          {id === 'koi_starlight' && <path fill="#ffe98b" d="M15 0h1v5h-1zM13 2h5v1h-5zm-3 4h1v2h-1z" />}
        </>
      )}
    </svg>
  )
}

const tabs = [
  ['消息', MessagesSquare, undefined],
  ['快捷控制', SlidersHorizontal, undefined],
  ['箱庭连接图', Network, 'M'],
  ['背包', Backpack, 'B'],
  ['主线任务', Flag, undefined],
] as const
export function UserPanel({
  s,
  send,
  close,
  broadcast,
  tab,
  set,
}: {
  tab: number
  set: (tab: number) => void
  broadcast: Broadcast
  s: Snapshot
  send: Dispatch
  close: () => void
}) {
  return (
    <Dialog title="用户控制器" close={close} large>
      <nav>
        {tabs.map(([title, Symbol, shortcut], i) => (
          <button
            key={title}
            className={tab === i ? 'current' : ''}
            onClick={() => set(i)}
            aria-keyshortcuts={shortcut}
          >
            <Symbol />
            {title}
            {shortcut && <kbd>{shortcut}</kbd>}
          </button>
        ))}
      </nav>
      {tab === 0 ? (
        <Logs s={s} book={false} viewer={HOST} />
      ) : tab === 4 ? (
        <Tasks revision={s.taskRevision ?? 0} />
      ) : tab === 3 ? (
        <Inventory slots={s.inventory} send={send} />
      ) : tab === 2 ? (
        <RoomGraph
          current={s.mapId}
          travel={async (mapId) => {
            const user = s.actors.find((a) => a.id === HOST)
            if ((user?.partner || user?.following) && !confirm('传送会松开牵手，继续吗？')) return false
            const ok = await send({ type: 'travel', mapId })
            if (ok) close()
            return ok
          }}
        />
      ) : (
        <div className="commands">
          <div className="line">
            <strong>
              用户移速 <kbd>Shift</kbd>
            </strong>
            <button onClick={() => window.agentWorld.toggleFullscreen()} aria-keyshortcuts="F11">
              切换全屏 <kbd>F11</kbd>
            </button>
          </div>
          <div className="choices">
            {[1, 2, 3].map((multiplier) => (
              <button
                key={multiplier}
                className={s.hostSpeed === multiplier ? 'active' : ''}
                onClick={() => send({ type: 'speed', multiplier })}
              >
                {multiplier}×
              </button>
            ))}
          </div>
          <h3>天气与时段</h3>
          <Climate s={s} send={send} />
          <BroadcastSettings broadcast={broadcast} />
        </div>
      )}
    </Dialog>
  )
}

export function Fishing({ s, close, target }: { s: Snapshot; close: () => void; target: string }) {
  const [result, set] = useState<Result>(),
    busy = useRef(false),
    seen = useRef(false)
  const ticks = s.biteTicks
  const bite = ticks !== undefined && ticks >= 0
  useEffect(() => {
    if (ticks !== undefined) seen.current = true
    else if (seen.current && !busy.current && !result) set({ caught: false })
  }, [ticks, result])
  async function pull() {
    if (busy.current) return
    busy.current = true
    try {
      const r = await window.agentWorld.command(
        result
          ? { type: 'interact', target, action: target === 'obj_yard_pond' ? 'fish' : 'minigame' }
          : { type: 'reel' },
      )
      if (r.gameId === 'pond_fishing') seen.current = false
      set(r.gameId === 'pond_fishing' ? undefined : r)
    } catch (e) {
      set({ notice: message(e) })
    } finally {
      busy.current = false
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.code !== 'Space' || e.isComposing) return
      e.preventDefault()
      if (!e.repeat) void pull()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const item = result?.item
  return (
    <Dialog title="庭院锦鲤钓鱼" close={close}>
      <div className="cast">
        <div className={'pool' + (bite ? ' bite' : '')}>
          {item ? (
            <Icon id={item.id} />
          ) : (
            !result && (
              <>
                <i />
                <b>{bite ? '!' : ''}</b>
              </>
            )
          )}
        </div>
        <div className="bite-meter">
          <div style={{ width: (bite && !result ? (100 * (BITE_WINDOW - ticks)) / BITE_WINDOW : 0) + '%' }} />
        </div>
        <div role="status">
          {item ? (
            <>
              <strong>
                {item.name} · {item.rarity}
              </strong>
              {result.first_discovery && <em>首次解锁图鉴</em>}
              <p>{item.description}</p>
              <small>{result.notice ?? '已收入背包'}</small>
            </>
          ) : result ? (
            (result.notice ?? '鱼儿轻轻吐掉鱼饵游走了，再试一次吧')
          ) : bite ? (
            '咬钩了！'
          ) : (
            '等待鱼儿上钩…'
          )}
        </div>
        <button onClick={pull} className="primary">
          {result ? '再抛一竿' : '提竿'} <kbd>Space</kbd>
        </button>
      </div>
    </Dialog>
  )
}
