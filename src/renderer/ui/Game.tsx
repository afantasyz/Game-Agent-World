import { useEffect, useRef, useState } from 'react'
import { Home as House, MapPin, SlidersHorizontal, MessageCircle, Hand } from 'lucide-react'
import {
  actionNames,
  HOST,
  weatherNames,
  type Command,
  type Point,
  type Result,
  type Snapshot,
  type Target,
} from '../../shared/model'
import { roomInfo } from '../game/catalog'
import { BED_CONSOLE, inGameHint } from '../../shared/defense'
import { CameraBar, DefensePanel, RolePicker, TurnBar, useDefense } from './Defense'
import { GOMOKU_TABLE } from '../../shared/gomoku'
import { GomokuBar, GomokuPanel, SeatPicker, useGomoku } from './Gomoku'
import { Stage } from '../game/stage'
import { InteractionMenu } from './InteractionMenu'
import { COMPUTER, EASEL, FRIDGE, type FileInfo, type Painting } from '../../shared/furniture'
import { Fridge } from './Furniture'
import { Computer } from './Computer'
import { Gallery, usePainting } from './Gallery'
import { Ticker, useBroadcast } from './UserExtras'
import { UserPanel, Fishing } from './Pond'
import { weatherStatus, Commands, Dialog, weatherIcons } from './Commands'
import { message } from '../errors'
import { ChatBar } from './ChatBar'
import type { SpeechControls } from '../../shared/speech'
import { ApprovalCard, AgentBar, Observer } from './Agents'

type Modal =
  | { kind: 'agent'; id: string }
  | { kind: 'user'; tab: number }
  | { kind: 'fishing'; target: string }
  | { kind: 'panel' }
  | { kind: 'roles' }
  | { kind: 'seats' }
  | { kind: 'fridge'; memo: string }
  | { kind: 'computer'; files: FileInfo[] }
  | { kind: 'gallery'; painting: Painting }
  | { kind: 'options' | 'talk' | 'write_note'; target: Target }
  | { kind: 'read'; title: string; text: string }
const vectors: Record<string, number[]> = {
  KeyW: [0, -1],
  KeyA: [-1, 0],
  KeyS: [0, 1],
  KeyD: [1, 0],
  ArrowUp: [0, -1],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowRight: [1, 0],
}
export function Game({
  initial,
  zoom: initialZoom,
  speech,
  leave,
}: {
  initial: Snapshot
  zoom: number
  speech: SpeechControls
  leave: () => void
}) {
  const broadcast = useBroadcast()
  const [s, set] = useState(initial),
    [zoom, scale] = useState(initialZoom),
    [modal, show] = useState<Modal>()
  const [notice, notify] = useState(''),
    [draft, write] = useState('')
  const canvas = useRef<HTMLDivElement>(null),
    stage = useRef<Stage>(null),
    composer = useRef<HTMLInputElement>(null)
  const timer = useRef(0),
    keys = useRef(new Set<string>()),
    pending = useRef<string | undefined>(undefined)
  const me = s.actors.find((a) => a.id === HOST)!,
    weather = s.weather,
    Weather = weatherIcons[weather]
  const held = me.partner ?? me.following
  const home = !s.gomoku && !s.defense
  const display = usePainting(s.artworkVersion)
  // H already releases hands. Keep E useful beside a seat or another resident.
  const near = me.seat
    ? s.near.find((t) => t.id === me.seat)
    : (held && s.near.find((t) => !t.actions.includes('release_hands'))) || s.near[0]
  function flash(text: string) {
    notify(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => notify(''), 2700)
  }
  function handle(r: Result, c: Command) {
    if (c.type === 'interact' && c.action === 'read') {
      if (c.target === FRIDGE) return show({ kind: 'fridge', memo: r.text ?? '' })
      if (c.target === COMPUTER && r.files) return show({ kind: 'computer', files: r.files })
      if (c.target === EASEL)
        return show({
          kind: 'gallery',
          painting: {
            title: r.title!,
            caption: r.caption!,
            has_custom_image: !!r.has_custom_image,
            author: r.author,
            revision: r.revision,
          },
        })
    }
    if (modal && c.type === 'interact' && c.action === 'inspect_fx' && r.text) return flash(r.text)
    if (r.gameId === 'pond_fishing') show({ kind: 'fishing', target: r.target ?? 'obj_yard_pond' })
    else if (r.title && r.text) show({ kind: 'read', title: r.title, text: r.text })
    else if (r.notice) flash(r.notice)
  }
  async function send(c: Command) {
    try {
      handle(await window.agentWorld.command(c), c)
      return true
    } catch (e) {
      flash(message(e))
      return false
    }
  }
  function adjust(d: number) {
    if (s.gomoku) return
    if (s.defense) return battle.wheel(d)
    scale((z) => Math.max(1, Math.min(z + d, 3)))
  }
  function stop() {
    if (keys.current.size || s.goal) {
      keys.current.clear()
      void send({ type: 'walk', x: 0, y: 0 })
    }
  }
  function close() {
    if (modal?.kind === 'fishing') void send({ type: 'cancelFishing' })
    show(undefined)
    write('')
  }
  function act(t: Target, action = t.actions[0], itemId?: string) {
    close()
    if (action === 'talk' || action === 'write_note') show({ kind: action, target: t })
    else void send({ type: 'interact', action, target: t.id, item_id: itemId })
  }
  const options =
    modal?.kind === 'options' ? (s.near.find((t) => t.id === modal.target.id) ?? modal.target) : undefined
  function interact(t?: Target) {
    if (!t) {
      flash('靠近伙伴或家具即可互动')
      return
    }
    stop()
    if (t.id === BED_CONSOLE) show({ kind: 'roles' })
    else if (t.id === GOMOKU_TABLE) show({ kind: 'seats' })
    else if (t.id === FRIDGE || t.id === EASEL || t.id === COMPUTER) act(t, 'read')
    else if (t.actions.length > 1 || t.actions[0] === 'take_item') show({ kind: 'options', target: t })
    else act(t)
  }
  function release() {
    if (held) void send({ type: 'release_all' })
  }
  const battle = useDefense(s.defense, send, flash)
  const chess = useGomoku(s, send, flash, close)
  const consoleRoles = s.near.find((t) => t.id === BED_CONSOLE)?.roles
  function click(p: Point, id?: string, revision?: number) {
    if (modal) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (s.gomoku || revision !== undefined) return chess.click(p, revision)
    if (s.defense) return battle.click(p, id)
    stop()
    pending.current = undefined
    if (id) {
      const t = s.near.find((b) => b.id === id)
      if (t) interact(t)
      else {
        pending.current = id
        void send({ type: 'approach', target: id }).then((ok) => {
          if (!ok) pending.current = undefined
        })
      }
    } else void send({ type: 'goto', mapId: s.mapId, ...p })
  }
  const latest = useRef(click)
  latest.current = click
  useEffect(() => {
    const view = new Stage(canvas.current!, (p, id, revision) => latest.current(p, id, revision))
    stage.current = view
    void view.init().catch((e) => {
      console.error('PixiJS:', message(e))
      notify('画面初始化失败：' + message(e))
    })
    const unsubscribe = window.agentWorld.subscribe(set)
    const unshot = window.agentWorld.onShot((request) => view.capture(request))
    return () => {
      unsubscribe()
      unshot()
      view.destroy()
      clearTimeout(timer.current)
    }
  }, [])
  useEffect(() => {
    stage.current?.setPainting(display.image)
  }, [display.image])
  useEffect(() => {
    stage.current?.set(
      s,
      zoom,
      s.defense ? { zoom: battle.zoom, follow: battle.follow, aim: battle.aim } : undefined,
    )
    if (pending.current && !s.goal) {
      const t = s.near.find((b) => b.id === pending.current)
      if (t && !modal) {
        pending.current = undefined
        interact(t)
      }
    }
  }, [s, zoom, battle.zoom, battle.follow, battle.aim])
  useEffect(() => {
    keys.current.clear()
    pending.current = undefined
  }, [home])
  useEffect(() => {
    if (modal) {
      stop()
      pending.current = undefined
    }
  }, [modal])
  useEffect(() => {
    function sync() {
      let x = 0,
        y = 0
      keys.current.forEach((k) => {
        x += vectors[k][0]
        y += vectors[k][1]
      })
      void send({ type: 'walk', x: Math.sign(x), y: Math.sign(y) })
    }
    function down(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        (e.target instanceof HTMLElement && e.target.closest('.approval-card'))
      )
        return
      const text =
        (e.target instanceof HTMLInputElement && !['checkbox', 'range'].includes(e.target.type)) ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      if (e.code === 'Escape') {
        if (modal) close()
        else if (text) (e.target as HTMLElement).blur()
        else if (s.defense) battle.cancelAim()
        else if (held) release()
        return
      }
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        text ||
        (e.target instanceof HTMLElement &&
          e.target.closest('.chat-form') &&
          ['Enter', 'Space', 'NumpadEnter'].includes(e.code))
      )
        return
      if (!home && !modal) {
        if (e.code === 'Tab') return
        if (['KeyM', 'KeyR', 'KeyB'].includes(e.code)) {
          e.preventDefault()
          if (!e.repeat) flash(inGameHint)
          return
        }
        if (e.code === 'Enter' || e.code === 'NumpadEnter') {
          if (e.target instanceof HTMLButtonElement) return
          e.preventDefault()
          composer.current?.focus()
          return
        }
        if (s.gomoku || battle.watching) return
        if (vectors[e.code]) {
          e.preventDefault()
          if (!e.repeat && battle.self?.can_move) {
            const [x, y] = vectors[e.code]
            void send({ type: 'walk', x, y })
          }
        } else if (!e.repeat) battle.hotkey(e.code)
        return
      }
      if (
        !e.repeat &&
        !e.shiftKey &&
        (!modal || modal.kind === 'seats') &&
        chess.seats &&
        /^(Digit|Numpad)[1-3]$/.test(e.code)
      ) {
        e.preventDefault()
        const seat = chess.seats[Number(e.code.at(-1)) - 1]
        if (seat) {
          stop()
          pending.current = undefined
          void chess.join(seat)
        }
        return
      }
      if (!modal && !e.repeat && consoleRoles && /^(Digit|Numpad)[1-5]$/.test(e.code)) {
        e.preventDefault()
        show({ kind: 'roles' })
        return
      }
      if (!e.repeat && (!modal || modal.kind === 'user') && ['KeyR', 'KeyM', 'KeyB'].includes(e.code)) {
        e.preventDefault()
        const tab = e.code === 'KeyB' ? 3 : e.code === 'KeyM' ? 2 : 0
        if (modal && (tab === 0 || modal.tab === tab)) close()
        else show({ kind: 'user', tab })
        return
      }
      if (e.code === 'Tab' && !e.repeat && (!modal || modal.kind === 'panel')) {
        e.preventDefault()
        if (modal) close()
        else show({ kind: 'panel' })
        return
      }
      if (modal) return
      if (vectors[e.code]) {
        e.preventDefault()
        if (!keys.current.has(e.code)) {
          pending.current = undefined
          keys.current.add(e.code)
          sync()
        }
        return
      }
      if (e.repeat) return
      switch (e.code) {
        case 'ShiftLeft':
        case 'ShiftRight': {
          const multiplier = (s.hostSpeed % 3) + 1
          void send({ type: 'speed', multiplier })
          break
        }
        case 'KeyE':
          interact(near)
          break
        case 'KeyH':
          release()
          break
        case 'Space':
          e.preventDefault()
          void send({ type: 'jump' })
          break
        case 'Enter':
        case 'NumpadEnter':
          e.preventDefault()
          composer.current?.focus()
          break
      }
    }
    function up(e: KeyboardEvent) {
      if (keys.current.delete(e.code)) sync()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', stop)
    }
  })
  return (
    <main
      className={
        'game ' +
        (s.controls?.agents.length ? 'with-agents' : '') +
        (s.defense ? ' defending' : s.gomoku ? ' playing-gomoku' : '')
      }
    >
      <div className="hud">
        <strong>
          <MapPin />
          {roomInfo(s.mapId).name}
        </strong>
        {s.gomoku ? (
          <GomokuBar view={s.gomoku} play={chess.play} />
        ) : s.defense ? (
          <>
            <TurnBar view={s.defense} control={battle} />
            {battle.watching && <CameraBar view={s.defense} control={battle} />}
          </>
        ) : (
          <span>
            <Weather />
            {weatherNames[weather]} <small>{weatherStatus(s.climate)}</small>
          </span>
        )}
        {!s.gomoku && <div className="grow" />}
        {home && (
          <button onClick={() => show({ kind: 'panel' })}>
            <SlidersHorizontal />
            指令面板 <kbd>Tab</kbd>
          </button>
        )}
        <button onClick={leave}>
          <House />
          主菜单
        </button>
      </div>
      {!!s.controls?.agents.length && (
        <AgentBar s={s} open={(id) => show({ kind: 'agent', id })} flash={flash} />
      )}
      <div className="viewport" ref={canvas} onWheel={(e) => adjust(-Math.sign(e.deltaY))} />
      {s.defense && <DefensePanel view={s.defense} roster={s.roster} control={battle} />}
      {s.gomoku && <GomokuPanel view={s.gomoku} roster={s.roster} play={chess.play} />}
      {!s.gomoku && s.banner && !(s.chatBanner && broadcast.enabled) && (
        <div className="banner">{s.banner}</div>
      )}
      {home && broadcast.enabled && (
        <Ticker s={s} seconds={broadcast.seconds} paused={!!modal || !!(s.banner && !s.chatBanner)} />
      )}
      {notice && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
      {home && (
        <div className="hint">
          {near && (
            <button onClick={() => interact(near)}>
              <kbd>E</kbd>
              {near.actions.length === 1 && near.actions[0] === 'stand_up'
                ? '起身'
                : near.id === GOMOKU_TABLE
                  ? '五子棋 · 选座'
                  : near.name +
                    ' · ' +
                    (near.actions.length === 1
                      ? (near.labels?.[near.actions[0]] ?? actionNames[near.actions[0]])
                      : '互动')}
            </button>
          )}
          {held && (
            <button onClick={release}>
              <Hand />
              {me.following ? '跟随中' : '领路 · ' + (me.partners?.length ?? 1) + ' 人'} ·{' '}
              {(me.partners?.length ?? 0) > 1 ? '全部松手' : '松手'} <kbd>H</kbd>
            </button>
          )}
        </div>
      )}
      <div className="hud bottom">
        {s.gomoku ? null : s.defense ? (
          <button className="leave-battle" onClick={() => battle.command('exit')}>
            {battle.watching ? '退出观战' : '退出副本'}
          </button>
        ) : (
          <button
            onClick={() => {
              stop()
              show({ kind: 'user', tab: 0 })
            }}
            title="消息 · 快捷控制 · 箱庭连接图 (M) · 背包 (B) · 主线任务"
            aria-keyshortcuts="R"
          >
            <MessageCircle />
            用户控制器 <kbd>R</kbd>
          </button>
        )}
        <ChatBar
          key={home ? 'home' : s.mapId}
          s={s}
          speech={speech}
          blocked={!!modal}
          input={composer}
          send={send}
          stop={stop}
          flash={flash}
        />
        {s.gomoku ? null : s.defense ? (
          <div className="guide">
            {!battle.watching && (
              <>
                <kbd>WASD</kbd>移动
              </>
            )}
            滚轮缩放
          </div>
        ) : (
          <div className="guide">
            <kbd>WASD</kbd>移动 <kbd>Space</kbd>跳跃 <kbd>E</kbd>互动
          </div>
        )}
      </div>
      {!modal && s.controls?.approvals[0] && (
        <ApprovalCard
          floating
          count={s.controls.approvals.length}
          key={s.controls.approvals[0].approvalId}
          item={s.controls.approvals[0]}
          flash={flash}
        />
      )}
      {modal?.kind === 'roles' && <RolePicker roles={consoleRoles ?? []} send={send} close={close} />}
      {modal?.kind === 'seats' && <SeatPicker seats={chess.seats ?? []} join={chess.join} close={close} />}
      {modal?.kind === 'user' && (
        <UserPanel
          s={s}
          tab={modal.tab}
          set={(tab) => show({ kind: 'user', tab })}
          broadcast={broadcast}
          send={send}
          close={close}
        />
      )}
      {modal?.kind === 'fishing' && <Fishing s={s} close={close} target={modal.target} />}
      {modal?.kind === 'agent' && <Observer s={s} id={modal.id} close={close} flash={flash} />}
      {modal?.kind === 'panel' && <Commands s={s} send={send} close={close} />}
      {modal?.kind === 'fridge' && <Fridge s={s} memo={modal.memo} send={send} close={close} />}
      {modal?.kind === 'computer' && <Computer s={s} files={modal.files} send={send} close={close} />}
      {modal?.kind === 'gallery' && (
        <Gallery s={s} display={display} painting={modal.painting} send={send} close={close} />
      )}
      {modal?.kind === 'read' && (
        <Dialog title={modal.title} close={close}>
          <div className="reading">{modal.text}</div>
        </Dialog>
      )}
      {options && (
        <InteractionMenu
          target={options}
          slots={s.inventory}
          close={close}
          act={(action, itemId) => act(options, action, itemId)}
        />
      )}
      {(modal?.kind === 'talk' || modal?.kind === 'write_note') && (
        <Dialog title={modal.target.name + ' · ' + actionNames[modal.kind]} close={close}>
          <form
            className="draft"
            onSubmit={async (e) => {
              e.preventDefault()
              if (
                await send({
                  type: 'interact',
                  target: modal.target.id,
                  action: modal.kind as 'talk' | 'write_note',
                  text: draft,
                })
              )
                close()
            }}
          >
            <textarea
              autoFocus
              rows={4}
              value={draft}
              maxLength={300}
              placeholder={modal.target.placeholder ?? '写点什么…'}
              aria-label="输入内容"
              onChange={(e) => write(e.target.value)}
            />
            <button className="primary" disabled={!draft.trim()}>
              <MessageCircle />
              {modal.kind === 'talk' ? '发送' : '贴上留言'}
            </button>
          </form>
        </Dialog>
      )}
    </main>
  )
}
