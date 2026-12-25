import { useEffect, useRef, useState } from 'react'
import { Crosshair, Eye, Focus, HeartPulse, Shield, Sparkles, Swords, Zap } from 'lucide-react'
import {
  BED_CONSOLE,
  GAME_CONSOLE,
  classes,
  jobs,
  phaseNames,
  roleNames,
  skills,
  type DefenseView,
  type Job,
  type RoleChoice,
  type SkillId,
} from '../../shared/defense'
import { HOST, type Point, type Snapshot, type Target } from '../../shared/model'
import { Dialog, type Dispatch } from './Commands'
import './defense.css'

const icons = { mage: Sparkles, archer: Crosshair, tank: Shield, producer: HeartPulse, spectator: Eye }
const specialties = {
  mage: '3×3 法阵 · 星陨',
  archer: '远程狙击 · 破甲',
  tank: '盾击 · 嘲讽 · 护盾',
  producer: '治疗 · 充能',
  spectator: '全图 · 跟随镜头',
}
const skillHelp = {
  cast: '射程 6 · 3×3 方形，38 伤害',
  attack: '射程 7 · 单体 50 伤害',
  ult: '消耗充能 · 星陨射程 7，菱形 85 伤害 / 贯星箭射程 8，130 破甲伤害',
  bash: '射程 2 · 盾击 25 伤害，锁定仇恨',
  taunt: '半径 5 格 · 强制吸引 2 回合',
  shield: '消耗充能 · 180 护盾，吸引 7 格，持续 3 回合',
  heal: '选队员 · 1 Token 回复 50% 最大生命',
  charge: '选队员 · 1 Token 赋予一次强化',
}
export function RolePicker({
  roles: choices,
  send,
  close,
}: {
  roles: NonNullable<Target['roles']>
  send: Dispatch
  close: () => void
}) {
  const roles = choices.filter((c): c is RoleChoice => Object.hasOwn(icons, c.role))
  const joining = useRef(false)
  async function join(choice?: RoleChoice) {
    if (!choice || choice.occupied_by || joining.current) return
    joining.current = true
    if (await send({ type: 'interact', target: BED_CONSOLE, action: 'minigame', text: choice.role })) close()
    joining.current = false
  }
  useEffect(() => {
    function pick(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
        return
      if (/^(Digit|Numpad)[1-5]$/.test(e.code)) {
        e.preventDefault()
        void join(roles[Number(e.code.at(-1)) - 1])
      }
    }
    window.addEventListener('keydown', pick)
    return () => window.removeEventListener('keydown', pick)
  })
  return (
    <Dialog title="星屿守卫战 · 选择职业" close={close}>
      <div className="role-picker">
        {roles.map((choice, i) => {
          const { role, name, occupied_by } = choice
          const Icon = icons[role]
          return (
            <button
              key={role}
              disabled={!!occupied_by}
              onClick={() => join(choice)}
              aria-keyshortcuts={String(i + 1)}
            >
              <kbd>{i + 1}</kbd>
              <Icon />
              {name}
              <small title={occupied_by?.name}>
                {occupied_by ? '已选 · ' + occupied_by.name : specialties[role]}
              </small>
            </button>
          )
        })}
      </div>
    </Dialog>
  )
}

export function useDefense(view: DefenseView | undefined, send: Dispatch, flash: (text: string) => void) {
  const [aim, target] = useState<SkillId>(),
    [follow, track] = useState<Job>(),
    [zoom, scale] = useState(1)
  const self = view?.fighters.find((f) => f.id === HOST)
  const watching = view?.role === 'spectator'
  const running = view?.phase === 'player_turn' || view?.phase === 'enemy_turn'
  const command = (text: string) => send({ type: 'interact', target: GAME_CONSOLE, action: 'minigame', text })
  useEffect(() => {
    target(undefined)
    track(undefined)
    scale(1)
  }, [view?.role])
  useEffect(() => {
    target(undefined)
  }, [view?.turnRevision, self?.can_act])
  useEffect(() => {
    if (follow && !view?.fighters.some((f) => f.role === follow)) {
      track(undefined)
      scale(1)
    }
  }, [follow, view])
  function camera(role?: Job) {
    track(role)
    scale(role ? 1.75 : 1)
  }
  function blocked(skill: SkillId) {
    return (
      !self?.can_act ||
      !!self.cd[skill] ||
      ((skill === 'ult' || skill === 'shield') && !self.charged) ||
      (self.role === 'producer' && !view?.tokens)
    )
  }
  function select(skill: SkillId) {
    if (blocked(skill)) return
    if (skill === 'taunt' || skill === 'shield') void command(skill)
    else target(aim === skill ? undefined : skill)
  }
  function hotkey(code: string) {
    if (!self || !view) return
    if (code === 'KeyQ' && self.can_move) void command('retreat')
    else if (/^(Digit|Numpad)[123]$/.test(code)) {
      const skill = jobs[self.role].skills[Number(code.at(-1)) - 1]
      if (skill) select(skill)
    }
  }
  function click(p: Point, id?: string) {
    if (!view || watching) return
    if (id === GAME_CONSOLE && !aim) {
      document.getElementById('defense-control')?.focus()
      return
    }
    if (!self?.hp || (!self.can_move && !self.can_act)) return
    const enemy = view.enemies.find((e) => e.id === id)
    const ally = view.fighters.find((f) => f.id === id)
    const skill = aim ?? (enemy && self.role !== 'producer' ? jobs[self.role].skills[0] : undefined)
    if (!skill) {
      if (!self.can_move) return flash('本回合已移动')
      void command('move ' + p.x + ' ' + p.y)
      return
    }
    if (!self.can_act) return flash('本回合已使用技能')
    const cast = (arg: string) =>
      void command(skill + ' ' + arg).then((ok) => {
        if (ok) target(undefined)
      })
    if (self.role === 'mage') cast(Math.round(enemy?.x ?? p.x) + ' ' + Math.round(enemy?.y ?? p.y))
    else if ((self.role === 'archer' || self.role === 'tank') && enemy) cast(enemy.id)
    else if (self.role === 'producer' && ally) cast(ally.id)
    else flash(self.role === 'producer' ? '点选队员或右侧血条' : '点选敌人')
  }
  return {
    aim,
    follow,
    zoom,
    watching,
    running,
    self,
    camera,
    select,
    hotkey,
    click,
    blocked,
    command,
    cancelAim: () => target(undefined),
    wheel: (d: number) => scale((z) => Math.min(3, Math.max(1, z + d * 0.25))),
  }
}
type Controller = ReturnType<typeof useDefense>
type Props = { view: DefenseView; control: Controller }
export function TurnBar({ view: b, control: c }: Props) {
  const self = c.self
  return (
    <>
      <strong className={'battle-turn ' + b.phase} aria-live="polite">
        {b.turn ? '第 ' + b.turn + ' 回合 · ' : ''}
        {phaseNames[b.phase]}
      </strong>
      {self && c.running && (
        <>
          <span className="battle-points">
            <small className={self.can_move ? 'ready' : ''}>
              {self.can_move ? '移动 ' + self.move_range + ' 格' : '移动已用'}
            </small>
            <small className={self.can_act ? 'ready' : ''}>{self.can_act ? '技能可用' : '技能已用'}</small>
          </span>
          <button disabled={!self.hp || self.acted} onClick={() => c.command('end')}>
            结束本回合
          </button>
          <button
            className="battle-force"
            disabled={b.phase !== 'player_turn'}
            onClick={() => {
              if (confirm('跳过全队剩余行动，进入敌方回合？')) void c.command('end_team ' + b.turnRevision)
            }}
          >
            结束我方回合
          </button>
        </>
      )}
    </>
  )
}
export function CameraBar({ view, control: c }: Props) {
  return (
    <div className="battle-camera" aria-label="观战镜头">
      <button aria-pressed={!c.follow} onClick={() => c.camera()} title="重置缩放">
        <Focus />
        全图
      </button>
      {classes.map((role) => (
        <button
          key={role}
          aria-pressed={c.follow === role}
          onClick={() => c.camera(role)}
          disabled={!view.fighters.some((f) => f.role === role)}
        >
          跟随{roleNames[role]}
        </button>
      ))}
    </div>
  )
}
export function DefensePanel({ view: b, control: c, roster }: Props & { roster: Snapshot['roster'] }) {
  const boss = b.enemies.find((e) => e.kind === 'boss'),
    self = c.self
  const [dismissed, dismiss] = useState(false)
  const ended = b.phase === 'defeat' || b.phase === 'victory'
  useEffect(() => dismiss(false), [b.phase])
  return (
    <section className="defense-panel" aria-label="实时战局">
      <div className="battle-heading">
        <strong>
          <Swords /> 第 {b.wave || 1} / 3 波
        </strong>
        <b title="生产者每轮 +1">✦ Token {b.tokens}/6</b>
      </div>
      <div className="battle-phase">
        <span>{c.watching ? '观战' : roleNames[b.role]}</span>
        <span>
          击败 {b.kills} · 剩余 {b.enemies.length}
        </span>
      </div>
      {boss && (
        <div className={'battle-boss' + (boss.shock_turn ? ' warning' : '')}>
          <div>
            <strong>{boss.shock_turn ? '敌方行动前引爆' : '暗夜星核领主'}</strong>
            <span>
              {boss.hp} / {boss.max}
            </span>
          </div>
          <progress value={boss.hp} max={boss.max} aria-label="Boss 生命" />
        </div>
      )}
      <div className="battle-team">
        {classes.map((role) => {
          const f = b.fighters.find((f) => f.role === role),
            Icon = icons[role]
          const clickable = !!(f?.hp && (c.aim === 'heal' || c.aim === 'charge'))
          return (
            <button
              key={role}
              className={'battle-member ' + role + (f?.id === HOST ? ' my-role' : '')}
              disabled={!clickable}
              onClick={() => f && c.click(f, f.id)}
              title={
                f
                  ? f.name +
                    ' · ' +
                    jobs[role].skills
                      .map((k) => skills[k].name + (f.cd[k] ? ' CD ' + f.cd[k] + ' 回合' : ''))
                      .join(' / ') +
                    (f.shield_turns ? ' · 护盾 ' + f.shield_turns + ' 回合' : '')
                  : '暂未选择'
              }
            >
              <Icon />
              <strong>{roleNames[role]}</strong>
              {f ? (
                <>
                  <span>{f.name}</span>
                  {c.running && !!f.hp && (
                    <small className={f.acted ? 'acted' : 'pending'}>{f.acted ? '已结束' : '待行动'}</small>
                  )}
                  {f.charged && <Zap className="charged" aria-label="已充能" />}
                  <b>
                    {f.shield > 0 && <em>+{f.shield}</em>}
                    {f.hp ? f.hp + '/' + f.max : '阵亡'}
                  </b>
                  <progress
                    aria-label={roleNames[role] + '生命'}
                    max={f.max}
                    value={f.hp}
                    className={f.hp / f.max < 0.35 ? 'low' : ''}
                  />
                </>
              ) : (
                <span>空席</span>
              )}
            </button>
          )
        })}
      </div>
      <div className="battle-feed">
        <div aria-label="临时战报">
          {b.reports
            .slice(-4)
            .reverse()
            .map((r, i) => (
              <p key={i}>{r}</p>
            ))}
        </div>
        {!!b.messages.length && (
          <div className="battle-chat" aria-label="队内消息">
            {b.messages
              .slice()
              .reverse()
              .map((m) => (
                <p key={m.seq}>
                  <b>
                    {roster.find((r) => r.id === m.sender)?.name ?? m.sender}
                    {m.scope === 'private' ? ' · 私聊' : ''}：
                  </b>
                  {m.content}
                </p>
              ))}
          </div>
        )}
      </div>
      {self && (
        <div className="battle-actions">
          {c.running && (
            <>
              {c.aim && (
                <button className="aim-hint" onClick={c.cancelAim}>
                  {self.role === 'mage' ? '选择落点' : self.role === 'producer' ? '选择队员' : '选择敌人'} ·
                  Esc 取消
                </button>
              )}
              <div className="battle-skills">
                {jobs[self.role].skills.map((skill, i) => {
                  const cd = self.cd[skill]
                  const label =
                    skill === 'ult' ? (self.role === 'archer' ? '贯星箭' : '星陨术') : skills[skill].name
                  return (
                    <button
                      key={skill}
                      disabled={c.blocked(skill)}
                      title={skillHelp[skill]}
                      onClick={() => c.select(skill)}
                      aria-pressed={c.aim === skill}
                      aria-keyshortcuts={String(i + 1)}
                    >
                      <kbd>{i + 1}</kbd>
                      {cd ? label + ' · ' + cd : label}
                    </button>
                  )
                })}
              </div>
            </>
          )}
          <div className="battle-buttons">
            {c.running ? (
              <>
                <button
                  disabled={!self.can_move || !b.enemies.length}
                  onClick={() => c.command('retreat')}
                  aria-keyshortcuts="Q"
                >
                  <kbd>Q</kbd>撤退
                </button>
                <button
                  id="defense-control"
                  onClick={() => {
                    if (confirm('取消全队本局挑战，返回准备区？')) void c.command('cancel')
                  }}
                >
                  取消挑战
                </button>
              </>
            ) : (
              <button id="defense-control" className="battle-start" onClick={() => c.command('start')}>
                {ended ? '再来一局' : '开始挑战'}
              </button>
            )}
          </div>
        </div>
      )}
      {ended && !dismissed && (
        <div className="battle-result" role="status">
          <Sparkles />
          <strong>{phaseNames[b.phase]}</strong>
          <p>
            抵达第 {b.wave} 波　·　击败 {b.kills} 只敌人
          </p>
          <button onClick={() => dismiss(true)}>查看战场</button>
        </div>
      )}
    </section>
  )
}
