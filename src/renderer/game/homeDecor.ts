import type { Prop } from '../../shared/model'
import { pen, shade } from './pixel'

const ink = '#493141',
  oak = '#ae6949',
  gold = '#ffc66a',
  cream = '#fff1cd',
  mint = '#91c1aa',
  rose = '#ed8872',
  blue = '#90b9d9'

/** Furniture coordinates start at the top of its footprint; tall pieces have 32 px of headroom. */
export function drawDecor(
  p: Prop,
  on: boolean,
  c: HTMLCanvasElement,
  wood: (x: number, y: number, w: number, h: number) => void,
  mug: (x: number, y: number) => void,
) {
  const { frame, box, star, line, oval } = pen(c)
  const w = c.width
  function panel(color: string, x: number, y: number, width: number, height: number, r = 2) {
    frame(ink, x, y, width, height, r)
    frame(shade(color, -30), x + 1, y + 1, width - 2, height - 3, r)
    frame(color, x + 2, y + 1, width - 4, height - 6, r)
    box(shade(color, 27), x + r + 1, y + 2, width - 2 * r - 2, 1)
  }
  function cabinet(top = 0, color = '#d89158') {
    panel(color, 1, top, w - 2, 31 - top)
    wood(0, top - 3, w, 8)
    for (let x = 4; x < w - 10; x += 32) {
      panel(shade(color, 15), x, top + 6, 24, 22 - top)
      box(ink, x + 9, top + 10, 6, 3)
      box(gold, x + 9, top + 10, 5)
    }
  }
  function pillow(x: number, y: number, color: string) {
    oval(ink, x, y, 15, 12)
    oval(shade(color, -30), x, y, 14, 11)
    oval(color, x, y - 2, 14, 9)
    star(cream, x, y - 4, 4)
  }
  function checks(x: number, y: number, width: number, height: number, color: string) {
    box(cream, x, y, width, height)
    for (let i = 0; i < width; i += 16) box(color + '83', x + i, y, 8, height)
    for (let i = 0; i < height; i += 16) box(color + '83', x, y + i, width, 8)
  }
  function berry(x: number, y: number) {
    oval(ink, x, y, 5)
    oval('#ef5b5b', x, y, 4)
    oval('#78ac63', x + 2, y - 5, 3, 2)
    box(cream, x - 2, y - 2, 2, 2)
  }
  switch (p.kind) {
    case 'console':
      panel('#565581', 4, 5, 56, 26, 4)
      panel('#8da1cf', 8, -20, 48, 34, 4)
      panel('#253761', 12, -16, 40, 25, 3)
      star('#97e3eb', 20, -8, 2)
      star(gold, 32, -6, 6)
      star(cream, 44, -2, 2)
      panel('#b39aca', 1, 10, 62, 14, 3)
      line(ink, 15, 9, 15, 16, 3)
      oval(ink, 16, 9, 5)
      oval(rose, 16, 8, 4)
      for (const x of [39, 48, 56]) {
        oval(ink, x, 16, 4, 3)
        oval(x === 39 ? mint : x === 48 ? rose : gold, x, 15, 3, 2)
      }
      box(ink, 27, 25, 10, 2)
      break
    case 'tv':
      cabinet(9)
      line(ink, 23, -30, 31, -19, 2)
      line(ink, 42, -30, 31, -19, 2)
      panel(mint, 3, -20, 58, 35, 5)
      panel(on ? '#84c8da' : '#5b5164', 7, -17, 39, 27, 4)
      if (on) {
        oval(gold, 32, -10, 4)
        oval('#669f79', 20, 1, 10, 5)
        box(mint, 12, 1, 29, 3)
      }
      for (const y of [-10, 1]) {
        oval(ink, 52, y, 4)
        oval(gold, 52, y - 1, 3)
      }
      break
    case 'clock':
      wood(5, -20, 22, 48)
      wood(1, 22, 30, 9)
      oval(ink, 16, -15, 15)
      oval(gold, 16, -15, 13)
      oval(cream, 16, -15, 11)
      line(ink, 16, -22, 16, -15, 2)
      line(ink, 16, -15, 21, -12, 2)
      box(ink, 10, 0, 12, 21)
      box(gold, 15, 0, 2, 14)
      oval(gold, 16, 14, 5)
      break
    case 'armchair':
      panel(cream, 1, -10, 30, 40, 6)
      panel(gold, 6, 5, 20, 18, 4)
      box(cream, 8, 13, 16, 2)
      break
    case 'floor_lamp':
      oval(ink, 16, 25, 12, 5)
      oval(oak, 16, 24, 10, 3)
      box(ink, 14, -12, 5, 37)
      box(gold, 15, -12, 2, 36)
      panel(on ? gold : '#b77e65', 1, -27, 30, 22, 5)
      for (let x = 6; x < 29; x += 5) box(on ? cream : oak, x, -23, 2, 13)
      box(ink, 24, -6, 1, 11)
      oval(gold, 24, 5, 2)
      break
    case 'cat_nest':
      oval(ink, 32, 13, 31, 17)
      oval(oak, 32, 13, 29, 15)
      pillow(18, 7, cream)
      pillow(45, 7, rose)
      for (const x of [10, 20, 37, 47]) box(ink, x, 6, 2, 3)
      panel('#df9b5a', 3, 13, 58, 16, 4)
      for (let x = 9; x < 57; x += 6) box(gold, x, 15, 2, 7)
      break
    case 'display_shelf':
    case 'pantry':
      wood(1, -25, 62, 56)
      for (const y of [-21, 2]) {
        box('#673e3a', 5, y, 54, 20)
        for (const x of [9, 27, 45]) {
          if (p.kind === 'display_shelf') {
            oval(x === 27 ? gold : mint, x + 5, y + 10, 7)
            star(cream, x + 5, y + 9, 4)
            box(gold, x, y + 17, 11, 2)
          } else {
            panel(x === 27 ? rose : cream, x - 2, y + 5, 15, 15)
            box(mint, x - 1, y + 3, 13, 4)
            oval(oak, x + 5, y + 12, 3)
          }
        }
      }
      break
    case 'coat_rack':
      wood(9, -30, 7, 58)
      wood(1, 23, 29, 7)
      wood(1, -21, 29, 7)
      panel(rose, 2, -17, 14, 29)
      line(blue, 25, -12, 23, 15, 4)
      oval(blue, 26, -12, 4)
      panel(mint, 16, 7, 16, 23)
      break
    case 'computer':
      panel(cream, 2, -21, 28, 28, 3)
      frame('#416264', 6, -17, 20, 15)
      box(mint, 10, -13, 9, 2)
      box(mint, 10, -8, 5)
      panel(cream, 2, 7, 28, 10)
      for (let x = 6; x <= 24; x += 4) box(oak, x, 10, 2, 2)
      break
    case 'easel':
      for (const x of [6, 54]) line(oak, 30, -31, x, 28, 4)
      panel(cream, 7, -23, 50, 39)
      box(blue, 12, -19, 40, 27)
      oval(gold, 41, -12, 5)
      oval('#6da27d', 24, 3, 12, 6)
      box(mint, 12, 4, 40, 5)
      wood(3, 11, 58, 7)
      break
    case 'globe':
      wood(11, 8, 10, 20)
      wood(2, 22, 28, 9)
      oval(ink, 16, -2, 16)
      oval(gold, 16, -2, 15)
      oval(blue, 16, -2, 13)
      oval('#7ca977', 12, -6, 7, 5)
      oval(mint, 20, 3, 4, 6)
      line(cream, 4, -8, 27, 4)
      break
    case 'plush_sofa':
    case 'cushion':
      pillow(16, 15, p.kind === 'plush_sofa' ? '#ffc8c0' : mint)
      pillow(48, 15, p.kind === 'plush_sofa' ? blue : '#f6c886')
      break
    case 'window_bench':
      wood(1, 6, 94, 25)
      checks(4, 6, 88, 16, '#62a697')
      pillow(79, 5, rose)
      break
    case 'counter':
      cabinet(0, cream)
      panel('#8aa1a4', 14, -9, 49, 16)
      line(ink, 30, -5, 30, -21, 3)
      line(ink, 30, -21, 43, -21, 3)
      box(ink, 43, -21, 3, 8)
      oval(gold, 95, -3, 18, 7)
      berry(88, -7)
      berry(99, -8)
      break
    case 'stove':
      cabinet(0, cream)
      oval(ink, 32, -2, 26, 7)
      oval(on ? '#ff903c' : '#62556a', 32, -2, 22, 5)
      box(ink, 7, -13, 50, 4)
      panel('#ce6053', 13, -17, 38, 17, 4)
      box(cream, 13, -18, 38, 3)
      box(ink, 28, -22, 8, 4)
      if (on) for (const x of [20, 38]) line(cream, x, -24, x + 4, -30, 2)
      break
    case 'coffee':
      cabinet()
      panel(mint, 3, -24, 29, 27)
      box(ink, 8, -13, 19, 12)
      box(gold, 9, -19, 12, 2)
      mug(12, -7)
      mug(43, -5)
      break
    case 'fridge':
      panel(cream, 6, -30, 52, 61, 5)
      box(ink, 7, -7, 50, 2)
      for (const y of [-18, -2]) box(oak, 12, y, 4, 10)
      box(gold, 32, -23, 16, 13)
      oval(rose, 40, -22, 3)
      star(mint, 28, 6, 5)
      break
    case 'dining':
      for (const x of [5, 82]) wood(x, 32, 9, 31)
      wood(0, 0, w, 53)
      checks(36, 2, 24, 48, '#d97059')
      for (const x of [16, 80])
        for (const y of [11, 36]) {
          oval(cream, x, y, 11, 7)
          oval(gold, x, y, 7, 4)
        }
      oval(ink, 48, 24, 15, 9)
      oval(cream, 48, 21, 14, 9)
      berry(48, 15)
      break
    case 'bed':
      panel('#cf865c', 1, -18, 94, 112, 6)
      panel(cream, 4, 0, 88, 83, 5)
      for (const x of [8, 52]) panel('#fff7e6', x, 5, 36, 23, 6)
      panel(blue, 2, 26, 92, 60, 5)
      checks(4, 30, 88, 48, '#7db0dc')
      box(gold, 4, 32, 88, 6)
      for (const x of [18, 48, 78]) star(cream, x, 52, 6)
      break
    case 'nightstand':
      cabinet()
      box(ink, 14, -15, 4, 13)
      oval(ink, 16, -16, 13)
      oval(on ? gold : '#857184', 16, -16, 11)
      star(on ? cream : '#bba1b4', 16, -16, 8)
      break
    case 'wardrobe':
      wood(0, -31, 96, 62)
      for (const x of [4, 34, 64]) {
        panel('#d69660', x, -27, 28, 54)
        oval(ink, x + 21, 1, 3)
        oval(gold, x + 21, 0, 2)
      }
      break
    case 'vanity':
      oval(ink, 32, -11, 19)
      oval(gold, 32, -11, 17)
      oval(blue, 32, -11, 15)
      line(cream, 23, -11, 31, -19, 2)
      line(cream, 25, -6, 36, -17, 2)
      cabinet(6)
      panel(rose, 4, -7, 10, 14)
      break
    case 'musicbox':
      cabinet()
      panel('#655683', 14, -10, 36, 15)
      oval(ink, 32, -18, 11)
      oval(on ? blue : '#776984', 32, -18, 10)
      star(on ? gold : cream, 32, -18, 6)
      if (on) {
        star(gold, 12, -18)
        star(gold, 49, -26, 3)
      }
      break
    case 'diary':
      cabinet(6)
      panel(rose, 6, -8, 42, 24)
      for (const x of [9, 29]) {
        box(cream, x, -7, 17, 19)
        for (let i = 0; i < 4; i++) box(oak, x + 3, -3 + 3 * i, 10)
      }
      mug(51, -2)
      break
    case 'succulents':
      wood(0, 10, w, 20)
      for (let x = 10; x < w; x += 21) {
        panel('#d6774f', x - 9, 0, 18, 18)
        for (const dx of [-5, 0, 5]) oval(dx ? mint : '#669e58', x + dx, dx ? 0 : -4, 5, 8)
      }
      break
    case 'garden_bed':
      // Keep the plots identifiable even with an older or partial art pack.
      wood(0, 5, w, 24)
      frame('#764732', 3, 7, w - 6, 15, 3)
      for (const x of [12, 32, 52]) {
        oval('#4b7d45', x, 13, 9, 4)
        for (const dx of [-4, 0, 4]) oval(dx ? '#87b95d' : '#60974b', x + dx, dx ? 6 : 2, 4, 7)
        if (p.id === 'obj_yard_veg_2') {
          line(oak, x, -11, x, 12, 2)
          berry(x - 3, 0)
          berry(x + 3, 10)
        } else if (p.id === 'obj_yard_veg_3') {
          oval(cream, x, 11, 5, 6)
          box(cream, x, 16, 1, 3)
        } else if (p.id === 'obj_yard_veg_4') {
          for (const dx of [-5, 0, 5]) oval(mint, x + dx, 9, 3, 5)
        } else if (p.id === 'obj_yard_veg_6') {
          for (const dx of [-4, 0, 4]) oval('#7760a1', x + dx, dx ? 7 : 12, 3)
        } else {
          berry(x, 11)
          star(cream, x - 4, 2, 3)
        }
      }
      break
    case 'swing':
      for (const x of [2, 58]) {
        line(oak, x, -26, x, 27, 4)
        box(ink, x === 2 ? 10 : 51, -23, 2, 36)
      }
      wood(0, -30, 64, 8)
      wood(7, 7, 50, 14)
      panel(rose, 9, 4, 46, 11)
      break
    case 'picnic':
      panel(rose, 0, 0, w, 64, 4)
      checks(4, 5, 88, 56, '#e05c53')
      oval(oak, 75, 8, 11)
      oval(cream, 75, 8, 8)
      wood(60, 8, 30, 18)
      mug(10, 11)
      berry(28, 13)
      break
    case 'lantern':
      panel('#877876', 4, 17, 24, 13)
      panel(on ? gold : '#64556a', 6, -7, 20, 26)
      star(on ? cream : '#83747a', 16, 4, 6)
      for (let i = 0; i < 5; i++) box('#655967', i * 3, -9 - i * 3, 32 - 6 * i, 4)
      break
    default:
      wood(0, 0, w, p.h * 32)
  }
}
