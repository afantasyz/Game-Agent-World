import { drawDecor } from './homeDecor'
import { rooms } from '../game/catalog'
import type { Prop, Zone } from '../../shared/model'
import { canvas, pen, shade } from './pixel'

const ink = '#493141',
  walnut = '#764536',
  oak = '#aa6241',
  honey = '#d58c54',
  gold = '#ffcb73',
  ivory = '#fff1c8'
const colors: Record<string, string[]> = {
  living_room: ['#D8B48A', '#C9A173', '#5C4738', '#8F735B'],
  study_room: ['#B8936A', '#A57F58', '#433A3F', '#6E5D53'],
  kitchen_dining: ['#edca96', '#dcb480', '#97573c', '#c38b5a'],
  bedroom: ['#d8b3a2', '#c49e90', '#69526a', '#a78386'],
  courtyard: ['#88C070', '#74AE5E', '#8D99AE', '#D6C7B2'],
}
export function landscape(zone: Zone, tile?: HTMLImageElement) {
  const room = rooms[zone],
    w = room.width * 32,
    h = room.height * 32
  const [base, seam, top, wall] = colors[zone] ?? (room.indoor ? colors.living_room : colors.courtyard),
    yard = !room.indoor
  const c = canvas(w, h),
    { box, rand, pick, line, frame, ctx, star, oval } = pen(c)
  box(base, 0, 0, w, h)
  if (yard) {
    for (let j = 0; j < h; j += 8)
      for (let i = 0; i < w; i += 10) {
        const x = i + rand(10),
          y = j + rand(8)
        box(pick(['#92c675', '#82bb68', seam]), x, y, rand(7) + 2, 2)
        if (rand(6) === 0) {
          line(seam, x - 2, y - 2, x, y + 1)
          line('#5c995b', x + 1, y, x + 3, y - 3)
          box('#b6d777', x, y - 2, 1, 2)
          if (rand(9) === 0) star(pick(['#fff2ad', '#fffbee', '#ffc188']), x + 3, y - 4, 1)
        }
      }
    const [a, b, d, e] = room.path ?? [0, 0, 0, 0]
    for (let j = b * 32; j < (b + e) * 32; j += 16)
      for (let i = a * 32; i < (a + d) * 32; i += 32) {
        const x = i + rand(4) - 2,
          y = j + rand(3)
        frame('#73935e', x - 1, y + 1, 32, 17, 3)
        frame('#aca498', x, y, 31, 16, 3)
        frame(pick(['#CFC4B0', wall, '#dacea9']), x, y, 31, 14, 3)
        box('#f1dfbe', x + 3, y, 23)
        box('#bdaf9d', x + 6 + rand(10), y + 9, 4)
      }
    for (let x = 0; x < w; x += 32)
      for (const y of [0, h - 32]) {
        box('#53605e', x, y, 32, 32)
        frame('#666d79', x, y, 31, 31)
        frame(wall, x + 1, y + 8, 30, 19)
        frame(top, x + 1, y + 1, 30, 16)
        frame('#b9bec1', x + 1, y, 30, 13)
        box('#f5e2c4', x + 3, y + 1, 22)
        box('#989391', x + 2, y + 18, 27, 3)
      }
    for (let y = 0; y < h; y += 32)
      for (const x of [0, w - 32]) {
        box('#546161', x, y, 32, 32)
        frame(top, x + 1, y, 30, 31)
        frame('#b9bec1', x + 3, y + 1, 26, 25)
        box('#e2dae0', x + 5, y + 2, 20)
      }
    for (const x of [28, w - 36])
      for (let j = 0; j < 120; j++) {
        const y = rand(h)
        if (y < 30 || y > h - 40) continue
        oval(pick(['#558152', '#6c9b58', '#9abb59']), x + rand(9), y, rand(5) + 2, 4)
        if (rand(5) === 1) star(ivory, x + 3, y, 2)
      }
  } else {
    for (let j = 0; j < h; j += 16)
      for (let i = Math.floor(j / 16) % 2 ? -48 : 0; i < w; i += 96) {
        const board = shade(base, rand(12) - 6)
        box(seam, i, j, 96, 16)
        box(board, i + 1, j + 1, 95, 15)
        box(shade(board, 10), i + 1, j + 1, 94)
        for (let k = 0; k < 7; k++)
          box(shade(board, rand(2) ? -7 : 7), i + rand(70), j + 3 + rand(11), rand(25) + 3)
        if (rand(4) === 1) {
          oval(seam, i + 43, j + 9, 5, 1)
          box(board, i + 40, j + 9, 7)
        }
        box(seam, i + 4, j + 5)
        box(seam, i + 91, j + 12)
      }
    box('#744e4533', 26, 30, w - 52, 36)
    box('#4a293a29', 29, 35, 13, h - 40)
    box('#4a293a29', w - 38, 35, 9, h - 40)
    if (room.rug) {
      const [l, t, s, u] = room.rug,
        x = l * 32,
        y = t * 32,
        a = s * 32,
        b = u * 32
      for (let i = 6; i < a; i += 4)
        for (const j of [y - 5, y + b - 1]) box(i % 8 ? ivory : honey, x + i, j, 2, 7)
      const bands =
        zone === 'bedroom'
          ? ['#675276', '#957eb2', ivory, '#af97bc', '#75688c', gold, '#8986b1', '#9c9ac3']
          : zone === 'kitchen_dining'
            ? ['#8b633d', '#edac55', ivory, '#cc8444', '#bf753c', gold, '#dfa25f', '#f0bb79']
            : zone === 'study_room'
              ? ['#304949', '#528078', ivory, '#507773', '#365c5a', gold, '#598881', '#497a75']
              : ['#83403e', '#c96a4d', '#f2b26a', '#b55345', '#9e4240', '#f7c17c', '#c45e4e', '#bd5449']
      bands.forEach((k, i) => {
        const n = [0, 2, 4, 7, 17, 19, 21, 26][i]
        frame(k, x + n, y + n, a - 2 * n, b - 2 * n, 5)
      })
      for (let i = 14; i < a - 8; i += 14) for (const j of [y + 12, y + b - 12]) star('#f5c779', x + i, j, 3)
      for (let i = 26; i < b - 19; i += 14) for (const j of [x + 12, x + a - 12]) star('#f5c779', j, y + i, 3)
      for (let i = 34; i < b - 30; i += 18)
        for (let j = 34; j < a - 25; j += 18) star(shade(bands[7], 18), x + j, y + i, 2)
      for (const i of [x + 31, x + a - 32])
        for (const j of [y + 31, y + b - 32]) {
          star('#f0a965', i, j, 7)
          star('#f9ca80', i, j, 3)
        }
    }
    box(wall, 0, 0, w, 50)
    box(ink, 0, 49, w, 5)
    box(honey, 0, 47, w, 3)
    for (let i = 0; i < w; i += 16) {
      box(top, i, 0, 2, 46)
      box('#fff5b133', i + 2, 0, 2, 46)
      if (i % 64 === 0) {
        box(top, i, 0, 7, 51)
        box(oak, i, 0, 4, 49)
      }
    }
    for (const x of [0, w - 32]) {
      box(ink, x, 0, 32, h)
      box(top, x + 2, 0, 28, h)
      box(wall, x + 5, 0, 21, h)
      for (let y = 0; y < h; y += 32) {
        box(top, x + 3, y, 25, 3)
        box('#edb06f', x + 6, y + 3, 18)
      }
    }
    for (const y of [0, h - 32]) {
      box(ink, 0, y, w, y === 0 ? 9 : 32)
      box(top, 0, y, w, y === 0 ? 7 : 28)
      box(honey, 0, y + 2, w, 2)
      if (y > 0)
        for (let i = 0; i < w; i += 64) {
          box(wall, i, y + 7, 62, 17)
          box(top, i, y + 19, 62, 2)
        }
    }
    const windows =
      zone === 'living_room'
        ? [196, 399]
        : zone === 'study_room'
          ? [292]
          : zone === 'bedroom'
            ? [226]
            : zone === 'kitchen_dining'
              ? [387]
              : [w - 166]
    for (const x of windows) {
      frame(ink, x - 5, 7, 68, 46)
      box(honey, x - 2, 9, 62, 42)
      box('#75adc1', x, 10, 58, 36)
      box('#c8e4d7', x, 21, 58, 24)
      box('#ffebae', x, 36, 58, 9)
      box(oak, x + 27, 10, 4, 38)
      box(oak, x, 26, 58, 3)
      box(gold, x - 6, 46, 70, 4)
      for (const d of [-1, 1])
        for (let j = 0; j < 37; j++) {
          const v = Math.round(7 + Math.abs(j - 24) * 0.37)
          const x0 = d === 1 ? x + 62 - v : x - 4
          box('#963d45', x0, 9 + j, v)
          box('#d8654b', x0 + 2, 9 + j, v - 4)
          if (j === 24) box(gold, x0, 9 + j, v, 3)
        }
      for (let j = 0; j < 100; j++) {
        for (const i of [0, 26]) box('#ffecaa22', x + i - j * 0.55, 54 + j, 22)
      }
    }
    if (zone === 'study_room')
      for (let x = 32; x < w - 40; x += 32) {
        if (windows.some((left) => x + 32 > left - 5 && x < left + 63)) continue
        box(walnut, x, 8, 32, 41)
        for (let y = 12; y < 45; y += 18)
          for (let i = 0; i < 30; i += 6) {
            box(pick(['#3e6661', '#b4623e', '#964945', '#7d7585']), x + i, y, 5, 14)
            box(gold, x + i, y + 4, 5)
          }
      }
  }
  if (tile)
    for (let y = 1; y < room.height - 1; y++)
      for (let x = 1; x < room.width - 1; x++) {
        if (
          ![room.path, room.rug].some(
            (r) => r && x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3],
          )
        )
          ctx.drawImage(tile, x * 32, y * 32, 32, 32)
      }
  for (const g of room.exits) {
    const x = g.x * 32,
      y = g.y * 32
    box(yard ? '#CFC4B0' : base, x, y, 32, 32)
    if (y === 0 && !yard) box(base, x, y, 32, 54)
    for (let j = 0; j < 7; j++) {
      const dx = g.face === 'left' ? -1 : g.face === 'right' ? 1 : 0,
        dy = g.face === 'up' ? -1 : g.face === 'down' ? 1 : 0
      for (const d of [-1, 1]) {
        const u = x + 15 + dx * (3 - j) + dy * j * d,
          v = y + 15 + dy * (3 - j) + dx * j * d
        box(walnut, u - 1, v - 1, 5, 5)
        box(ivory, u, v, 3, 3)
      }
    }
  }
  return c
}

// The desk casts the shared floor shadow for these three objects.
export function isDeskAccessory(p: Prop) {
  return p.id === 'obj_study_lamp' || p.id === 'obj_study_guidebook' || p.id === 'obj_study_computer'
}

export function furniture(p: Prop, on = true) {
  const w = p.w * 32,
    h = p.h * 32,
    extra = p.kind === 'tree' ? 80 : p.kind === 'pond' || p.kind === 'flowers' ? 0 : 32
  const c = canvas(w, h + extra),
    { ctx, box, frame, oval, line, star, rand, pick } = pen(c)
  ctx.translate(0, extra)
  const wood = (x: number, y: number, a: number, b: number) => {
    frame(ink, x, y, a, b, 2)
    frame(walnut, x + 1, y + 1, a - 2, b - 3)
    box(oak, x + 2, y + 2, a - 4, b - 6)
    box(honey, x + 3, y + 2, a - 6, 2)
    box('#8b5036', x + 6, y + b - 6, a - 13)
  }
  const pot = (x: number, y: number) => {
    frame(ink, x - 9, y, 18, 15, 2)
    box('#b65438', x - 7, y + 3, 14, 10)
    box('#e28350', x - 5, y + 3, 5, 10)
    frame(ink, x - 11, y - 1, 22, 6)
    box(honey, x - 10, y, 20, 3)
    for (let i = 0; i < 15; i++) {
      const u = x - 11 + rand(23),
        v = y - 5 - rand(21)
      line('#48734d', x, y, u, v, 2)
      oval('#335747', u, v, 4, 5)
      oval(pick(['#699448', '#87b04d', '#509450']), u, v - 2, 4, 4)
      box('#b7cf68', u - 2, v - 4, 3)
    }
  }
  const mug = (x: number, y: number) => {
    frame(walnut, x, y, 9, 9)
    box(ivory, x + 1, y + 1, 7, 7)
    box(oak, x + 2, y + 1, 5, 2)
    frame(ivory, x + 8, y + 2, 3, 5)
    box(oak, x + 8, y + 3, 2, 3)
  }
  switch (p.kind) {
    default:
      drawDecor(p, on, c, wood, mug)
      break
    case 'custom': {
      wood(1, 0, w - 2, h - 1)
      star(on ? '#ffe9a2' : '#725347', Math.floor(w / 2), Math.floor(h / 2), 6)
      break
    }
    case 'plant':
      pot(16, 13)
      break
    case 'sofa': {
      for (const x of [7, w - 16]) wood(x, 18, 9, 12)
      frame(ink, 2, -16, w - 4, 42, 5)
      frame('#8f3942', 4, -14, w - 8, 38, 4)
      for (let i = 0; i < 3; i++) {
        const x = 6 + i * 39
        frame('#ae4441', x, -14, 38, 25, 3)
        frame('#db6650', x + 1, -13, 36, 22, 3)
        box('#f99365', x + 4, -12, 30, 2)
        box('#b75045', x + 17, -3, 3, 3)
        frame('#ac4240', x, 8, 38, 14, 2)
        frame('#ec7c59', x + 1, 8, 36, 10, 2)
        box('#ffaf71', x + 3, 9, 31, 2)
      }
      for (const x of [0, w - 15]) {
        frame(ink, x, 0, 15, 26, 4)
        frame('#bd5143', x + 2, 1, 11, 22, 3)
        frame('#f1865d', x + 2, 2, 11, 12, 2)
      }
      for (const x of [16, w - 35]) {
        frame(walnut, x, -6, 19, 17, 3)
        frame(x === 16 ? '#ffd178' : '#97b796', x + 1, -5, 17, 15, 3)
        star(ivory, x + 9, 2, 4)
      }
      break
    }
    case 'chair':
    case 'bench':
      for (const x of [3, w - 10]) wood(x, -10, 7, 41)
      wood(0, -11, w, 10)
      wood(0, 0, w, 9)
      wood(0, 10, w, 13)
      if (p.kind === 'bench') for (const x of [6, w - 8]) for (const y of [-7, 4]) box(gold, x, y, 2, 2)
      break
    case 'stool':
      for (const x of [6, 21]) wood(x, 10, 6, 20)
      oval(ink, 16, 12, 15, 10)
      oval(walnut, 16, 11, 14, 9)
      oval(honey, 16, 8, 14, 8)
      oval(gold, 16, 7, 11, 6)
      oval(honey, 16, 7, 10, 5)
      break
    case 'desk':
    case 'table':
      for (const x of [4, w - 12]) wood(x, 9, 8, 22)
      wood(0, -3, w, 27)
      for (let i = 0; i < 2; i++) box(honey, 3, 5 + i * 7, w - 6)
      if (p.kind === 'table') {
        mug(41, 3)
        frame('#77383a', 13, 4, 18, 13)
        box('#bf5f45', 14, 4, 16, 10)
        box(ivory, 14, 14, 16, 2)
        oval(ivory, 22, 9, 13, 5)
        oval('#df664d', 17, 6, 5)
        oval(gold, 26, 6, 5)
        oval('#86af5d', 21, 2, 4)
      } else {
        box(ivory, 39, 1, 16, 14)
        for (let i = 0; i < 4; i++) box('#dfa869', 42, 4 + i * 2, 10)
      }
      break
    case 'guidebook':
      frame(ink, 4, -4, 24, 21)
      box(ivory, 6, -3, 20, 18)
      frame('#326258', 4, -6, 23, 19)
      box('#56917c', 7, -5, 18, 16)
      box(gold, 9, -3, 14)
      star(gold, 16, 3, 4)
      box('#cf4c3c', 21, 13, 3, 6)
      break
    case 'lamp':
      oval(ink, 15, 13, 11, 4)
      oval(honey, 15, 12, 9, 3)
      box(ink, 13, -11, 5, 24)
      box(gold, 14, -11, 2, 23)
      frame(ink, 1, -19, 30, 16, 5)
      frame(on ? '#1faa78' : '#346454', 3, -18, 26, 14, 4)
      box(on ? '#92ed97' : '#628d73', 6, -16, 16, 2)
      box(on ? '#fff69b' : walnut, 3, -6, 26, 3)
      box(honey, 25, -3, 1, 9)
      box(gold, 24, 5, 3, 3)
      break
    case 'board':
      ctx.save()
      ctx.scale(w / 32, 1)
      wood(4, -8, 5, 38)
      wood(23, -8, 5, 38)
      wood(0, -13, 32, 32)
      box('#734038', 3, -9, 26, 24)
      for (const [x, y, col] of [
        [5, -7, ivory],
        [16, -3, '#feca70'],
        [9, 4, '#ffe5b5'],
      ] as const) {
        box(col, x, y, 10, 10)
        box('#c35042', x + 4, y, 2, 2)
        box(honey, x + 2, y + 4, 6)
        box(honey, x + 2, y + 6, 4)
      }
      ctx.restore()
      break
    case 'fireplace':
      frame(ink, 2, -26, 60, 55, 2)
      for (let i = 0; i < 6; i++)
        for (let j = 0; j < 4; j++) {
          const x = 4 + j * 14,
            y = -21 + i * 8
          frame(pick(['#9f5343', '#ac5843', '#b86b4c']), x, y, 13, 7)
          box('#dd8d5f', x + 2, y, 9)
        }
      frame(ink, 13, -8, 38, 34, 6)
      frame('#361f2b', 16, -5, 32, 29, 4)
      wood(0, -29, 64, 10)
      wood(0, 21, 64, 10)
      for (let i = 0; i < 3; i++) line(walnut, 20 + i * 3, 17, 40 + i * 3, 13, 4)
      if (on)
        for (const [x, y] of [
          [23, 7],
          [38, 3],
          [29, -2],
        ]) {
          for (let i = 0; i < 16 - y; i++) {
            const s = Math.min(7, Math.ceil(i * 0.54))
            box('#fd692c', x - s + Math.sin(i * 0.42) * 2, y + i, 2 * s + 1, 2)
            if (i > 5) box('#ffcf40', x - s + 3, y + i, s + 1, 2)
          }
          box('#fff293', x - 1, 11, 3, 6)
        }
      break
    case 'bookshelf':
      wood(0, -29, w, 61)
      for (let j = 0; j < 3; j++) {
        const y = -24 + j * 17
        box(ink, 4, y, w - 8, 16)
        for (let i = 6; i < w - 8;) {
          const a = 4 + rand(4),
            b = 10 + rand(6)
          box(pick(['#557777', '#4a826b', '#ab563b', '#956271', '#b99154', '#955542']), i, y + 16 - b, a, b)
          box('#ffffff49', i + 1, y + 16 - b, 1, b)
          box(gold, i + 1, y + 18 - b, a - 2)
          i += a + 1
        }
        box(honey, 3, y + 16, w - 6, 2)
      }
      break
    case 'mailbox':
      wood(12, 1, 8, 30)
      wood(3, 2, 26, 8)
      frame(ink, 2, -17, 28, 22, 4)
      frame('#a32c3d', 4, -15, 24, 18, 4)
      frame('#e74d3f', 4, -15, 16, 18, 3)
      box('#ff9763', 6, -14, 12, 2)
      box(ink, 6, -9, 12, 3)
      box(ivory, 9, -3, 7, 4)
      box(ink, 23, -25, 2, 20)
      box('#fcb844', 24, -26, 8, 6)
      break
    case 'tree':
      oval('#38524155', 47, 47, 47, 15)
      for (const d of [-1, 1]) {
        line(ink, 42, 20, 42 + d * 25, -12, 10)
        line(walnut, 42, 20, 42 + d * 25, -12, 7)
        line(ink, 42, 32, 42 + d * 19, 48, 10)
        line(walnut, 42, 31, 42 + d * 19, 47, 8)
      }
      frame(ink, 35, -22, 26, 76, 4)
      box(walnut, 37, -20, 21, 70)
      box(oak, 39, 4, 9, 44)
      box(honey, 40, 12, 3, 27)
      for (const [x, y, r] of [
        [49, -6, 29],
        [24, -12, 24],
        [71, -14, 24],
        [50, -34, 35],
        [23, -37, 20],
        [73, -40, 21],
        [46, -56, 23],
      ]) {
        oval('#2f5843', x, y, r, r - 2)
        oval('#437e47', x, y - 3, r - 1, r - 4)
        oval('#679f43', x, y - 8, r - 4, r - 9)
        for (let i = 0; i < 50; i++) {
          const u = rand(r * 2) - r,
            v = rand(r * 2) - r
          if (Math.hypot(u, v) > r - 4) continue
          oval(pick(v > -1 ? ['#42844a', '#599540'] : ['#82b645', '#a4c550', '#70ac46']), x + u, y + v, 3, 2)
        }
      }
      break
    case 'flowers': {
      const sunflower = p.id === 'obj_yard_flowers_e' || p.id === 'obj_yard_flowers_6'
      const daisy = p.id === 'obj_yard_flowers_4'
      const petals = sunflower
        ? ['#ffbc42', '#ffe66b']
        : daisy
          ? ['#fff5ce', '#fffefa']
          : p.id === 'obj_yard_flowers_2'
            ? ['#886bca', '#bf9eee']
            : ['#7eb2eb', '#acdcff', '#a1a5ee']
      frame('#558248', 0, 1, w, h - 2, 8)
      frame('#805740', 2, 2, w - 4, h - 6, 6)
      for (let i = 0; i < 180; i++) {
        const x = 5 + rand(w - 10),
          y = 6 + rand(h - 14)
        oval(pick(['#457548', '#66954a', '#91b651']), x, y, 4, 3)
        if (rand(3) === 1) {
          star(pick(petals), x, y, sunflower ? 4 : 3)
          box(sunflower ? '#885238' : daisy ? '#ef883f' : '#f4e4ff', x, y)
        }
      }
      for (let i = 1; i < w - 4; i += 12) wood(i, h - 11, 12, 11)
      break
    }
    case 'pond':
      oval('#527856', 80, 65, 79, 61)
      oval('#65b6a9', 80, 64, 74, 57)
      oval('#499ca6', 80, 63, 66, 50)
      oval('#44859d', 80, 58, 56, 41)
      for (let i = 0; i < 48; i++) {
        const t = (i * Math.PI) / 24,
          x = 80 + Math.cos(t) * 72,
          y = 64 + Math.sin(t) * 56
        oval('#596263', x, y, 8, 6)
        oval(pick(['#94958a', '#afb0a1', '#bdbba3']), x, y - 2, 7, 5)
        box('#e3dabe', x - 4, y - 5, 6, 2)
      }
      for (let i = 0; i < 90; i++) {
        const x = rand(120) - 60,
          y = rand(90) - 45
        if (Math.hypot(x, y * 1.3) < 58) box('#a5edde77', 80 + x, 64 + y, rand(10) + 2)
      }
      for (const [x, y] of [
        [45, 40],
        [37, 54],
        [58, 32],
        [110, 93],
        [125, 84],
      ]) {
        oval('#347572', x, y, 10, 7)
        oval('#7eb85c', x, y - 2, 9, 6)
        box('#aac656', x - 6, y - 5, 7, 2)
        if (x % 2) {
          star('#ffd3de', x, y - 6, 4)
          box(gold, x - 1, y - 7, 3, 3)
        }
      }
  }
  return c
}
