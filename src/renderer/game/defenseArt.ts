import { arena, type EnemyKind } from '../../shared/defense'
import { canvas, pen } from './pixel'

// A local pixel palette is sufficient when a pack is absent or still decoding.
export function arenaArt() {
  const w = arena.width * 32,
    h = arena.height * 32,
    c = canvas(w, h)
  const { box, frame, star, line, oval, rand } = pen(c)
  box('#191e3a', 0, 0, w, h)
  for (let y = 0; y < h; y += 32)
    for (let x = 0; x < w; x += 32) {
      const edge = !x || !y || x === w - 32 || y === h - 32
      frame(edge ? '#434567' : '#606486', x + 1, y + 1, 31, 31, 3)
      frame(edge ? '#282e53' : (x + y) % 64 ? '#50597a' : '#545d80', x + 1, y + 3, 31, 29, 3)
      if (edge) {
        line('#929cd0', x + 4, y + 16, x + 27, y + 16)
        star((x + y) % 96 ? '#a1c9e1' : '#ffe3ac', x + 16, y + 16, 4)
      } else for (let i = 0; i < 5; i++) box('#ffffff10', x + 4 + rand(23), y + 3 + rand(25), rand(3) + 1)
    }
  const x = w / 2,
    y = h / 2
  for (const r of [108, 100, 50]) {
    oval('#9db6dc', x, y, r)
    oval('#555c82', x, y, r - 2)
  }
  const points = Array.from({ length: 8 }, (_, i) => ({
    x: x + Math.sin((i * Math.PI) / 4) * (i % 2 ? 28 : 93),
    y: y - Math.cos((i * Math.PI) / 4) * (i % 2 ? 28 : 93),
  }))
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]
    line('#e6c691', a.x, a.y, b.x, b.y, 2)
    if (!(i % 2)) star('#ffe2b3', a.x, a.y, 5)
  }
  star('#ffe4ae', x, y, 10)
  return c
}
export const monsterSize = { mob: 32, elite: 40, boss: 56 }
export function enemyArt(kind: EnemyKind) {
  const c = canvas(64, 64)
  const { oval, frame, line, star, box } = pen(c)
  const ink = '#241d46',
    gold = '#ffd789',
    light = '#fff8c7'
  if (kind === 'mob') {
    oval(ink, 32, 39, 26, 20)
    oval(ink, 32, 29, 20, 16)
    oval('#8055bb', 32, 38, 24, 18)
    oval('#9960d1', 32, 30, 18, 15)
    oval('#c590ed', 23, 22, 7, 4)
    star(light, 23, 21, 4)
    for (const x of [23, 41]) {
      oval(ink, x, 37, 5, 7)
      oval('#e9ffff', x - 1, 34, 2)
      box('#f095bc', x < 30 ? 12 : 45, 43, 6, 2)
    }
  } else {
    const boss = kind === 'boss'
    const coat = boss ? '#8a4aba' : '#455389'
    for (const x of [10, 52]) {
      line(ink, x, 54, 30, 24, 4)
      line(gold, x, 52, 31, 24, 2)
    }
    frame(ink, 13, 25, 38, 32, 7)
    frame(coat, 16, 27, 32, 27, 6)
    oval(ink, 32, 23, 21, 18)
    oval(coat, 32, 22, 19, 16)
    frame(ink, 15, 19, 34, 15, 4)
    for (const x of [24, 40]) oval(boss ? '#ff95da' : '#a5e4ff', x, 25, 2, 4)
    if (boss) {
      for (const x of [14, 32, 50]) {
        line(gold, x, 4, 32, 16, 3)
        star(light, x, 5, 4)
      }
      frame(gold, 14, 13, 37, 4, 1)
      oval(ink, 32, 43, 11)
      oval('#d563dd', 32, 43, 9)
      star(light, 32, 43, 8)
    } else {
      line(gold, 32, 7, 32, 19, 2)
      line(gold, 14, 18, 50, 18, 2)
      frame(ink, 5, 32, 23, 23, 4)
      frame(gold, 7, 34, 19, 19, 4)
      frame(coat, 9, 36, 15, 15, 3)
      star(light, 16, 43, 5)
      line(ink, 46, 58, 58, 17, 4)
      line(gold, 47, 58, 59, 17, 2)
      star(light, 59, 18, 4)
    }
  }
  return c
}
