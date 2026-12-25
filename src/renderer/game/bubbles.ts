type Size = { width: number; height: number }
export type BubbleRect = Size & { left: number; top: number }
const gap = 8
// Match 20px line height, 8px vertical padding and 2px border in game.css.
// Only pay a layout read when the text or viewport dimensions change.
export function bubbleLimits(view: Size) {
  const width = Math.max(1, view.width - 2 * gap),
    height = Math.max(1, view.height - 2 * gap)
  return {
    width: Math.min(width, 372),
    height,
    lines: Math.max(1, Math.min(14, Math.floor((height - 20) / 20))),
  }
}
const sizes = new WeakMap<HTMLElement, Size & { vw: number; vh: number }>()
export function measureBubble(node: HTMLElement, text: string, view: Size): Size {
  const cached = sizes.get(node)
  if (cached && node.textContent === text && cached.vw === view.width && cached.vh === view.height)
    return cached
  const limits = bubbleLimits(view)
  node.textContent = text
  node.style.maxWidth = limits.width + 'px'
  node.style.maxHeight = limits.height + 'px'
  node.style.webkitLineClamp = String(limits.lines)
  const size = { width: node.offsetWidth, height: node.offsetHeight, vw: view.width, vh: view.height }
  sizes.set(node, size)
  return size
}

// Prefer above the speaker, then below. At a crowded edge, consider the
// actual boundaries of earlier balloons instead of looping by fixed strides.
export function placeBubble(
  view: Size,
  size: Size,
  x: number,
  head: number,
  feet: number,
  occupied: BubbleRect[],
): BubbleRect {
  const { width, height } = size
  const clamp = (v: number, max: number) => Math.max(gap, Math.min(Math.round(v), max - gap))
  const left = clamp(x - width / 2, view.width - width)
  const above = head - height - gap,
    below = feet + gap
  const ideal = above < gap && below + height + gap <= view.height ? below : above
  const top = clamp(ideal, view.height - height)
  let best = { left, top, width, height },
    cost = Infinity
  function tryAt(x: number, y: number) {
    const l = clamp(x, view.width - width),
      t = clamp(y, view.height - height)
    let overlap = 0
    for (const b of occupied) {
      const dx = Math.min(l + width, b.left + b.width) - Math.max(l, b.left) + gap
      const dy = Math.min(t + height, b.top + b.height) - Math.max(t, b.top) + gap
      if (dx > 0 && dy > 0) overlap += dx * dy
    }
    const score = overlap * 10000 + Math.abs(l - left) + Math.abs(t - top)
    if (score < cost) {
      best = { left: l, top: t, width, height }
      cost = score
    }
  }
  tryAt(left, top)
  if (!cost) return best
  tryAt(left, below)
  for (const b of occupied) {
    tryAt(left, b.top - height - gap)
    tryAt(left, b.top + b.height + gap)
    tryAt(b.left - width - gap, top)
    tryAt(b.left + b.width + gap, top)
  }
  return best
}
