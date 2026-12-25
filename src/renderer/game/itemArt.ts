import type { Prop } from '../../shared/model'
import anchors from '../../../art-work/v2-chibi/source/items/anchors.json'
import { canvas } from './pixel'

export function seatOffset(seat?: string) {
  return seat === 'obj_living_sofa' || seat === 'obj_yard_bench' || seat === 'obj_study_window_bench'
    ? 0.5
    : 0
}

// The art team's (u,v) is relative to the full image, not the collision rectangle.
export function surfacePoint(p: Prop, slot: number, height: number, illustrated = true) {
  const anchor = anchors[p.id as keyof typeof anchors]?.[slot]
  if (anchor) {
    const [u, v] = anchor
    // The procedural desk has a transparent top half and a lower tabletop.
    const y = !illustrated && p.kind === 'desk' ? 0.69 : v
    return { x: (p.x + u * p.w) * 32, y: (p.y + p.h) * 32 - (1 - y) * height }
  }
  const capacity = p.surfaceCapacity ?? 1
  const cols = capacity <= 3 ? capacity : Math.ceil(capacity / 2)
  const x = ((slot % cols) + 0.5) / cols
  const y = capacity <= 3 ? 0.53 : slot < cols ? 0.32 : 0.72
  return { x: (p.x + x * p.w) * 32, y: (p.y + y * p.h) * 32 }
}

// A small shared drawing for both the Pixi sprite and the inventory. No font,
// external image or network request is needed while a skin is missing/loading.
const fish: Record<string, [string, string]> = {
  item_fish_crucian: ['#98dfcf', '#5896a6'],
  item_fish_tancho: ['#fff7df', '#f26651'],
  item_fish_gold: ['#ffdc58', '#f68b32'],
  item_fish_loach: ['#cfac80', '#9a704e'],
  item_fish_star: ['#8f82cb', '#f9d971'],
}
export function itemArt(id: string, c = canvas(96, 96)) {
  const ctx = c.getContext('2d')!
  ctx.setTransform(c.width / 32, 0, 0, c.height / 32, 0, 0)
  ctx.clearRect(0, 0, 32, 32)
  const ink = '#633e3c',
    cream = '#fff3d8',
    gold = '#ffc84c',
    leaf = '#84ba6d'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 1.55
  function draw(color: string, path: Path2D | string, outline = true) {
    const shape = typeof path === 'string' ? new Path2D(path) : path
    ctx.fillStyle = color
    ctx.fill(shape)
    if (outline) {
      ctx.strokeStyle = ink
      ctx.stroke(shape)
    }
  }
  function oval(color: string, x: number, y: number, rx: number, ry = rx, outline = false) {
    const path = new Path2D()
    path.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI)
    draw(color, path, outline)
  }
  function petals(color: string, x: number, y: number, r: number) {
    for (let i = 0; i < 7; i++) {
      const angle = (i * 2 * Math.PI) / 7
      oval(color, x + Math.cos(angle) * r, y + Math.sin(angle) * r, r * 0.63)
    }
  }
  if (Object.hasOwn(fish, id)) {
    const [body, accent] = fish[id]
    draw(accent, 'M20 16Q30 6 30 10L29 23Q28 26 20 19Z M10 10Q16 1 20 10L18 14Z')
    oval(body, 13, 17, 11, id === 'item_fish_loach' ? 5 : 8, true)
    oval(accent, 13, 12.6, 3.6, 2.3)
    oval(accent, 18, 18, 2.7, 2.1)
    oval(cream, 12, 20, 3, 1.1)
    oval(ink, 7, 16, 1.5)
    if (id === 'item_fish_star') draw(gold, 'M24 1L25 5L29 6L25 7L24 11L23 7L19 6L23 5Z', false)
    return c
  }
  switch (id) {
    case 'item_latte':
    case 'item_cocoa':
      draw(cream, 'M21 14C32 8 33 24 22 24L22 20C28 21 29 14 22 17Z')
      draw(id === 'item_latte' ? cream : '#eb9473', 'M4 12L24 12L23 22Q22 29 14 29Q5 29 5 22Z')
      oval('#aa6443', 14, 12, 10, 4, true)
      if (id === 'item_latte') draw(cream, 'M14 14Q6 10 14 11Q22 10 14 14', false)
      else {
        oval(cream, 11, 12, 2.4, 1.8)
        oval(cream, 17, 11, 2.5, 1.9)
      }
      draw('#ffffff', 'M10 7Q6 5 11 1Q9 5 12 6 M16 7Q13 5 17 1Q15 4 19 6', false)
      break
    case 'item_soup':
      draw('#99c5c8', 'M2 13H30Q27 29 16 29Q5 29 2 13Z')
      oval('#ffe6aa', 16, 13, 14, 6, true)
      draw(cream, 'M12 14L12 10Q3 10 9 6Q14 2 19 7Q22 10 16 10V14Z')
      oval(leaf, 21, 14, 3, 1.7)
      break
    case 'item_cookie':
      oval('#d79958', 16, 16, 13, 13, true)
      petals('#ffdb82', 16, 16, 7)
      for (const [x, y] of [
        [12, 10],
        [22, 15],
        [10, 20],
        [18, 23],
        [16, 16],
      ])
        oval('#965339', x, y, 1.8)
      break
    case 'item_orange':
    case 'item_strawberry':
      if (id === 'item_orange') oval('#ff9f39', 16, 18, 13, 11, true)
      else {
        draw('#f56864', 'M16 29C9 29-5 6 12 7H20C36 7 23 29 16 29Z')
        for (const [x, y] of [
          [13, 17],
          [21, 15],
          [17, 22],
        ])
          oval(cream, x, y, 1, 1.4)
      }
      draw(leaf, 'M16 9Q4 8 7 3Q15 1 16 9Q17 2 25 3Q24 9 16 9Z')
      oval(cream, 9, 14, 2, 1.4)
      break
    case 'item_sunflower':
    case 'item_hydrangea':
      draw(leaf, 'M15 13H17V22Q24 15 26 19Q26 24 17 25V30H14V25Q5 24 5 19Q10 17 15 22Z')
      if (id === 'item_sunflower') {
        petals(gold, 16, 11, 6.4)
        oval('#9d6041', 16, 11, 5, 5, true)
      } else {
        petals('#91acde', 12, 12, 5.5)
        petals('#c39bdd', 20, 11, 5.5)
        for (const [x, y] of [
          [9, 13],
          [15, 8],
          [22, 11],
          [17, 16],
        ])
          oval(cream, x, y, 1.6)
      }
      break
    case 'item_succulent':
      draw(leaf, 'M16 19Q2 18 3 8Q10 7 12 12Q11 4 16 2Q21 6 20 12Q26 6 29 9Q28 18 16 19Z')
      draw('#f29e76', 'M6 16H26L23 28Q16 30 9 28Z')
      draw(cream, 'M5 15H27V20H5Z')
      break
    case 'item_postcard':
    case 'item_sketch':
      draw(cream, 'M2 6H30V26H2Z')
      draw('#99d4dc', 'M5 9H27V23H5Z', false)
      oval(gold, 20, 13, 3)
      draw(leaf, 'M5 23V19L11 13L20 22L25 18L27 21V23Z', false)
      if (id === 'item_postcard') draw('#ed9a8c', 'M22 5H28V13H22Z')
      break
    case 'item_bookmark':
      draw('#53699c', 'M9 3H23V29L16 24L9 29Z')
      draw(gold, 'M16 6L18 11L22 12L19 15L20 19L16 17L12 19L13 15L10 12L14 11Z', false)
      break
    case 'item_fish_crab':
      draw('#f58360', 'M7 18Q1 16 2 7L6 10L9 6Q12 14 7 18 M25 18Q31 16 30 7L26 10L23 6Q20 14 25 18')
      oval('#f79062', 16, 19, 11, 7, true)
      oval(ink, 12, 16, 1.5)
      oval(ink, 20, 16, 1.5)
      oval(cream, 16, 22, 4, 1.4)
      break
    case 'item_fish_bottle':
      draw('#92d8cb', 'M12 4H20V11Q25 12 25 17V27Q16 31 7 27V17Q7 12 12 11Z')
      draw('#de9561', 'M11 3H21V7H11Z')
      draw(cream, 'M10 18L20 14L22 21L12 25Z')
      break
    case 'item_fish_boot':
      draw('#dc934f', 'M5 7H18V18Q29 18 28 28H5Z')
      draw(leaf, 'M3 6Q8 1 12 5Q20 2 21 8L18 12L9 9L3 11Z')
      break
    default:
      draw('#bc9ace', 'M4 11H28V28H4Z')
      draw(cream, 'M2 8H30V14H2Z')
      draw(gold, 'M13 8Q3 1 13 3L16 8Q20 0 24 4Q26 7 19 8V28H13Z')
  }
  return c
}
