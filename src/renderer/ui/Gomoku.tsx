import { useEffect, useRef } from 'react'
import { Eye, MessagesSquare, RotateCcw } from 'lucide-react'
import {
  GOMOKU_BOARD,
  GOMOKU_TABLE,
  gomokuCoord,
  gomokuNames,
  type GomokuChoice,
  type GomokuView,
} from '../../shared/gomoku'
import type { Point, Snapshot } from '../../shared/model'
import { Dialog, type Dispatch } from './Commands'
import './gomoku.css'

type Play = (text: string) => void

export function useGomoku(s: Snapshot, send: Dispatch, flash: (text: string) => void, close: () => void) {
  const busy = useRef(false)
  const roles = s.near.find((t) => t.id === GOMOKU_TABLE)?.roles
  const seats = roles?.filter((c): c is GomokuChoice => Object.hasOwn(gomokuNames, c.role))

  async function join(seat: GomokuChoice) {
    if (busy.current || s.gomoku) return
    if (seat.occupied_by) return flash(seat.occupied_by.name + ' 已入座')
    busy.current = true
    if (await send({ type: 'interact', target: GOMOKU_TABLE, action: 'minigame', text: seat.role })) close()
    busy.current = false
  }

  async function play(text: string) {
    const view = s.gomoku
    if (!view || busy.current) return
    if (text === 'resign' && !confirm('确认认输，将本局判为对方获胜？')) return
    if (text === 'cancel' && !confirm('取消本局并清空棋盘？')) return
    if (
      text === 'exit' &&
      view.role !== 'spectator' &&
      view.phase === 'playing' &&
      !confirm('离场会取消当前对局。返回书房？')
    )
      return
    busy.current = true
    await send({
      type: 'interact',
      target: GOMOKU_BOARD,
      action: 'minigame',
      text,
      turnRevision: view.turnRevision,
    })
    busy.current = false
  }

  function click(p: Point, revision?: number) {
    if (s.gomoku && revision === s.gomoku.turnRevision) void play('place ' + gomokuCoord(p.x, p.y))
  }
  return { seats, join, play, click }
}

export function SeatPicker({
  seats,
  join,
  close,
}: {
  seats: GomokuChoice[]
  join: (choice: GomokuChoice) => void
  close: () => void
}) {
  return (
    <Dialog title="五子棋 · 选择座位" close={close}>
      <div className="role-picker">
        {!seats.length && <small>靠近棋桌后即可入座</small>}
        {seats.map(({ role, name, occupied_by }, i) => (
          <button
            key={role}
            disabled={!!occupied_by}
            aria-keyshortcuts={String(i + 1)}
            onClick={() => join(seats[i])}
          >
            <kbd>{i + 1}</kbd>
            {role === 'spectator' ? <Eye /> : <i className={'stone ' + role} />}
            {name}
            <small title={occupied_by?.name}>
              {occupied_by?.name ?? (role === 'black' ? '先手' : role === 'white' ? '后手' : '不限人数')}
            </small>
          </button>
        ))}
      </div>
    </Dialog>
  )
}

type BoardProps = { view: GomokuView; play: Play }

function summary(b: GomokuView, full: boolean) {
  if (b.phase === 'victory' && b.winner) {
    const reason = b.reason === 'resign' ? (b.winner === 'black' ? '白棋认输，' : '黑棋认输，') : ''
    return reason + gomokuNames[b.winner] + '胜'
  }
  if (b.phase === 'draw') return '满盘和棋'
  if (b.turn) return b.turn === b.role ? '轮到你' : gomokuNames[b.turn] + '落子'
  if (b.reason === 'cancel') return '已取消'
  if (b.reason === 'exit' && !full) return '棋手离场'
  return full ? '待开局' : '等待入座'
}

export function GomokuBar({ view: b, play }: BoardProps) {
  const full = !!(b.players.black && b.players.white)
  const rematch = b.phase === 'victory' || b.phase === 'draw'
  return (
    <>
      <div className="gomoku-seats">
        {(['black', 'white'] as const).map((side) => (
          <span
            key={side}
            className={b.turn === side ? 'next' : ''}
            title={gomokuNames[side] + ' · ' + (b.players[side]?.name ?? '空座')}
          >
            <i className={'stone ' + side} aria-label={gomokuNames[side]} />
            <b>{b.players[side]?.name ?? '空座'}</b>
          </span>
        ))}
      </div>
      <span className="gomoku-status" role="status">
        {summary(b, full)}
        <small>{b.movesCount} 手</small>
      </span>
      <span className="gomoku-watching" title="观战人数" aria-label={'观战 ' + b.spectators + ' 人'}>
        <Eye /> {b.spectators}
      </span>
      <div className="grow" />
      <div className="gomoku-actions">
        {b.role !== 'spectator' &&
          (b.phase === 'playing' ? (
            <>
              <button onClick={() => play('resign')}>认输</button>
              <button onClick={() => play('cancel')}>取消本局</button>
            </>
          ) : (
            <button
              className="gomoku-start"
              disabled={!full}
              onClick={() => play('start')}
              title={!full ? '等待双方入座' : rematch ? '交换黑白，重新开局' : '黑棋先行'}
            >
              {rematch && <RotateCcw />}
              {rematch ? '再来一局' : '开局'}
            </button>
          ))}
        <button onClick={() => play('exit')}>退出回书房</button>
      </div>
    </>
  )
}

export function GomokuPanel({ view: b, roster, play }: BoardProps & { roster: Snapshot['roster'] }) {
  const chat = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight
  }, [b.messages.at(-1)?.seq])
  return (
    <aside className="gomoku-panel">
      <div className="gomoku-meta">
        {b.role === 'spectator' ? <b>观战中</b> : <b>你执{gomokuNames[b.role]}</b>}
        {b.lastMove && (
          <span>
            上一手 <b>{gomokuCoord(b.lastMove.x, b.lastMove.y)}</b>
          </span>
        )}
      </div>
      {b.role !== 'spectator' && (
        <form
          key={b.turnRevision}
          className="gomoku-coordinate"
          onSubmit={(e) => {
            e.preventDefault()
            const value = String(new FormData(e.currentTarget).get('coord') ?? '').trim()
            if (b.turn === b.role && value) play('place ' + value)
          }}
        >
          <input
            name="coord"
            aria-label="落子坐标"
            maxLength={6}
            disabled={b.turn !== b.role}
            placeholder="坐标，如 H8"
            autoComplete="off"
            required
          />
          <button disabled={b.turn !== b.role}>落子</button>
        </form>
      )}
      <strong>
        <MessagesSquare />
        桌边闲聊
      </strong>
      <div className="gomoku-chat" ref={chat} role="log">
        {!b.messages.length && <small>还没有人发言</small>}
        {b.messages.map((m) => (
          <p key={m.seq}>
            <b>{roster.find((a) => a.id === m.sender)?.name ?? m.sender}</b>
            {m.scope === 'private' && <em>私聊</em>}
            {'：' + m.content}
          </p>
        ))}
      </div>
    </aside>
  )
}
