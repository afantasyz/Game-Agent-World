import type { Picture } from '../../shared/furniture'
import { canvas } from './pixel'

export async function decodePicture(picture: Picture) {
  const img = new Image()
  img.src = URL.createObjectURL(new Blob([new Uint8Array(picture.bytes)], { type: picture.mime }))
  try {
    await img.decode()
    return img
  } catch {
    URL.revokeObjectURL(img.src)
    throw Error('图片解码失败，请换一张图片')
  }
}

// Cover the paper, not the entire prop. The Q-version paper is a trapezoid
// with the palette in front of its lower right corner. Coordinates are in
// the existing 256x300 art frame, scaled with the actual displayed sprite.
export function miniature(image: HTMLImageElement, illustrated: boolean) {
  const c = canvas(256, illustrated ? 300 : 256)
  const ctx = c.getContext('2d')!
  const [x, y, w, h] = illustrated ? [41, 65, 174, 109] : [48, 52, 160, 112]
  if (illustrated) {
    ctx.beginPath()
    ctx.moveTo(54, 71)
    ctx.quadraticCurveTo(54, 65, 61, 65)
    ctx.lineTo(195, 65)
    ctx.quadraticCurveTo(202, 65, 203, 71)
    ctx.lineTo(214, 166)
    ctx.quadraticCurveTo(215, 174, 208, 174)
    ctx.bezierCurveTo(198, 149, 158, 152, 139, 174)
    ctx.lineTo(48, 174)
    ctx.quadraticCurveTo(41, 174, 42, 166)
    ctx.closePath()
    ctx.clip()
  }
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight)
  const sw = w / scale,
    sh = h / scale
  ctx.fillStyle = '#fff7de'
  ctx.fillRect(x, y, w, h)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, (image.naturalWidth - sw) / 2, (image.naturalHeight - sh) / 2, sw, sh, x, y, w, h)
  return c
}
