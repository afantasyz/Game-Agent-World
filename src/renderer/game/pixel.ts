export function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
export function pen(c: HTMLCanvasElement, seed = 113) {
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingEnabled = false
  const rand = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 4294967296) * n)
  }
  const pick = (colors: string[]) => colors[rand(colors.length)]
  function box(color: string, x: number, y: number, w = 1, h = 1) {
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
  }
  function oval(color: string, x: number, y: number, rx: number, ry = rx) {
    for (let i = -ry; i <= ry; i++) {
      const d = Math.round(rx * Math.sqrt(1 - (i / (ry + 0.3)) ** 2))
      box(color, x - d, y + i, 2 * d + 1)
    }
  }
  function line(color: string, x: number, y: number, u: number, v: number, size = 1) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(u - x), Math.abs(v - y))))
    for (let i = 0; i <= steps; i++)
      box(color, x + (i * (u - x)) / steps, y + (i * (v - y)) / steps, size, size)
  }
  function frame(color: string, x: number, y: number, w: number, h: number, r = 1) {
    box(color, x + r, y, w - 2 * r, h)
    box(color, x, y + r, w, h - 2 * r)
  }
  function star(color: string, x: number, y: number, r = 2) {
    box(color, x - r, y, r * 2 + 1)
    box(color, x, y - r, 1, r * 2 + 1)
    if (r > 2) box(color, x - 1, y - 1, 3, 3)
  }
  function glow(x: number, y: number, r: number, color: string) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, color)
    g.addColorStop(1, color.slice(0, 7) + '00')
    ctx.fillStyle = g
    ctx.fillRect(x - r, y - r, r * 2, r * 2)
  }
  return { ctx, box, oval, frame, line, star, glow, rand, pick }
}
export function shade(color: string, delta: number) {
  return (
    '#' +
    color
      .slice(1)
      .match(/../g)!
      .map((ch) =>
        Math.min(255, Math.max(0, parseInt(ch, 16) + delta))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}
