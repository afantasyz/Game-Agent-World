import { useEffect, useState } from 'react'
import { Backpack, Refrigerator, StickyNote } from 'lucide-react'
import { FRIDGE } from '../../shared/furniture'
import { bagSize, type ItemSlot } from '../../shared/items'
import type { Snapshot } from '../../shared/model'
import { itemInfo, rooms } from '../game/catalog'
import { message } from '../errors'
import { Dialog, type Dispatch } from './Commands'
import { Cell } from './Inventory'
import './furniture.css'

export type FurnitureProps = { s: Snapshot; close: () => void; send: Dispatch }

// Protect unfinished edits on Escape, backdrop click and the title-bar X.
export function useEditor(close: () => void, dirty: boolean) {
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const discard = () => !dirty || window.confirm('有未保存的更改，确定放弃吗？')
  function exit() {
    if (!busy && discard()) close()
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.code !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      e.preventDefault()
      if (!e.repeat) exit()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  })
  async function run(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    report('')
    try {
      await work()
    } catch (e) {
      report(message(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, report, discard, exit, run }
}

export function Fridge({ s, close, send, memo }: FurnitureProps & { memo: string }) {
  const [busy, setBusy] = useState(false)
  const target = s.near.find((t) => t.id === FRIDGE)
  const capacity = rooms.kitchen_dining.props.find((p) => p.id === FRIDGE)!.storageCapacity!
  const stored = (target?.storage_items ?? []).map(({ slot, item_id, count }) => ({
    slot,
    itemId: item_id,
    count,
  }))
  function grid(slots: ItemSlot[], size: number, taking: boolean) {
    const label = taking ? '取出' : '存入'
    const Icon = taking ? Refrigerator : Backpack
    return (
      <section className={taking ? 'cool-box' : 'warm-box'}>
        <div className="line">
          <strong>
            <Icon />
            {taking ? '冰箱' : '背包'} · {label}
          </strong>
          <small>
            {slots.length} / {size}
          </small>
        </div>
        <div className="bag-grid">
          {Array.from({ length: size }, (_, i) => {
            const v = slots.find((e) => e.slot === i)
            if (!v) return <div key={i} aria-hidden className="bag-cell empty" />
            const name = itemInfo(v.itemId).name
            return (
              <button
                key={i}
                className="bag-cell"
                disabled={busy || !target}
                title={label + name}
                aria-label={label + name + '，本格 ' + v.count + ' 件'}
                onClick={async (e) => {
                  setBusy(true)
                  try {
                    await send({
                      type: 'interact',
                      target: FRIDGE,
                      action: taking ? 'take_item' : 'place_item',
                      slot: i,
                      item_id: v.itemId,
                      count: e.shiftKey ? Math.min(9, v.count) : 1,
                    })
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <Cell {...v} />
              </button>
            )
          })}
        </div>
      </section>
    )
  }
  return (
    <Dialog title="奶油小冰箱 · 储物柜" close={close} className="storage-window">
      <div className="cold-room">
        <div className="fridge-note">
          <StickyNote />
          <span className="grow">{memo}</span>
          <button
            disabled={!target}
            onClick={() => void send({ type: 'interact', target: FRIDGE, action: 'inspect_fx' })}
          >
            观察
          </button>
        </div>
        {target ? (
          <div className="storage-columns">
            {grid(stored, capacity, true)}
            {grid(s.inventory, bagSize, false)}
          </div>
        ) : (
          <p role="status">已离开冰箱，请靠近后再试。</p>
        )}
        <small>点击存取 1 件，按住 Shift 点击可一次存取本格最多 9 件。</small>
      </div>
    </Dialog>
  )
}
