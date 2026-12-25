import { GOMOKU_COLS } from '../../shared/gomoku'
import { canvas, pen } from './pixel'

type Ctx = CanvasRenderingContext2D

// Draw in room pixels. The board scales with the camera, not the 32 px navigation grid.
export const pitch = 26,
  origin = { x: 74, y: 42 }
const margin = 28
function surface(w: number, h: number, scale = 2) {
  const ctx = canvas(w * scale, h * scale).getContext('2d')!
  ctx.scale(scale, scale)
  return ctx
}

function panel(
  c: Ctx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string | CanvasGradient,
) {
  c.fillStyle = color
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fill()
}

function disc(c: Ctx, x: number, y: number, r: number, color: string | CanvasGradient) {
  c.fillStyle = color
  c.beginPath()
  c.arc(x, y, r, 0, Math.PI * 2)
  c.fill()
}

function stone(c: Ctx, x: number, y: number, r: number, white: boolean) {
  const g = c.createRadialGradient(x - r * 0.35, y - r * 0.45, 0, x, y, r)
  g.addColorStop(0, white ? '#ffffff' : '#778092')
  g.addColorStop(0.34, white ? '#fffdf3' : '#373b4a')
  g.addColorStop(0.85, white ? '#e6dbcb' : '#161623')
  g.addColorStop(1, white ? '#b7a190' : '#303045')
  disc(c, x + r * 0.07, y + r * 0.16, r * 1.03, '#48221960')
  disc(c, x, y + r * 0.04, r * 1.03, white ? '#74584b' : '#13101c')
  disc(c, x, y, r, g)
  disc(c, x - r * 0.35, y - r * 0.47, r * 0.14, '#ffffff80')
}

export function stoneArt(white: boolean) {
  const c = surface(28, 28, 3)
  stone(c, 14, 14, 11.3, white)
  return c.canvas
}

function bowl(c: Ctx, x: number, y: number, r: number, white: boolean) {
  disc(c, x, y + r * 0.18, r * 1.04, '#230f2380')
  disc(c, x, y, r * 1.04, '#47212a')
  disc(c, x, y - r * 0.06, r * 0.97, '#e8ac62')
  disc(c, x, y - r * 0.06, r * 0.86, '#6a3830')
  disc(c, x, y, r * 0.82, '#371d29')
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3
    stone(c, x + r * 0.56 * Math.cos(a), y + r * 0.56 * Math.sin(a), r * 0.29, white)
  }
  stone(c, x, y, r * 0.32, white)
}

// 256×160, bottom-aligned on the 2×1 study furniture footprint.
export function gomokuTableArt() {
  const c = surface(64, 40, 4)
  for (const x of [5, 51]) {
    panel(c, x, 23, 8, 16, 2.5, '#603530')
    panel(c, x + 1, 24, 4, 14, 2, '#c87941')
    panel(c, x, 33, 8, 2, 0.5, '#f2b257')
  }
  panel(c, 1, 4, 62, 28, 5, '#572b2a')
  panel(c, 2, 5, 60, 25, 4, '#ac5631')
  panel(c, 1, 2, 62, 25, 5, '#80412f')
  panel(c, 2, 3, 60, 22, 4, '#ffdb98')
  panel(c, 3, 4, 58, 20, 3, '#dd9051')
  panel(c, 16, 1, 32, 24, 2, '#88482a')
  panel(c, 17, 1, 30, 22, 1.5, '#ffe1a1')
  for (let i = 0; i < 9; i++) {
    panel(c, 20 + i * 3, 4, 0.48, 16, 0, '#9b5838')
    panel(c, 20, 4 + i * 2, 24, 0.48, 0, '#9b5838')
  }
  for (const [x, y, w] of [
    [26, 9, 0],
    [29, 12, 0],
    [32, 15, 0],
    [29, 8, 1],
    [32, 11, 1],
    [38, 12, 1],
  ])
    stone(c, x, y, 1.8, !!w)
  bowl(c, 10, 15, 5, false)
  bowl(c, 54, 11, 5, true)
  return c.canvas
}

function grain(c: Ctx, w: number, h: number) {
  const { rand } = pen(c.canvas)
  for (let i = 0; i < h; i++) {
    const x = rand(w + 100) - 100,
      length = rand(w / 2) + 75
    c.beginPath()
    c.moveTo(x, i)
    c.bezierCurveTo(x + length / 3, i + rand(11) - 5, x + (2 * length) / 3, i - 5, x + length, i)
    c.strokeStyle = i % 3 ? '#8c402612' : '#ffeda523'
    c.lineWidth = 0.4 + rand(10) / 9
    c.stroke()
  }
}

// A dark lacquer desk with a stitched green runner and two small stone bowls.
export function gomokuRoomArt() {
  const c = surface(512, 448)
  const glow = c.createRadialGradient(242, 168, 120, 256, 224, 345)
  glow.addColorStop(0, '#ad6941')
  glow.addColorStop(0.75, '#7e4032')
  glow.addColorStop(1, '#402634')
  panel(c, 0, 0, 512, 448, 0, glow)
  grain(c, 512, 448)
  for (let y = 48; y < 448; y += 54) {
    panel(c, 0, y, 512, 1.6, 0, '#35182460')
    panel(c, 0, y + 1.6, 512, 1.1, 0, '#fbd39436')
  }
  for (let i = 0; i < 2; i++) {
    c.save()
    if (i) {
      c.translate(512, 448)
      c.rotate(Math.PI)
    }
    panel(c, 6, 0, 33, 448, 0, '#253235')
    panel(c, 7, 0, 31, 448, 0, '#375853')
    for (const x of [9, 35]) panel(c, x, 0, 0.8, 448, 0, '#c39b65')
    for (let y = 8; y < 448; y += 24) {
      disc(c, 22, y, 1.2, '#e5bc7f')
      c.fillStyle = '#c59f7250'
      c.beginPath()
      c.moveTo(22, y + 4)
      c.lineTo(28, y + 12)
      c.lineTo(22, y + 20)
      c.lineTo(16, y + 12)
      c.fill()
    }
    bowl(c, 22, 329, 18.5, !!i)
    stone(c, 27, 361, 6, !!i)
    stone(c, 16, 372, 6, !!i)
    c.restore()
  }
  return c.canvas
}

export function boardArt() {
  const c = surface(420, 420)
  const wood = c.createLinearGradient(20, 0, 339, 420)
  wood.addColorStop(0, '#ffdfa1')
  wood.addColorStop(0.48, '#efbe75')
  wood.addColorStop(0.72, '#f6ca85')
  wood.addColorStop(1, '#e5a761')
  panel(c, 0, 0, 420, 420, 10, '#522925')
  panel(c, 1.5, 1.5, 417, 416, 9, '#ba6b36')
  panel(c, 2, 1, 416, 414, 8, '#ffe8ae')
  panel(c, 3, 3, 414, 411, 8, wood)
  c.save()
  c.clip()
  grain(c, 420, 420)
  c.restore()
  const edge = 420 - margin
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.font = 'bold 11.5px sans-serif'
  c.fillStyle = '#643518'
  for (const [i, col] of [...GOMOKU_COLS].entries()) {
    const p = margin + i * pitch
    for (const label of [13.5, 405.5]) {
      c.fillText(col, p, label)
      c.fillText(String(i + 1), label, p)
    }
    c.beginPath()
    c.moveTo(p, margin)
    c.lineTo(p, edge)
    c.moveTo(margin, p)
    c.lineTo(edge, p)
    c.strokeStyle = '#774323'
    c.lineWidth = p === margin || p === edge ? 1.3 : 0.9
    c.stroke()
  }
  for (const [x, y] of [
    [3, 3],
    [11, 3],
    [7, 7],
    [3, 11],
    [11, 11],
  ])
    disc(c, margin + x * pitch, margin + y * pitch, 3, '#492818')
  return c.canvas
}

export const boardOffset = { x: origin.x - margin, y: origin.y - margin }
