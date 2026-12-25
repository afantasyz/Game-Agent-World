import { perceptionTTL, type SenseLevel } from '../perception'
import { HOST, type Template } from '../../shared/model'
import type { IdleReport, WatchView } from '../../shared/agents'
import type { WakeCondition } from '../../core/tools/schema'
import type { Restock } from '../../core/world/supplies'
import { matches, matchesRestock } from '../../core/tools/conditions'
import { wakeReason, type Delivery } from '../../core/mailbox'

type Subscription = {
  conditions: WakeCondition[]
  deadline: number
  afterSeq: number
  intent?: string
}
export type Trigger = {
  condition: WakeCondition | { type: 'deadline' }
  time: number
  event_seq?: number
  prop_id?: string
  item_id?: string
}
export type Wake = {
  priority: 0 | 1 | 2 | 3
  reason: string
  previews: string[]
  due: number
  count: number
  player: boolean
  trigger?: Trigger
  expires?: number
}
type Slot = {
  last?: number
  lastResume?: number
  streak: number
  pending?: Wake
  busy: boolean
  fused: boolean
  fusedUntil?: number
  alarm?: { due: number; reason: string; kind: '闹钟' | '巡检' }
  subscription?: Subscription
}

export class WakeupScheduler {
  fuseMinutes = 5
  paused = false
  playerOnly = false
  private slots = new Map<string, Slot>()
  slot(id: string) {
    if (!this.slots.has(id)) this.slots.set(id, { streak: 0, busy: false, fused: false })
    return this.slots.get(id)!
  }
  clear(id: string, forget = false) {
    const slot = this.slot(id)
    slot.pending = undefined
    slot.alarm = undefined
    if (forget) slot.subscription = undefined
  }
  reset(id: string) {
    const slot = this.slot(id)
    slot.streak = 0
    slot.lastResume = undefined
    slot.fused = false
    slot.fusedUntil = undefined
  }
  // The wall clock also runs while paused/offline, without waking anyone.
  recover(id: string, now: number) {
    const slot = this.slots.get(id)
    if (slot?.fused && slot.fusedUntil !== undefined && now >= slot.fusedUntil) this.reset(id)
  }
  // A blocked request never extends the recovery clock or seeds a replay.
  private blocked(id: string, t: Template, now: number) {
    const slot = this.slot(id)
    if (slot.fused) this.recover(id, now)
    if (slot.fused) return true
    if (slot.streak < (t.guard ? t.limit : 100)) return false
    slot.fused = true
    slot.fusedUntil = now + this.fuseMinutes * 60000
    if (!slot.pending?.player) slot.pending = undefined
    return true
  }
  // A peer resuming a live turn is a new decision too, even though take()
  // wasn't called. Charge once per admitted batch, never once per message.
  resumeAt(id: string, t: Template, now: number, ambient = false) {
    if (this.paused || this.playerOnly || this.blocked(id, t, now)) return Infinity
    const slot = this.slot(id)
    return (
      Math.max(slot.last ?? -Infinity, slot.lastResume ?? -Infinity) +
      (ambient ? Math.max(20, t.cooldown) : t.cooldown) * 1000
    )
  }
  resumed(id: string, now: number) {
    const slot = this.slot(id)
    slot.streak++
    slot.lastResume = now
  }
  watch(id: string, t: Template, now = Date.now()): WatchView | undefined {
    const { subscription, last, fused } = this.slot(id)
    if (!subscription) return
    const restrictions: WatchView['restrictions'] = []
    if (this.paused) restrictions.push('paused')
    if (this.playerOnly) restrictions.push('player_only')
    if (fused) restrictions.push('fused')
    const until = (last ?? -Infinity) + t.cooldown * 1000
    if (until > now) restrictions.push('cooldown')
    return {
      wake_when: subscription.conditions,
      deadline: subscription.deadline,
      restrictions,
      ...(until > now ? { cooldown_until: until } : {}),
    }
  }
  idle(id: string, t: Template, report?: IdleReport, now = Date.now(), afterSeq = 0) {
    const slot = this.slot(id)
    slot.alarm = undefined
    // A normal poke/turn is not a new registration. In particular it must
    // not restart the old fallback clock, even when this turn auto-idles.
    if (report?.watch_policy === 'clear' || report?.wake_when?.length === 0) slot.subscription = undefined
    else if (report?.wake_when?.length) {
      slot.subscription = {
        conditions: report.wake_when,
        afterSeq,
        deadline: now + (report.wake_after_seconds ?? 3600) * 1000,
        intent: report.next_intent,
      }
      return
    }
    if (slot.subscription && !report?.wake_after_seconds) return
    const seconds = report?.wake_after_seconds ?? (t.patrolMinutes ?? 0) * 60
    // The adapter may still be closing. take() blocks re-entry until finish().
    if (!seconds || slot.pending || slot.fused || this.paused || this.playerOnly) return
    slot.alarm = {
      due: now + seconds * 1000,
      kind: report?.wake_after_seconds ? '闹钟' : '巡检',
      reason: report?.wake_after_seconds
        ? '定时闹钟到期（上次意图：' + (report.next_intent || '未填写') + '）'
        : '定时巡检',
    }
  }
  // Consume one whole OR-group, not individual matches. Busy turns can carry
  // this trigger alongside an unread delivery without enqueuing twice.
  match(item: Delivery, t: Template, now = Date.now()): Trigger | undefined {
    const { id, event } = item
    const slot = this.slot(id),
      sub = slot.subscription
    if (!sub || this.paused || event.actor === id || event.seq <= sub.afterSeq || event.at >= sub.deadline)
      return
    const player = event.actor === HOST && event.type !== 'weather' && item.wake
    if (!player && this.playerOnly) return
    const condition = sub.conditions.find((c) => matches(c, item))
    if (!condition) return
    if (!player && this.blocked(id, t, now)) return
    slot.subscription = undefined
    return { condition, time: event.at, event_seq: event.seq }
  }
  receive(
    item: Delivery,
    t: Template,
    now = Date.now(),
    trigger: Trigger | null | undefined = this.match(item, t, now),
  ) {
    const { event, id, preview } = item
    if (event.actor === id) return
    const priority = event.type === 'weather' ? 2 : item.priority
    if (!trigger && (!item.wake || (priority === 2 && !t.sensitive))) return
    const player = event.actor === HOST && event.type !== 'weather' && item.wake
    const area = trigger && item.areaChange
    const reason = area
      ? area === 'actor_enter_area'
        ? '等候的伙伴进入房间'
        : '等候的伙伴离开房间'
      : wakeReason(item)
    this.add(
      id,
      t,
      trigger && priority !== 0 ? 1 : priority,
      reason,
      area ? '' : preview,
      player,
      now,
      trigger ?? undefined,
    )
  }
  restock(id: string, t: Template, signal: Restock, now = Date.now()) {
    const slot = this.slot(id),
      sub = slot.subscription
    if (!sub || now >= sub.deadline || this.paused || this.playerOnly || slot.busy) return
    const condition = sub.conditions.find((c) => matchesRestock(c, signal))
    if (!condition) return
    if (this.blocked(id, t, now)) return
    slot.subscription = undefined
    this.add(id, t, 1, '身边的物品已补货', '', false, now, {
      condition,
      time: now,
      prop_id: signal.propId,
      item_id: signal.itemId,
    })
  }
  perceive(id: string, t: Template, actor: string, level: SenseLevel, now = Date.now()) {
    const slot = this.slot(id)
    if (actor === id || slot.busy || level === 'S2' || (level === 'S1' && !t.sensitive)) return
    const player = actor === HOST
    const priority = level === 'S1' ? 2 : player ? 0 : 1
    // A glance is less urgent than an explicit user command: even a P0
    // proximity signal respects the cooldown. Do not wake for expired facts.
    const cooldown = (priority === 2 ? Math.max(20, t.cooldown) : t.cooldown) * 1000
    const due = Math.max(now + (priority ? 2000 : 0), (slot.last ?? -Infinity) + cooldown)
    if (due >= now + perceptionTTL || (slot.pending && slot.pending.priority <= priority)) return
    this.add(id, t, priority, level === 'S0' ? '贴身感知' : '邻域变化', '', player, now, undefined, due)
  }
  manual(id: string, t: Template, now = Date.now()) {
    this.add(id, t, 0, '用户手动唤醒', '', true, now)
  }
  private add(
    id: string,
    t: Template,
    priority: Wake['priority'],
    reason: string,
    preview: string,
    player: boolean,
    now: number,
    trigger?: Trigger,
    senseDue?: number,
  ) {
    const slot = this.slot(id)
    if (this.paused || (this.playerOnly && !player)) return
    if (player) this.reset(id)
    else if (this.blocked(id, t, now)) return
    slot.alarm = undefined
    const prev = slot.pending
    const incoming = {
      priority,
      reason,
      player,
      due: senseDue ?? now + (priority === 0 || priority === 3 ? 0 : 2000),
    }
    const winner =
      prev && (prev.priority < priority || (prev.priority === priority && prev.player && !player))
        ? prev
        : incoming
    const previews = [...(prev?.previews ?? []), preview].filter(Boolean).slice(-4)
    slot.pending = {
      ...winner,
      previews,
      expires:
        senseDue !== undefined && (!prev || prev.expires !== undefined) ? now + perceptionTTL : undefined,
      count: (prev?.count ?? 0) + 1,
      trigger: trigger ?? prev?.trigger,
    }
  }
  // A live action can receive the deadline instead of scheduling a second
  // model turn. Keep it pending while paused, muted, fused or cooling down.
  resumeDeadline(id: string, t: Template, now: number, until: number): Trigger | undefined {
    const slot = this.slot(id)
    const sub = slot.subscription
    if (!sub || sub.deadline > Math.min(now, until) || this.resumeAt(id, t, now) > now) return
    slot.subscription = undefined
    this.resumed(id, now)
    return { condition: { type: 'deadline' }, time: sub.deadline }
  }
  // Only polled by the runtime when the resident is idle.
  take(id: string, t: Template, now = Date.now()) {
    const slot = this.slot(id)
    if (slot.busy || this.paused) return
    if (slot.fused) {
      this.recover(id, now)
      if (slot.fused) return
      // An idle actor may have no alarm after a fuse. Restart the ordinary
      // patrol, not an extra model turn. Existing subscriptions keep deadlines.
      if (!slot.pending && !slot.alarm && !slot.subscription) this.idle(id, t, undefined, now)
    }
    if (slot.pending?.expires !== undefined && slot.pending.expires <= now) slot.pending = undefined
    const sub = slot.subscription
    if (sub && now >= sub.deadline && !this.playerOnly) {
      if (this.blocked(id, t, now)) return
      slot.subscription = undefined
      this.add(id, t, 3, '等待条件到期' + (sub.intent ? ' · ' + sub.intent : ''), '', false, sub.deadline, {
        condition: { type: 'deadline' },
        time: sub.deadline,
      })
    }
    let wake = slot.pending
    if (!wake && slot.alarm && now >= slot.alarm.due && !slot.fused && !this.playerOnly)
      wake = { ...slot.alarm, player: false, priority: 3, count: 1, previews: [] }
    if (!wake) return
    if (this.playerOnly && !wake.player) {
      this.clear(id)
      return
    }
    const cooldown = wake.priority === 2 ? Math.max(20, t.cooldown) : t.cooldown
    if (
      now < wake.due ||
      (wake.priority !== 0 && slot.last !== undefined && now < slot.last + cooldown * 1000)
    )
      return
    this.clear(id)
    if (!wake.player && this.blocked(id, t, now)) return
    if (!wake.player) this.resumed(id, now)
    slot.busy = true
    return wake
  }
  finish(id: string, now = Date.now()) {
    const slot = this.slot(id)
    slot.busy = false
    slot.last = now
  }
}
