import { useEffect, useState } from 'react'
import { actionNames, type Action, type Target } from '../../shared/model'
import type { ItemSlot } from '../../shared/items'
import { itemInfo } from '../game/catalog'
import { Dialog } from './Commands'
import { ItemIcon } from './Inventory'

type Picker = 'give_item' | 'place_item'
type Option = { label: string; itemId?: string; run: () => void; disabled?: boolean }
type Menu = {
  target: Target
  slots: ItemSlot[]
  act: (action: Action, itemId?: string) => void
  close: () => void
}

export function InteractionMenu({ target, slots, act, close }: Menu) {
  const [picker, pick] = useState<Picker>(),
    [page, turn] = useState(0)
  const options: Option[] = []
  function change(action?: Picker) {
    pick(action)
    turn(0)
  }
  if (picker) {
    const counts = new Map<string, number>()
    for (const { itemId, count } of slots) counts.set(itemId, (counts.get(itemId) ?? 0) + count)
    for (const [id, count] of counts) {
      const def = itemInfo(id)
      if (picker === 'give_item' ? def.giftable : def.placeable)
        options.push({ label: def.name + ' ×' + count, itemId: id, run: () => act(picker, id) })
    }
  } else {
    for (const action of target.actions) {
      if (action === 'take_item') {
        // The same item may be on the surface and in stock. Only offer it once.
        const listed = new Set<string>()
        for (const { item_id, name } of target.available_items ?? []) {
          if (listed.has(item_id)) continue
          listed.add(item_id)
          options.push({ label: '拿取' + name, itemId: item_id, run: () => act(action, item_id) })
        }
      } else if (action === 'place_item' || action === 'give_item') {
        const full = action === 'place_item' && !target.surface_free
        options.push({
          label: action === 'give_item' ? '赠礼' : full ? '摆放已满' : '摆放物品…',
          disabled: full,
          run: () => change(action),
        })
      } else options.push({ label: target.labels?.[action] ?? actionNames[action], run: () => act(action) })
    }
  }
  const pages = Math.ceil(options.length / 9),
    current = Math.max(0, Math.min(page, pages - 1))
  const choices = options.slice(current * 9, current * 9 + 9)
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        (e.target instanceof HTMLElement && e.target.closest('.approval-card'))
      )
        return
      if (picker && e.code === 'Escape') {
        e.preventDefault()
        change()
      } else if (/^(Digit|Numpad)[1-9]$/.test(e.code)) {
        e.preventDefault()
        const choice = choices[Number(e.code.at(-1)) - 1]
        if (choice && !choice.disabled) choice.run()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  return (
    <Dialog
      title={picker === 'give_item' ? '赠礼' : picker === 'place_item' ? '摆放到' + target.name : target.name}
      close={close}
    >
      <div className="choices item-choices">
        {choices.map(({ label, itemId, run, disabled }, i) => (
          <button key={i} disabled={disabled} onClick={run} aria-keyshortcuts={String(i + 1)}>
            <kbd>{i + 1}</kbd>
            {itemId && <ItemIcon id={itemId} />}
            {label}
          </button>
        ))}
        {!choices.length && (
          <small>
            {picker
              ? '背包里没有可' + (picker === 'give_item' ? '赠送' : '摆放') + '的物品'
              : '暂时没有可拿取的物品'}
          </small>
        )}
        {(picker || pages > 1) && (
          <div className="line">
            {picker && <button onClick={() => change()}>返回</button>}
            {pages > 1 && (
              <>
                <button disabled={!current} onClick={() => turn(current - 1)}>
                  上一页
                </button>
                <small>
                  {current + 1} / {pages}
                </small>
                <button disabled={current + 1 >= pages} onClick={() => turn(current + 1)}>
                  下一页
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
