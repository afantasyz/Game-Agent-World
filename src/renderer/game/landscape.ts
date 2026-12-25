import { canvas, pen } from './pixel'

// Hand-built pixel panorama. All coordinates are virtual pixels on a 480 × 300 stage.
export function panorama() {
  const c = canvas(480, 300)
  const { ctx, box, oval, line, star, glow, rand, pick, frame } = pen(c, 4242)
  const sky = ctx.createLinearGradient(0, 0, 0, 217)
  ;['#161937', '#243368', '#5557a1', '#b67bb7', '#ffad92', '#ffe0a5'].forEach((s, i) =>
    sky.addColorStop(i / 5, s),
  )
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, 480, 300)
  for (let i = 0; i < 330; i++) {
    const x = rand(480),
      y = rand(149)
    box(pick(['#ffffff80', '#fff7b9', '#bcbdea', '#ffffff50']), x, y)
  }
  for (const [x, y] of [
    [224, 60],
    [322, 47],
    [285, 88],
    [356, 17],
    [454, 76],
    [53, 22],
    [178, 32],
    [24, 119],
    [421, 53],
    [260, 17],
  ]) {
    glow(x, y, 8, '#ffdc9555')
    star('#ffefb7', x, y, 2)
  }
  for (const [x, y] of [
    [265, 50],
    [453, 19],
    [161, 84],
  ]) {
    for (let i = 0; i < 29; i++)
      box('rgba(255,229,197,' + (1 - i / 29) + ')', x + i, y - Math.floor(i * 0.43))
    star('#fff9dc', x, y, 1)
  }
  glow(391, 48, 48, '#ffdfa04d')
  oval('#ffe39a', 391, 48, 16)
  oval('#fff7ce', 391, 47, 15)
  oval('#ffebba', 383, 52, 3)
  oval('#ffebba', 396, 38, 2)
  function cloud(x: number, y: number, r: number) {
    for (let i = 0; i < 13; i++) {
      const dx = rand(r * 2) - r,
        dy = rand(Math.floor((r - Math.abs(dx)) * 0.38) + 1)
      const w = rand(14) + 6
      oval('#6f64a6', x + dx, y - dy, w, 4)
      oval('#a67cbb', x + dx, y - dy + 2, w, 4)
      oval('#d594ba', x + dx, y - dy + 3, w, 3)
    }
    for (let i = 0; i < 14; i++) box('#ffc4b7', x - r + rand(2 * r), y + rand(5), rand(20) + 4)
  }
  cloud(451, 94, 49)
  cloud(224, 126, 59)
  cloud(290, 112, 27)
  cloud(74, 103, 55)
  cloud(127, 142, 56)
  for (let i = 0; i < 22; i++) box('#ffd1b48a', rand(480), 144 + rand(28), rand(36) + 6)
  function pine(x: number, y: number, h: number, a: string, b: string, d: string) {
    box(a, x - 1, y - h, 3, h)
    for (let i = 0; i < 7; i++) {
      const w = Math.floor((0.038 + 0.021 * i) * h),
        v = y - h + Math.floor(i * h * 0.108)
      for (let j = 0; j < w + 3; j++) {
        const k = Math.floor(j * 0.9)
        box(a, x - k, v + j, 2 * k + 1, 3)
        box(b, x - k, v + j, k + rand(3), 2)
        if (i % 2 === 0 || rand(3)) box(d, x - k, v + j, rand(3) + 1)
        if (j > w - 1) for (let p = 0; p < 5; p++) box(a, x + rand(k * 2) - k, v + j + 2, 2, rand(4))
      }
    }
  }
  for (let l = 0; l < 3; l++) {
    const color = ['#91669b', '#674f87', '#474272'][l]
    let noise = 0
    for (let x = 0; x < 480; x++) {
      noise = noise * 0.92 + rand(3) - 1
      const y = Math.round(152 + 14 * l + 15 * Math.sin(x / 36 + l) + 10 * Math.sin(x / 17 + l * 3) + noise)
      box(color, x, y, 1, 219 - y)
      if (l > 0 && rand(6) === 0) pine(x, y + 2, 6 + rand(9), color, color, color)
    }
  }
  for (let y = 192; y < 260; y++) {
    box(y < 197 ? '#ffa79b' : y < 204 ? '#cd83a1' : y < 219 ? '#92669d' : '#694f87', 0, y, 480)
    for (let i = 0; i < 15; i++)
      box(pick(['#ffc49888', '#614d912e', '#ffe5b888']), rand(480), y, rand(12) + 1)
  }
  for (let i = 0; i < 72; i++) box('#ffda99', 232 + rand(42), 192 + rand(19), rand(9) + 1)
  for (let x = 0; x < 510; x += 8 + rand(7)) {
    const y = 243 + Math.sin(x * 0.037) * 9
    if (x > 196 && x < 286) continue
    pine(x, y, rand(64) + 46, '#28284c', '#343562', '#514578')
  }
  for (const [x, h] of [
    [279, 85],
    [300, 119],
    [437, 98],
    [461, 140],
    [476, 113],
    [254, 57],
    [12, 98],
  ]) {
    pine(x, 216, h, '#1c203b', '#243555', '#485584')
  }
  // Banks of grass overlooking the lake.
  for (let x = 0; x < 480; x++) {
    const y = Math.floor(205 + 17 * Math.sin(x / 97) + x * 0.04 + rand(3))
    box('#273346', x, y, 1, 300 - y)
    box('#666142', x, y, 1, 17 + rand(10))
    box('#414c42', x, y + 8 + rand(6), 1, 23 + rand(8))
    box('#aa804a', x, y, 1, rand(5))
  }
  const ink = '#261e33',
    dark = '#47293b',
    wood = '#804136',
    light = '#c0693b',
    gold = '#ffb358',
    cream = '#fff2ae'
  function fence(x: number, y: number, count: number) {
    for (const dy of [0, 7]) {
      box(ink, x, y + dy, 16 * count, 5)
      box(wood, x, y + dy, 16 * count, 3)
      box(light, x, y + dy, 16 * count)
    }
    for (let i = 0; i <= count; i++) {
      frame(ink, x + i * 16 - 1, y - 5, 7, 22)
      frame(wood, x + i * 16, y - 5, 5, 19)
      box(light, x + i * 16, y - 4, 2, 17)
      box(gold, x + i * 16 + 1, y - 5, 3)
    }
  }
  fence(216, 202, 5)
  fence(418, 198, 5)
  // Stone walk.
  for (let i = 0; i < 20; i++) {
    const x = 354 + Math.sin(i * 0.25) * 19 - i * 0.65,
      y = 210 + i * 5
    oval('#554244', x, y, 11 + i * 2, 7)
    for (let j = 0; j < 5; j++) {
      const u = x + (j - 2) * (6 + i * 0.81) + rand(3)
      frame(pick(['#a16b57', '#83565a', '#c0835b', '#78515b']), u - 5 - i * 0.3, y, 6 + i * 0.74, 4)
      box('#e4a56899', u - 3 - i * 0.3, y, 3 + i * 0.42)
    }
  }
  // Warm timber cottage with scalloped roof, chimney and glowing attic.
  function windowPane(x: number, y: number, w: number, h: number) {
    frame(ink, x - 4, y - 4, w + 8, h + 9, 2)
    box(light, x - 2, y - 2, w + 4, h + 4)
    box(dark, x - 1, y - 1, w + 2, h + 2)
    box('#f58938', x, y, w, h)
    box('#ffbe50', x + 1, y + 3, w - 2, h - 4)
    box(cream, x + 2, y + 6, w - 4, h - 8)
    box(wood, x + w / 2 - 1, y, 2, h)
    box(wood, x, y + h * 0.45, w, 2)
    box(gold, x - 4, y + h + 2, w + 8, 2)
    glow(x + w / 2, y + h / 2, 26, '#ffa13555')
  }
  function chimney(x: number, y: number) {
    for (let i = 0; i < 8; i++) oval('#fbc4c12e', x + 7 + Math.sin(i) * 5 + i * 1.8, y - 6 - i * 6, 4 + i, 5)
    box(ink, x, y, 16, 40)
    for (let i = 0; i < 7; i++) {
      box(wood, x + 2, y + 6 * i, 12, 5)
      box(light, x + 2, y + 6 * i, i % 2 ? 4 : 9, 5)
    }
    box(dark, x - 2, y, 20, 7)
    box('#c46a52', x - 2, y, 20, 3)
  }
  chimney(393, 94)
  box(ink, 288, 147, 137, 68)
  box('#513146', 292, 153, 129, 58)
  for (let i = 0; i < 9; i++) {
    box(wood, 292, 153 + i * 6, 128, 5)
    box('#a55438', 292, 153 + i * 6, 128)
  }
  for (const x of [292, 311, 377, 416]) box(dark, x, 150, 5, 60)
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 13; j++)
      frame(pick(['#705060', '#4a394d', '#90605d']), 289 + j * 10 + (i % 2) * 3, 204 + i * 4, 10, 4)
  function roof(y: number, x1: number, x2: number, n: number, slope: number) {
    for (let i = 0; i < n; i++) {
      const x = Math.round(x1 - i * slope),
        w = x2 - x + Math.round(i * slope)
      box(ink, x - 3, y + i * 5, w + 6, 11)
      box('#663149', x, y + i * 5, w, 6)
      for (let j = 0; j < w - 2; j += 9) {
        const u = x + j + 1,
          v = y + 5 * i
        const col = pick(['#a34547', '#b24d43', '#c45940', '#91394a'])
        frame(col, u, v, Math.min(8, w - j - 1), 5)
        box(i === 0 ? '#ffad68' : '#da6a50', u + 1, v, Math.min(6, w - j - 1))
        box('#79304a', u, v + 4, Math.min(w - j - 1, 6))
      }
    }
  }
  roof(111, 307, 409, 9, 3)
  box(ink, 279, 157, 155, 7)
  box(light, 279, 157, 155, 2)
  windowPane(298, 174, 16, 21)
  windowPane(389, 170, 20, 25)
  // Forward gable.
  box(ink, 320, 145, 65, 68)
  for (let i = 0; i < 21; i++) {
    const dx = Math.min(30, i * 2.6)
    box(i % 2 ? '#db8850' : '#e99753', 352 - dx, 106 + i * 5, dx * 2, 5)
  }
  for (const x of [323, 376]) {
    box(dark, x, 148, 6, 62)
    box(light, x + 1, 149, 2, 58)
  }
  box(dark, 321, 155, 62, 6)
  box('#a35338', 322, 156, 60, 2)
  for (const d of [-1, 1]) {
    for (let i = 42; i >= 0; i--) {
      const x = 352 + d * i,
        y = 95 + Math.floor(i * 1.28)
      box(ink, x - 4, y, 9, 17)
    }
    for (let i = 42; i >= 0; i--) {
      const x = 352 + d * i,
        y = 95 + Math.floor(i * 1.28)
      box('#85333d', x - 2, y, 5, 12)
      box('#d7573e', x - 3, y, 7, 6)
      box('#ff9351', x - 3, y, 7, 2)
      box('#e28746', x - 1, y + 10, 3, 2)
      if (i % 6 === 0) box('#ad4037', x - 2, y + 2, 5, 3)
    }
  }
  oval(dark, 352, 137, 13)
  oval('#f9a345', 352, 137, 10)
  oval(cream, 352, 137, 8)
  box(wood, 351, 128, 3, 19)
  box(wood, 343, 136, 19, 3)
  glow(352, 137, 23, '#ffb24177')
  frame(dark, 338, 165, 28, 47, 5)
  frame('#9d5139', 341, 168, 22, 43, 3)
  for (let i = 0; i < 5; i++) box('#723539', 341 + i * 5, 172, 1, 38)
  windowPane(346, 174, 12, 13)
  box(gold, 358, 196, 3, 3)
  for (let i = 0; i < 3; i++) {
    box(ink, 336 - i * 3, 209 + i * 4, 32 + i * 6, 6)
    box(i === 0 ? gold : light, 336 - i * 3, 209 + i * 4, 32 + i * 6, 2)
  }
  function lamp(x: number, y: number) {
    frame(ink, x - 4, y - 2, 9, 14)
    box('#fc9336', x - 3, y, 7, 9)
    box(cream, x - 2, y + 1, 5, 7)
    box(ink, x - 5, y - 2, 11, 2)
    box(ink, x - 1, y - 5, 3, 4)
    glow(x, y + 4, 25, '#ffa42499')
  }
  lamp(331, 177)
  lamp(373, 177)
  // Chimney caps, dormer crest, trailing vines, door garland.
  star(cream, 352, 97, 3)
  glow(352, 97, 14, '#ffc95066')
  for (let j = 0; j < 2; j++) {
    const x = j ? 384 : 281
    for (let i = 0; i < 48; i++) {
      const y = 158 + Math.round(Math.sin((i / 47) * Math.PI) * 6)
      box(ink, x + i, y)
      if (i % 7 === 1) {
        box('#ffc14c', x + i, y + 1, 2, 3)
        box(cream, x + i, y + 1)
        glow(x + i, y + 2, 8, '#ffac4480')
      }
    }
  }
  function bush(x: number, y: number, w: number) {
    oval('#1d2639', x, y, w, Math.floor(w * 0.6))
    for (let i = 0; i < 42; i++) {
      const u = x + rand(w * 2) - w,
        v = y - rand(Math.floor(w * 0.65))
      oval(pick(['#263946', '#364d45', '#476052', '#596345']), u, v, rand(4) + 2, 3)
      if (rand(3) === 0) box('#9d9849', u, v - 3, 3, 2)
    }
  }
  for (const x of [283, 306, 402, 424, 445]) bush(x, 214, 13)
  for (let i = 0; i < 1050; i++) {
    const x = rand(480),
      y = 204 + rand(95),
      v = (y - 210) / 5
    if (Math.abs(x - (354 + Math.sin(v * 0.25) * 19 - v * 0.65)) < 14 + v * 2.2) continue
    const col = pick(['#949744', '#1f323e', '#466056', '#385046', '#596546'])
    line(col, x, y, x - 1, y - rand(4), 2)
    if (rand(9) === 0) {
      const t = pick(['#ffa855', '#e77d76', '#ffc66e', '#c795cb', '#eee0a2'])
      box(t, x - 1, y - 3, 4, 2)
      box(t, x, y - 4, 2, 4)
      box('#ffde77', x, y - 3)
    }
  }
  // A little red postbox and a footpath lantern.
  box(ink, 286, 221, 7, 23)
  box(light, 287, 221, 3, 20)
  frame(ink, 277, 208, 27, 17, 3)
  frame('#bc4942', 279, 210, 23, 13, 3)
  frame('#f46b45', 279, 210, 13, 13, 3)
  box(dark, 281, 215, 9, 2)
  box(cream, 282, 212, 6)
  box(wood, 297, 203, 2, 14)
  box('#ffbb42', 297, 203, 7, 5)
  box(ink, 404, 213, 6, 30)
  box(wood, 405, 213, 2, 28)
  lamp(406, 207)
  for (const [x, y, w] of [
    [468, 265, 38],
    [436, 288, 28],
    [384, 304, 30],
    [218, 295, 27],
    [192, 279, 29],
    [21, 296, 50],
  ])
    bush(x, y, w)
  for (let i = 0; i < 54; i++) {
    const x = rand(480),
      y = rand(122) + 155
    glow(x, y, 6, '#ffca443d')
    box('#ffda71', x, y, rand(2) + 1)
  }
  return c.toDataURL()
}
