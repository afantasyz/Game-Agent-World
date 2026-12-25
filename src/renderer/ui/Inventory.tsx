import { useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { bagSize, type ItemSlot } from '../../shared/items'
import { itemInfo } from '../game/catalog'
import { itemArt } from '../game/itemArt'
import type { Dispatch } from './Commands'
import './inventory.css'

export function ItemIcon({ id }: { id: string }) {
  const { icon, renderMode } = itemInfo(id)
  const [failed, fail] = useState<string>()
  const ref = useRef<HTMLCanvasElement>(null)
  const src = icon !== failed ? icon : undefined
  useEffect(() => {
    if (!src && ref.current) itemArt(id, ref.current)
  }, [id, src])
  return src ? (
    <img
      className="item-icon"
      alt=""
      src={src}
      onError={() => fail(src)}
      style={{ imageRendering: renderMode === 'pixel' ? 'pixelated' : 'auto' }}
    />
  ) : (
    <canvas className="item-icon" aria-hidden ref={ref} width={96} height={96} />
  )
}

export function Cell({ itemId, count }: ItemSlot) {
  return (
    <>
      <ItemIcon id={itemId} />
      <span>{itemInfo(itemId).name}</span>
      <b>×{count}</b>
    </>
  )
}

export function InventoryView({ slots }: { slots: ItemSlot[] }) {
  return (
    <div className="records observed-bag">
      <small>
        已用 {slots.length} / {bagSize} 格
      </small>
      <div className="bag-grid">
        {slots.map((v) => (
          <div key={v.slot} className="bag-cell" title={itemInfo(v.itemId).description}>
            <Cell {...v} />
          </div>
        ))}
      </div>
    </div>
  )
}

function Details({ itemId, total, send }: { itemId: string; total: number; send: Dispatch }) {
  const item = itemInfo(itemId)
  const [dropping, confirm] = useState(false),
    [count, choose] = useState(1),
    [busy, setBusy] = useState(false)
  const max = Math.min(9, total)
  const n = Math.min(count, max)
  async function act(op: 'use' | 'drop') {
    if (busy) return
    setBusy(true)
    try {
      if (await send({ type: 'inventory', op, item_id: itemId, ...(op === 'drop' ? { count: n } : {}) })) {
        confirm(false)
        choose(1)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="bag-detail">
      <ItemIcon id={itemId} />
      <div>
        <strong>
          {item.name} ×{total}
        </strong>
        <p>{item.description}</p>
      </div>
      <div className="bag-actions">
        {dropping ? (
          <>
            <label>
              丢弃
              <select aria-label="丢弃数量" value={n} onChange={(e) => choose(Number(e.target.value))}>
                {Array.from({ length: max }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} 件
                  </option>
                ))}
              </select>
              ？
            </label>
            <button onClick={() => confirm(false)}>取消</button>
            <button disabled={busy} className="bag-discard" onClick={() => act('drop')}>
              确认丢弃
            </button>
          </>
        ) : (
          <>
            {!item.missing && (
              <button className="primary" disabled={busy} onClick={() => act('use')}>
                {item.consumable ? (['drink', 'food'].includes(item.category) ? '品尝' : '使用') : '欣赏'}
              </button>
            )}
            <button onClick={() => confirm(true)} disabled={busy}>
              <Trash2 />
              丢弃
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export function Inventory({ slots, send }: { slots: ItemSlot[]; send: Dispatch }) {
  const [selected, select] = useState<number>()
  const current = slots.find((s) => s.slot === selected) ?? slots[0]
  return (
    <div className="bag">
      <div className="line">
        <strong>随身物品</strong>
        <small>
          已用 {slots.length} / {bagSize} 格
        </small>
      </div>
      <div className="bag-grid">
        {Array.from({ length: bagSize }, (_, i) => {
          const s = slots.find((v) => v.slot === i)
          if (!s) return <div aria-hidden key={i} className="bag-cell empty" />
          return (
            <button
              key={i}
              className="bag-cell"
              onClick={() => select(i)}
              title={itemInfo(s.itemId).name}
              aria-pressed={current === s}
            >
              <Cell {...s} />
            </button>
          )
        })}
      </div>
      {current ? (
        <Details
          key={current.itemId}
          itemId={current.itemId}
          send={send}
          total={slots.reduce((sum, s) => (s.itemId === current.itemId ? sum + s.count : sum), 0)}
        />
      ) : (
        <p className="bag-empty">背包还是空的，去茶几拿颗小橘子吧。</p>
      )}
    </div>
  )
}
