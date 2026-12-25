import { Rectangle, Texture, TilingSprite, type Sprite, type Container } from 'pixi.js'
import { animation, type Skin, type Slot, type Mode } from '../../shared/mods'
import type { SpriteState, Room } from '../../shared/model'
import { skins } from './catalog'

function state(a: SpriteState): Slot {
  if (a.jump) return 'jump'
  if (a.reaction === 'happy') return 'happy'
  if (a.walking) return a.facing === 'up' ? 'walk_up' : a.facing === 'down' ? 'walk_down' : 'walk_side'
  if (a.reaction) return a.reaction === 'reading' ? 'read' : a.reaction
  if (a.partner || a.following) return 'hold_hand'
  if (a.agent?.state === 'idle') {
    if (a.agent.idle === 'sleep') return 'sleep'
    if (a.agent.idle === 'read_book') return 'read'
  }
  if (a.seat) return 'sit'
  if (a.agent?.state === 'thinking') return 'thinking'
  return 'idle'
}

// Per-stage texture lifetime. Only frames actually displayed are sliced.
export class ModArt {
  private sheets = new Map<string, Texture | null>()
  private frames = new Map<string, Texture>()
  private dead = false
  constructor(private rebuild: () => void) {}
  get(src?: string, mode: Mode = 'smooth', ground = false) {
    if (!src) return
    const key = (ground ? 'ground:' : '') + mode + src
    if (!this.sheets.has(key)) {
      this.sheets.set(key, null)
      const image = new Image()
      if (src.startsWith('aw-mod:')) image.crossOrigin = 'anonymous'
      image.src = src
      void image
        .decode()
        .then(() => {
          if (this.dead || image.width > 8192 || image.height > 8192 || image.width * image.height > 33554432)
            return
          const texture = Texture.from(image, true)
          texture.source.scaleMode = mode === 'smooth' ? 'linear' : 'nearest'
          this.sheets.set(key, texture)
          if (ground) this.rebuild()
        })
        .catch(() => {
          /* Missing art keeps the procedural fallback. */
        })
    }
    return this.sheets.get(key)
  }
  private slice(s: Skin, slot: Slot, left: boolean, now: number) {
    const { frame: f, flip } = animation(s, slot, left)
    const sheet = this.get(f.sheet, s.renderMode)
    if (!sheet) return
    const cols = sheet.width / f.frameW,
      rows = sheet.height / f.frameH
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols * rows < f.frames) return
    const i = Math.floor((now * f.fps) / 1000) % f.frames
    const key = [s.skinId, f.sheet, f.frameW, f.frameH, i].join(':')
    let texture = this.frames.get(key)
    if (!texture) {
      texture = new Texture({
        source: sheet.source,
        frame: new Rectangle((i % cols) * f.frameW, Math.floor(i / cols) * f.frameH, f.frameW, f.frameH),
      })
      this.frames.set(key, texture)
    }
    return { texture, flip }
  }
  actor(body: Sprite, a: SpriteState, now: number, lit: boolean) {
    const s = skins[a.skinId]
    if (!s) return false
    const slot = state(a)
    const pose = a.seat && !s.states[slot] ? 'sit' : slot
    const frame = this.slice(s, pose, a.facing === 'left', now) ?? this.slice(s, 'idle', false, now)
    if (!frame) return false
    body.texture = frame.texture
    body.roundPixels = s.renderMode === 'pixel'
    const k = (s.displayHeightTiles * 32) / frame.texture.height
    body.scale.set(frame.flip ? -k : k, k)
    body.anchor.set(s.anchor.x, s.anchor.y)
    body.tint = lit ? 0xffedbe : 0xffffff
    return true
  }
  backdrop(r: Room) {
    // Whole-room paintings never repeat, even in a pixel-mode pack.
    return this.get(r.backdropTexture, 'smooth', true)
  }
  ground(scene: Container, r: Room) {
    const texture = this.get(r.groundTexture, r.renderMode, true)
    if (!texture) return
    const strip = (x: number, y: number, w: number, h: number) => {
      if (w <= 0 || h <= 0) return
      const tile = new TilingSprite({ texture, width: w * 32, height: h * 32 })
      tile.tileScale.set(32 / texture.width, 32 / texture.height)
      tile.position.set(x * 32, y * 32)
      tile.zIndex = -99
      scene.addChild(tile)
    }
    // Leave the built-in carpet/path and the boundary doorways unobscured.
    const rect = r.rug ?? r.path
    if (!rect) return strip(1, 1, r.width - 2, r.height - 2)
    const [x, y, w, h] = rect
    strip(1, 1, r.width - 2, y - 1)
    strip(1, y + h, r.width - 2, r.height - 1 - y - h)
    strip(1, Math.max(1, y), x - 1, h + Math.min(0, y - 1))
    strip(x + w, Math.max(1, y), r.width - 1 - x - w, h + Math.min(0, y - 1))
  }
  destroy() {
    this.dead = true
    for (const t of this.frames.values()) t.destroy(false)
    for (const t of this.sheets.values()) t?.destroy(true)
    this.frames.clear()
    this.sheets.clear()
  }
}
