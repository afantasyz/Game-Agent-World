export const FRIDGE = 'obj_kitchen_fridge'
export const EASEL = 'obj_study_easel'
export const COMPUTER = 'obj_study_computer'
export const maxFiles = 32
export const maxCharacters = 8000
export const maxImageBytes = 8 * 1024 * 1024
export const defaultPaintingTitle = '雨后的庭院'
export const filenamePattern = /^[a-zA-Z0-9_\u4e00-\u9fa5.-]{1,64}\.(txt|md)$/
export const filenameHint = '文件名限 1–64 个汉字、字母、数字、点、横线或下划线，后缀 .txt 或 .md'
export type FileInfo = { filename: string; size: number; author: string; updated_at: number }
export type SharedText = FileInfo & { content: string }
export type Artwork = { file?: string; author?: string; title: string; caption: string; updatedAt: number }
export type Painting = {
  title: string
  caption: string
  has_custom_image: boolean
  author?: string
  revision?: number
}
export type Picture = { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' | 'image/webp' }

export type StudioReply = {
  picture?: Picture
  ticket?: string
  painting?: Painting
  files?: FileInfo[]
  draft?: Pick<SharedText, 'filename' | 'content'>
  exported?: boolean
}
