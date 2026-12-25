import { maxImageBytes, type Picture } from '../../shared/furniture'

export type StagePicture = (picture: Picture) => string
type Block = {
  type: string
  text?: string
  data?: string
  image_url?: string | { url: string }
  mimeType?: string
  resource?: { blob?: string; mimeType?: string }
}

// Consume MCP ImageContent / embedded images, plus common image generators'
// structured b64_json and data URIs. Never open a returned file path or URL.
export function collectPictures(blocks: Block[], structured: unknown, stage: StagePicture) {
  const files: string[] = []
  const seen = new Set<string>()
  let rejected = false
  function add(data: string, declared?: string) {
    data = data.replace(/[\r\n\t ]/g, '')
    const uri = /^data:(image\/[\w.+-]+);base64,/i.exec(data)
    if (uri) {
      declared ??= uri[1]
      data = data.slice(uri[0].length)
    }
    if (seen.has(data)) return
    seen.add(data)
    if (
      files.length >= 4 ||
      data.length > 4 * Math.ceil(maxImageBytes / 3) ||
      !/^[a-z0-9+/]+={0,2}$/i.test(data)
    ) {
      rejected = true
      return
    }
    const mime =
      declared?.toLowerCase().replace(/^image\/jpg$/, 'image/jpeg') ??
      (data.startsWith('iVBOR')
        ? 'image/png'
        : data.startsWith('/9j/')
          ? 'image/jpeg'
          : data.startsWith('UklGR')
            ? 'image/webp'
            : '')
    if (mime !== 'image/png' && mime !== 'image/webp' && mime !== 'image/jpeg') {
      rejected = true
      return
    }
    try {
      files.push(stage({ bytes: Buffer.from(data, 'base64'), mime }))
    } catch {
      rejected = true
    }
  }
  function scan(value: unknown, depth = 0) {
    if (depth > 8) return
    if (typeof value === 'string') {
      if (/^(?:iVBORw0KGgo|\/9j\/|UklGR)/.test(value) && value.length >= 32) {
        add(value)
        return
      }
      for (const match of value.matchAll(/data:(image\/[\w.+-]+);base64,([a-z0-9+/]+=*)/gi))
        add(match[2], match[1])
    } else if (Array.isArray(value)) {
      for (const child of value) scan(child, depth + 1)
    } else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      const mime = record.mimeType ?? record.mime_type
      for (const [key, part] of Object.entries(record)) {
        if (
          typeof part === 'string' &&
          !part.startsWith('data:') &&
          (key === 'b64_json' ||
            key === 'image_base64' ||
            ((key === 'data' || key === 'base64') && typeof mime === 'string' && mime.startsWith('image/')))
        ) {
          add(part, typeof mime === 'string' ? mime : undefined)
        } else scan(part, depth + 1)
      }
    }
  }
  for (const item of blocks) {
    const url = typeof item.image_url === 'string' ? item.image_url : item.image_url?.url
    if (url && /^data:image\//i.test(url)) add(url, item.mimeType)
    else if (item.type === 'image') add(item.data ?? '', item.mimeType)
    else if (item.type === 'image_url' && url) rejected = true
    if (item.type === 'resource' && item.resource?.mimeType?.startsWith('image/') && item.resource.blob)
      add(item.resource.blob, item.resource.mimeType)
    if (item.type === 'text' && item.text) {
      const text = item.text.trim()
      if (text.startsWith('{') || text.startsWith('[')) {
        try {
          scan(JSON.parse(text))
          continue
        } catch {
          /* plain text */
        }
      }
      scan(text)
    }
  }
  scan(structured)
  if (!files.length && !rejected) return
  return {
    ok: files.length > 0,
    upload_files: files,
    ...(files.length
      ? {
          upload_example: { target_entity_id: 'obj_study_easel', action: 'write_note', text: files[0] },
          upload_hint:
            '图片在你的临时投画区。对 obj_study_easel 先 read，再直接 write_note：文件名\n标题\n说明。',
        }
      : {}),
    ...(rejected
      ? {
          upload_error:
            (files.length ? '部分图片未接收。' : '本次没有可投文件。') +
            '请返回有效 PNG/JPEG/WebP 图片数据，每次最多 4 张，单张 ≤8 MB。',
        }
      : {}),
  }
}
