// Vite's file index avoids network requests for missing art. No user-controlled paths.
const images = import.meta.glob<string>(['/src/assets/*/*.png', '/assets/*/*.png'], {
  eager: true,
  query: '?url',
  import: 'default',
})
const meta = import.meta.glob<{ width?: number; height?: number }>(
  ['/src/assets/*/*.json', '/assets/*/*.json'],
  { eager: true, import: 'default' },
)
export function url(key: string) {
  return images['/src/assets/' + key + '.png'] ?? images['/assets/' + key + '.png']
}
export async function art(key: string, w: number, h: number) {
  const src = url(key)
  if (!src) return
  const m = meta['/src/assets/' + key + '.json'] ?? meta['/assets/' + key + '.json']
  const img = new Image()
  img.src = src
  try {
    await img.decode()
  } catch {
    return
  }
  if (img.width !== (m?.width ?? w) || img.height !== (m?.height ?? h)) return
  if (key.startsWith('sprites/') && (img.width !== 128 || img.height !== 288)) return
  return img
}
