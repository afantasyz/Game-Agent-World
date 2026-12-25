import type { Appearance } from '../../shared/model'
import { canvas, pen, shade } from './pixel'

export function doll(a: Appearance, row = 0, col = 0) {
  const c = canvas(32, 48)
  const { ctx, box, frame, oval, star, line } = pen(c)
  const hair = a.hair,
    hairD = shade(hair, -40),
    lit = shade(hair, 27),
    shirt = a.clothes,
    dark = shade(shirt, -39),
    trim = a.accent
  const ink = '#302738',
    skin = '#ffdbb6',
    blush = '#f29c8b',
    white = '#fff7ef',
    boots = '#583942'
  const boy = a.skinId === 'player_host',
    whale = a.skinId === 'ai_deepseek',
    gem = a.skinId === 'ai_gemini',
    code = a.skinId === 'ai_codex'
  const back = row === 1,
    side = row === 2 || row === 3,
    sit = row === 4 && col === 0,
    jump = row === 4 && col === 3,
    happy = row === 5 && col === 0
  if (row === 2) {
    ctx.translate(32, 0)
    ctx.scale(-1, 1)
  }
  const step = row < 4 ? (col === 1 ? 2 : col === 3 ? -2 : 0) : 0
  ctx.translate(0, sit ? 4 : step ? -1 : 0)
  if (!boy) {
    frame(ink, 4, 15, 24, 22, 5)
    frame(hairD, 5, 16, 22, 20, 4)
    box(hair, 5, 18, 3, 15)
    box(hair, 24, 18, 3, 15)
    box(lit, 6, 26, 1, 5)
    box(lit, 25, 24, 1, 5)
    if (whale || gem) {
      for (const x of [2, 25]) {
        frame(ink, x, 17, 5, 18, 2)
        frame(hair, x + 1, 18, 3, 16)
        box(hairD, x + 2, 30, 2, 3)
      }
    }
  }
  for (const [x, y] of [
    [10, sit ? 34 : 38 + Math.min(0, step)],
    [17, sit ? 34 : 38 - Math.max(0, step)],
  ]) {
    box(ink, x, y, 6, 8)
    box(white, x + 1, y, 4, 4)
    box(boots, x + 1, y + 4, 4, 2)
    box(ink, x + (side ? 1 : 0), y + 6, 6, 2)
  }
  frame(ink, 8, 26, 16, 14, 3)
  frame(dark, 9, 27, 14, 12, 2)
  box(shirt, 10, 28, 12, 8)
  if (!boy) {
    box(ink, 7, 36, 18, 5)
    box(dark, 8, 36, 16, 4)
    box(white, 9, 39, 14)
    for (let x = 10; x < 24; x += 4) box(shirt, x, 36, 2, 3)
  }
  for (const x of [6, 21]) {
    const y = jump ? 23 : row === 5 && col === 3 && x > 16 ? 25 : 28
    frame(ink, x, y, 6, 10, 2)
    frame(shirt, x + 1, y + 1, 4, 7)
    box(skin, x + 2, y + (jump ? 0 : 7), 3, 2)
  }
  if (gem) {
    frame(white, 7, 26, 18, 5)
    box('#d4c7fa', 8, 30, 16)
  }
  if (!back) {
    if (!boy) {
      line(white, 11, 28, 16, 33)
      line(white, 21, 28, 16, 33)
      star(trim, 16, 31, 2)
      box(trim, 16, 34, 1, 3)
    }
    if (code) {
      box(white, 13, 29, 6, 9)
      frame(dark, 14, 32, 4, 4)
      box(trim, 15, 33, 2, 2)
    }
  }
  if (boy) {
    frame(ink, 7, 25, 18, 6)
    box(trim, 8, 26, 16, 4)
    box(trim, 10, 29, 4, 6)
    box('#ffc481', 11, 32, 3)
  }
  // Chibi head and fringe
  if (row === 5 && col === 1) ctx.translate(-1, 1)
  oval(ink, 16, 15, 13, 12)
  frame(ink, 4, 10, 25, 16, 6)
  oval(hairD, 16, 15, 12, 11)
  oval(hair, 16, 13, 11, 9)
  if (boy) {
    line(ink, 12, 5, 9, 1, 2)
    line(hair, 12, 5, 10, 3, 2)
  }
  if (!back) {
    const dx = side ? 3 : 0
    frame(ink, 6 + dx, 13, 20, 14, 4)
    frame(skin, 7 + dx, 14, 18, 12, 4)
    box(skin, 8 + dx, 17, 16, 7)
    for (const x of side ? [20] : [10, 19]) {
      if (happy || (row === 4 && col === 2)) {
        box(ink, x, 20, 4)
        box(ink, x + 1, 19, 2)
      } else {
        box(ink, x, 17, 4, 2)
        box(ink, x + 1, 19, 3, 3)
        box(shade(shirt, -58), x + 1, 20, 2, 2)
        box(white, x + 1, 18)
      }
      box(blush, x - 1, 22, 3)
    }
    box('#ad6057', 15 + dx, 23, happy ? 3 : 2, happy ? 2 : 1)
    frame(hair, 6, 9, 20, 6, 2)
    for (const [x, y, w] of [
      [6, 18, 3],
      [8, 16, 3],
      [12, 14, 3],
      [15, 17, 3],
      [17, 14, 2],
      [21, 16, 3],
      [24, 19, 2],
    ]) {
      box(hairD, x, y - 2, w, 2)
      box(hair, x, 11, w, y - 12)
    }
  } else {
    frame(hair, 6, 11, 21, 13, 3)
    box(hairD, 10, 23, 14)
  }
  box(lit, 9, 8, 5, 2)
  box(lit, 7, 10, 3, 1)
  box(lit, 16, 7, 4)
  box(lit, 21, 10, 3, 2)
  if (whale) {
    frame(ink, 2, 10, 9, 6, 2)
    frame('#3994da', 3, 11, 7, 4)
    box(trim, 4, 12, 5, 2)
    box(ink, 5, 12)
    box(white, 4, 14, 4)
    box(trim, 10, 9, 2, 4)
    box(trim, 9, 9, 4)
    box(white, 6, 8, 1, 2)
    box(white, 4, 7, 2)
  } else if (gem) {
    for (const [x, y, r] of [
      [24, 11, 4],
      [27, 6, 2],
    ]) {
      star('#8a5562', x, y, r + 1)
      star(trim, x, y, r)
      box(white, x, y)
    }
  } else if (code) {
    line(ink, 4, 16, 7, 7, 2)
    line(ink, 7, 7, 13, 3, 2)
    box(ink, 12, 3, 9, 2)
    line(ink, 20, 3, 26, 9, 2)
    for (const x of side ? [6] : [2, 25]) {
      frame(ink, x, 14, 6, 9, 2)
      frame(shirt, x + 1, 15, 4, 7)
      box(trim, x + 2, 17, 2, 3)
    }
  } else if (!boy) star(trim, 7, 11, 3)
  if (row === 4 && col === 1) {
    frame(ink, 8, 31, 16, 8)
    box('#b26346', 9, 32, 14, 6)
    box(white, 16, 32, 1, 6)
  }
  return c
}
export function dollSheet(a: Appearance) {
  const c = canvas(128, 288),
    ctx = c.getContext('2d')!
  for (let r = 0; r < 6; r++) for (let i = 0; i < 4; i++) ctx.drawImage(doll(a, r, i), i * 32, r * 48)
  return c
}
