import { Application, Container, Rectangle, Sprite, Texture } from 'pixi.js'
import 'pixi.js/unsafe-eval' // use Pixi's precompiled shaders under Electron CSP
import { rooms, roomInfo, defenseArt, gomokuArt, itemInfo } from './catalog'
import { GOMOKU_TABLE } from '../../shared/gomoku'
import { GomokuStage } from './gomokuStage'
import { gomokuTableArt } from './gomokuArt'
import { GAME_CONSOLE, roleNames } from '../../shared/defense'
import { DefenseStage, type BattleCamera } from './defenseStage'
import { arenaArt } from './defenseArt'
import { itemArt, seatOffset, surfacePoint } from './itemArt'
import { EASEL } from '../../shared/furniture'
import { miniature } from './easel'
import { placeBubble, measureBubble, type BubbleRect } from './bubbles'
import { ModArt } from './modArt'
import { HOST, type Point, type Snapshot, type SpriteState, type Zone } from '../../shared/model'
import { art } from './assets'
import { canvas, pen } from './pixel'
import { dollSheet } from './characters'
import { landscape, furniture, isDeskAccessory } from './roomArt'

type ImageSource = HTMLCanvasElement | HTMLImageElement
const filters = {
  sunny: [0xfff6e0, 0.06],
  cloudy: [0xcbd5e1, 0.12],
  rainy: [0x64748b, 0.22],
  night_clear: [0x1e293b, 0.42],
}
const frame = (a: SpriteState, t: number) => {
  if (a.jump) return 19
  if (a.reaction === 'reading') return 17
  if (a.reaction === 'happy') return 20
  if (a.reaction === 'surprised') return 22
  if (!a.walking && (a.following || a.partner)) return 23
  if (!a.walking && a.agent?.online && a.agent.state === 'idle') {
    if (a.agent.idle === 'sleep') return 18
    if (a.agent.idle === 'read_book') return 17
  }
  if (a.seat) return 16
  if (!a.walking && a.skinId === 'ai_deepseek' && t % 8000 < 850) return 21
  return ['down', 'up', 'left', 'right'].indexOf(a.facing) * 4 + (a.walking ? Math.floor(t / 120) % 4 : 0)
}
function border(img: ImageSource) {
  const c = canvas(img.width + 4, img.height + 4),
    { ctx } = pen(c)
  for (const [x, y] of [
    [0, 2],
    [4, 2],
    [2, 0],
    [2, 4],
  ])
    ctx.drawImage(img, x, y)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = '#ffef90'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.drawImage(img, 2, 2)
  return c
}
function spriteText(parent: HTMLElement, cls: string) {
  const el = document.createElement('span')
  el.className = cls
  parent.append(el)
  return el
}

export class Stage {
  private app = new Application()
  private scene = new Container()
  private labels = document.createElement('div')
  private mods = new ModArt(() => {
    this.dirty = true
  })
  private textures = new Map<string, Texture>()
  private images = new Map<string, ImageSource>()
  private frames = new Map<string, Texture[]>()
  private positions = new Map<string, Point>()
  private last?: Snapshot
  private time = 0
  private area?: Zone
  private dirty = true
  private dead = false
  private ready = false
  private viewportSize?: ResizeObserver
  private people = new Map<string, { body: Sprite; shadow: Sprite; tag: HTMLElement; bubble: HTMLElement }>()
  private props = new Map<string, { base: Sprite; outline: Sprite; light: Sprite; decor: Sprite[] }>()
  private easel?: Sprite
  private painting?: HTMLImageElement
  private particles: Sprite[] = []
  private koi: Sprite[] = []
  private veil = new Sprite(Texture.WHITE)
  private marker = new Sprite()
  private gates: { tag: HTMLElement; x: number; y: number; zone: Zone }[] = []
  private covers = new Set<string>()
  private switchTime = 0
  private pointer?: Point
  private hovered?: string
  private zoom = 2
  private defense?: DefenseStage
  private gomoku?: GomokuStage
  private camera?: BattleCamera
  private shot?: Snapshot
  constructor(
    private root: HTMLElement,
    private click: (p: Point, id?: string, revision?: number) => void,
  ) {}
  async init() {
    await this.app.init({
      resizeTo: this.root,
      backgroundAlpha: 0,
      roundPixels: false,
      antialias: false,
      resolution: 1,
      autoDensity: false,
    })
    this.ready = true
    if (this.dead) {
      this.destroy()
      return
    }
    this.app.ticker.maxFPS = 60
    const view = this.app.canvas
    this.root.append(view, this.labels)
    // Pixi listens for window resizes, not for grid changes such as opening
    // private recipients. Keep all four board edges inside the visible area.
    this.viewportSize = new ResizeObserver(() => {
      const { width, height } = this.app.screen
      if (width !== this.root.clientWidth || height !== this.root.clientHeight) this.app.resize()
    })
    this.viewportSize.observe(this.root)
    this.labels.className = 'overlays'
    this.app.stage.addChild(this.scene)
    const point = (e: PointerEvent) => {
      const r = view.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    view.onpointermove = (e) => {
      this.pointer = point(e)
    }
    view.onpointerleave = () => {
      this.pointer = undefined
    }
    view.oncontextmenu = (e) => e.preventDefault()
    view.onpointerdown = (e) => {
      if (!this.shot || ![0, 2].includes(e.button)) return
      const p = this.mapPoint(point(e))
      if (this.shot.gomoku) {
        const cell = this.gomoku?.hit(this.shot.gomoku, p)
        if (cell && e.button === 0) this.click(cell, undefined, this.shot.gomoku.turnRevision)
        return
      }
      if (this.gomoku) return
      const id = this.hit(p)
      const room = roomInfo(this.shot.mapId)
      if (p.x >= 0 && p.y >= 0 && p.x < room.width * 32 && p.y < room.height * 32 && (id || e.button === 0))
        this.click({ x: Math.floor(p.x / 32), y: Math.floor(p.y / 32) }, id)
    }
    this.app.ticker.add(() => this.draw())
  }
  set(s: Snapshot, zoom: number, camera?: BattleCamera) {
    if (this.shot !== s) {
      this.last = this.shot
      this.shot = s
      this.time = performance.now()
      if (
        this.last?.mapId !== s.mapId ||
        this.last?.actors.map((a) => a.id).join() !== s.actors.map((a) => a.id).join() ||
        this.last?.defense?.fighters.map((f) => f.id).join() !== s.defense?.fighters.map((f) => f.id).join()
      )
        this.dirty = true
    }
    this.camera = camera
    if (!s.defense && !s.gomoku) this.zoom = zoom
  }
  setPainting(image?: HTMLImageElement) {
    if (this.dead || this.painting === image) return
    this.painting = image
    if (this.easel) {
      this.easel.visible = false
      this.easel.texture = Texture.EMPTY
    }
    for (const key of ['painting:true', 'painting:false']) {
      this.textures.get(key)?.destroy(true)
      this.textures.delete(key)
    }
  }
  async capture({ zone, scope }: import('../../shared/agents').Shot) {
    if (
      this.dead ||
      this.dirty ||
      !this.ready ||
      this.area !== zone ||
      this.shot?.mapId !== zone ||
      document.hidden
    )
      return
    const room = roomInfo(zone)
    const frame =
      scope === 'full_room'
        ? new Rectangle(0, 0, room.width * 32, room.height * 32)
        : new Rectangle(
            Math.max(0, -this.scene.x / this.zoom),
            Math.max(0, -this.scene.y / this.zoom),
            Math.min(room.width * 32, this.app.screen.width / this.zoom),
            Math.min(room.height * 32, this.app.screen.height / this.zoom),
          )
    // A player's hover preview is private, even in a shared screenshot.
    const preview = this.gomoku?.preview
    const visible = preview?.visible
    let surface: HTMLCanvasElement
    try {
      if (preview) preview.visible = false
      surface = this.app.renderer.extract.canvas({
        target: this.scene,
        frame,
        resolution: 1,
      }) as HTMLCanvasElement
    } finally {
      if (preview) preview.visible = !!visible
    }
    const blob = await new Promise<Blob | null>((resolve) => surface.toBlob(resolve, 'image/png'))
    return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined
  }
  destroy() {
    this.dead = true
    this.viewportSize?.disconnect()
    if (!this.ready) return
    this.ready = false
    this.app.destroy({ removeView: true }, { children: true })
    for (const t of this.textures.values()) t.destroy(true)
    this.mods.destroy()
    this.labels.remove()
  }
  private mapPoint(p: Point) {
    return { x: (p.x - this.scene.x) / this.zoom, y: (p.y - this.scene.y) / this.zoom }
  }
  private hit(p: Point) {
    const enemy = this.defense?.hit(p)
    if (enemy && this.shot?.defense?.role !== 'producer') return enemy
    for (const [id, { body }] of this.people) {
      if (
        (id !== HOST || !!this.defense) &&
        Math.abs(p.x - body.x) < Math.max(14, body.width * 0.4) &&
        p.y >= body.y - body.height * body.anchor.y &&
        p.y <= body.y
      )
        return id
    }
    // Shelves can be taller than their footprint; their displayed objects are clickable too.
    for (const [id, { decor }] of this.props) {
      if (
        decor.some(
          (d) => d.visible && Math.abs(p.x - d.x) < d.width / 2 && p.y >= d.y - d.height && p.y <= d.y,
        )
      )
        return id
    }
    // In tight groups (e.g. the dining chairs), prioritize the occupied tile over a neighbour's overhang.
    let overhang: string | undefined, desk: string | undefined
    for (const o of roomInfo(this.shot!.mapId).props) {
      if (!o.actions.length || p.x < o.x * 32 || p.x >= (o.x + o.w) * 32 || p.y >= (o.y + o.h) * 32) continue
      if (p.y >= o.y * 32) {
        if (o.id !== 'obj_study_desk') return o.id
        desk = o.id
      }
      const top = o.id === EASEL ? (o.y + o.h) * 32 - this.props.get(o.id)!.base.height : o.y * 32 - 15
      if (o.kind !== 'pond' && p.y >= top) overhang = o.id
    }
    return desk ?? overhang
  }
  private texture(key: string, create: () => ImageSource) {
    let t = this.textures.get(key)
    if (!t) {
      t = Texture.from(create(), true)
      t.source.scaleMode = 'nearest'
      this.textures.set(key, t)
    }
    return t
  }
  private image(key: string, create: (external?: HTMLImageElement) => HTMLCanvasElement, ground = false) {
    if (!this.images.has(key)) {
      const fallback = create()
      this.images.set(key, fallback)
      void art(key, ground ? 32 : fallback.width, ground ? 32 : fallback.height).then((img) => {
        if (!img || this.dead) return
        this.images.set(key, ground ? create(img) : img)
        this.covers.add(key)
        this.dirty = true
      })
    }
    return this.images.get(key)!
  }
  private sheet(a: SpriteState) {
    const id = 'sprites/' + a.skinId
    const unique = [id, a.id, a.hair, a.clothes, a.accent].join('@')
    if (!this.images.has(unique)) {
      this.images.set(unique, dollSheet(a))
      void art(id, 128, 288).then((img) => {
        if (!img || this.dead) return
        this.images.set(unique, img)
        this.covers.add(unique)
        this.dirty = true
      })
    }
    const key = unique + this.covers.has(unique)
    if (!this.frames.has(key)) {
      const sheet = this.texture(key, () => this.images.get(unique)!)
      this.frames.set(
        key,
        Array.from(
          { length: 24 },
          (_, i) =>
            new Texture({
              source: sheet.source,
              frame: new Rectangle((i % 4) * 32, Math.floor(i / 4) * 48, 32, 48),
            }),
        ),
      )
    }
    return { frames: this.frames.get(key)!, key, unique }
  }
  private sprite(t: Texture, x: number, y: number, depth: number) {
    const s = new Sprite(t)
    s.roundPixels = true
    s.position.set(x, y)
    s.zIndex = depth
    this.scene.addChild(s)
    return s
  }
  private rebuild(s: Snapshot, now: number) {
    this.dirty = false
    if (this.area !== s.mapId) {
      this.app.resize()
      this.switchTime = now
      this.area = s.mapId
      this.positions.clear()
    }
    for (const child of this.scene.removeChildren()) child.destroy()
    this.labels.replaceChildren()
    this.people.clear()
    this.defense = undefined
    this.gomoku = undefined
    this.props.clear()
    this.easel = undefined
    this.gates = []
    this.koi = []
    this.particles = []
    this.scene.sortableChildren = true
    if (s.gomoku) {
      this.gomoku = new GomokuStage(this.scene, this.mods, (key, create) => this.texture(key, create))
      return
    }
    const room = roomInfo(s.mapId),
      w = room.width * 32,
      h = room.height * 32
    const backdrop = s.defense
      ? (this.mods.get(defenseArt.inst_star_defense_bg, 'smooth', true) ??
        this.texture('star_arena', arenaArt))
      : this.mods.backdrop(room)
    if (s.defense)
      this.defense = new DefenseStage(this.scene, this.mods, (key, create) => this.texture(key, create))
    if (backdrop) {
      const base = this.sprite(backdrop, 0, 0, -100)
      base.roundPixels = false
      base.width = w
      base.height = h
    } else {
      const ground = 'tiles/' + s.mapId
      const image = this.image(ground, (tile) => landscape(s.mapId, tile), true)
      this.sprite(
        this.texture(ground + this.covers.has(ground), () => image),
        0,
        0,
        -100,
      )
      this.mods.ground(this.scene, room)
    }
    for (const g of room.exits) {
      if (this.gates.some((t) => t.zone === g.to.mapId)) continue
      const tag = spriteText(this.labels, 'gate')
      tag.textContent =
        { left: '← ', right: '→ ', up: '↑ ', down: '↓ ' }[g.face] + (g.label ?? rooms[g.to.mapId].name)
      const side = g.face === 'left' || g.face === 'right'
      const x = side ? g.x * 32 + (g.x ? -12 : 44) : g.x * 32 + 32,
        y = side ? g.y * 32 + 32 : g.y * 32 + (g.y ? -3 : 35)
      this.gates.push({ x, y, tag, zone: g.to.mapId })
      tag.onclick = () => this.click({ x: g.x, y: g.y })
    }
    const halo = this.texture('halo', () => {
      const c = canvas(210, 210)
      pen(c).glow(105, 105, 105, '#ffd166dc')
      return c
    })
    const shadow = this.texture('shade', () => {
      const c = canvas(32, 12)
      pen(c).oval('#361d304a', 16, 6, 15, 5)
      return c
    })
    for (const p of room.props) {
      const x = p.x * 32,
        y = (p.y + p.h) * 32,
        onDesk = isDeskAccessory(p),
        z = y - 6 + (onDesk ? 1 : 0)
      if (!onDesk) this.sprite(shadow, x, y - 10, 0).width = p.w * 32
      const base = this.sprite(Texture.EMPTY, x, y, z),
        outline = this.sprite(Texture.EMPTY, x - 2, y + 2, z)
      base.anchor.y = outline.anchor.y = 1
      const glow = p.lightColor
        ? this.texture('light-' + p.lightColor, () => {
            const c = canvas(210, 210)
            pen(c).glow(105, 105, 105, p.lightColor + 'dc')
            return c
          })
        : halo
      const light = this.sprite(glow, x + p.w * 16, y - 23, h + 40)
      light.anchor.set(0.5)
      const decor = Array.from({ length: p.surfaceCapacity ?? 0 }, () => {
        const sprite = this.sprite(Texture.EMPTY, x, y, z + 1.5)
        sprite.anchor.set(0.5, 1)
        sprite.visible = false
        return sprite
      })
      this.props.set(p.id, { base, outline, light, decor })
      if (p.id === EASEL) {
        this.easel = this.sprite(Texture.EMPTY, x, y, z + 0.2)
        this.easel.anchor.y = 1
        this.easel.visible = false
        this.easel.roundPixels = false
      }
      if (p.kind === 'pond') {
        const fish = this.texture('fish', () => {
          const c = canvas(16, 9),
            { oval, box } = pen(c)
          oval('#338388', 9, 5, 6, 3)
          oval('#fff2ce', 9, 4, 6, 3)
          oval('#ff854d', 11, 4, 3, 3)
          box('#e4643b', 5, 2, 2, 4)
          box('#353247', 13, 3)
          box('#ffd6ab', 0, 2, 4, 5)
          return c
        })
        for (let i = 0; i < 3; i++) {
          const f = this.sprite(fish, x, y, z + 0.1)
          f.anchor.set(0.5)
          this.koi.push(f)
        }
      }
    }
    for (const a of s.actors) {
      if (s.defense && !s.defense.fighters.some((f) => f.id === a.id)) continue
      const body = this.sprite(this.sheet(a).frames[0], 0, 0, 1)
      body.anchor.set(0.5, 1)
      const shade = this.sprite(shadow, 0, 0, 2)
      shade.anchor.set(0.5)
      shade.scale.set(0.75)
      const tag = spriteText(this.labels, 'nametag' + (a.id === HOST ? ' me' : ''))
      tag.textContent = a.name
      const bubble = spriteText(this.labels, 'bubble')
      this.people.set(a.id, { body, shadow: shade, tag, bubble })
    }
    this.marker = this.sprite(
      this.texture('goal', () => {
        const c = canvas(32, 18),
          { oval, ctx } = pen(c)
        oval('#ffffbf', 16, 9, 15, 8)
        ctx.globalCompositeOperation = 'destination-out'
        oval('#000', 16, 9, 12, 6)
        return c
      }),
      0,
      0,
      3,
    )
    this.marker.anchor.set(0.5)
    this.veil = this.sprite(Texture.WHITE, 0, 0, h + 10)
    this.veil.width = w
    this.veil.height = h
    if (!room.indoor)
      for (let i = 0; i < 208; i++) this.particles.push(this.sprite(Texture.WHITE, 0, 0, h + 100))
  }
  private weather(s: Snapshot, now: number, w: number, h: number) {
    const [tint, alpha] = filters[s.weather]
    this.veil.tint = tint
    this.veil.alpha = alpha
    const rain = s.weather === 'rainy'
    const drop = this.texture('rain', () => {
      const c = canvas(7, 15)
      pen(c).line('#cef2ff', 6, 0, 0, 14)
      return c
    })
    const splash = this.texture('splash', () => {
      const c = canvas(9, 4),
        { box } = pen(c)
      box('#dbeaff', 0, 0, 2)
      box('#dbeaff', 7, 0, 2)
      box('#b5edff', 2, 3, 5)
      return c
    })
    const spark = this.texture('spark', () => {
      const c = canvas(5, 5)
      pen(c).star('#fff8a2', 2, 2, 2)
      return c
    })
    const ripple = this.texture('ripple', () => {
      const c = canvas(13, 5),
        { box } = pen(c)
      for (const x of [0, 11]) box('#dcfaff', x, 2, 2)
      for (const y of [0, 4]) box('#b8efff', 3, y, 7)
      return c
    })
    const dust = this.texture('dust', () => {
      const c = canvas(3, 3)
      pen(c).box('#ffe9a2', 0, 0, 2, 2)
      return c
    })
    const night = s.weather === 'night_clear'
    const yard = s.mapId === 'courtyard' ? rooms.courtyard : undefined
    const pond = yard?.props.find((p) => p.kind === 'pond')
    const path = yard?.path
    this.particles.forEach((p, i) => {
      const water = night || i < 22
      p.visible = rain || (night ? i < 12 : s.weather === 'sunny' && i < 42)
      if (!p.visible) return
      if (rain && i >= 36) {
        const y = (i * 131 + now * 0.49) % h
        p.texture = drop
        p.position.set(Math.floor((i * 271 + w - y * 0.43) % w), Math.floor(y))
        p.alpha = 0.42 + (i % 4) * 0.1
      } else if (rain || night) {
        const phase = (now + i * 617) / (night ? 2900 : 720),
          cycle = Math.floor(phase),
          life = phase - cycle
        const seed = ((i + 1) * 1789 + cycle * 751) >>> 0
        p.texture = night ? spark : water && pond ? ripple : splash
        if (water && pond)
          p.position.set(
            (pond.x + pond.w / 2) * 32 - 54 + (seed % 101),
            (pond.y + pond.h / 2) * 32 - 42 + ((seed * 31) % 80),
          )
        else if (path)
          p.position.set(
            path[0] * 32 + 3 + (seed % 51),
            path[1] * 32 + 22 + ((seed * 37) % (path[3] * 32 - 32)),
          )
        else p.position.set(32 + (seed % (w - 64)), 32 + ((seed * 31) % (h - 64)))
        p.alpha = night ? Math.pow(Math.sin(life * Math.PI), 14) * 0.8 : Math.max(0, 0.86 - life * 1.8)
      } else {
        p.texture = i % 6 ? dust : spark
        p.position.set(
          Math.round((i * 271 + w + 14 * Math.sin(now / 1700 + i)) % w),
          Math.floor(h - ((i * 167 + now * 0.007) % h)),
        )
        p.alpha = 0.36 + 0.32 * Math.cos(i + now * 0.002)
      }
    })
  }
  private draw() {
    const s = this.shot
    if (!s) return
    const now = performance.now()
    if (this.dirty) this.rebuild(s, now)
    const t = Math.min(1, (now - this.time) / 50),
      room = roomInfo(s.mapId),
      w = room.width * 32,
      h = room.height * 32
    const screen = this.app.screen
    if (s.gomoku && this.gomoku) {
      const z = Math.max(0.1, Math.min(screen.width / w, screen.height / h))
      this.zoom = z
      this.scene.scale.set(z)
      this.scene.position.set((screen.width - w * z) / 2, (screen.height - h * z) / 2)
      this.scene.alpha = 1
      const hovering = this.gomoku.draw(s.gomoku, this.pointer && this.mapPoint(this.pointer))
      this.app.canvas.style.cursor = hovering ? 'pointer' : 'default'
      return
    }
    for (const a of s.actors) {
      const prev =
        this.last?.actors.find(
          (b) => a.id === b.id && b.mapId === a.mapId && Math.hypot(a.x - b.x, a.y - b.y) < 1,
        ) ?? a
      this.positions.set(a.id, {
        x: Math.round((prev.x + (a.x - prev.x) * t + seatOffset(a.seat)) * 32) + 16,
        y: Math.round((prev.y + (a.y - prev.y) * t) * 32) + 30,
      })
    }
    const follow = s.defense?.fighters.find((f) => f.role === this.camera?.follow)
    const player = follow
      ? this.positions.get(follow.id)!
      : s.defense?.role === 'spectator'
        ? { x: w / 2, y: h / 2 + 14 }
        : this.positions.get(HOST)!
    if (s.defense)
      this.zoom = Math.max(0.1, Math.min(screen.width / w, screen.height / h)) * (this.camera?.zoom ?? 1)
    const z = this.zoom
    const offset = (total: number, size: number, p: number) =>
      Math.round(
        total * z < size ? (size - total * z) / 2 : Math.min(0, Math.max(size - total * z, size / 2 - p * z)),
      )
    this.scene.scale.set(z)
    this.scene.position.set(
      offset(w, screen.width, player.x),
      offset(h, screen.height, player.y - 14 - (s.defense ? 0 : Math.min(42, (screen.height * 0.13) / z))),
    )
    this.scene.alpha = Math.min(1, 0.2 + (now - this.switchTime) / 180)
    for (const { tag, x, y } of this.gates) {
      tag.style.left = Math.max(52, Math.min(screen.width - 52, x * z + this.scene.x)) + 'px'
      tag.style.top = Math.max(20, Math.min(screen.height - 20, y * z + this.scene.y)) + 'px'
    }
    this.hovered = this.pointer ? this.hit(this.mapPoint(this.pointer)) : undefined
    this.app.canvas.style.cursor = this.camera?.aim ? 'crosshair' : this.hovered ? 'pointer' : 'default'
    const lit = (id: string) => id === this.hovered || (!s.defense && s.near.some((p) => p.id === id))
    for (const p of room.props) {
      const { base, outline, light, decor } = this.props.get(p.id)!
      const on = s.lights[p.id] !== false,
        key = 'tiles/' + p.id + (on ? '' : '_off')
      const table = p.id === GOMOKU_TABLE
      const src = table
        ? (gomokuArt.obj_study_gomoku ?? p.texture)
        : p.id === GAME_CONSOLE
          ? defenseArt.obj_game_console
          : on
            ? p.texture
            : (p.offTexture ?? p.texture)
      const external =
        this.mods.get(src, table ? 'smooth' : p.renderMode) ??
        (table ? this.texture('gomoku/table', gomokuTableArt) : undefined)
      if (external) {
        if (table && base.texture !== external) external.source.scaleMode = 'linear'
        base.visible = true
        outline.visible = false
        base.texture = external
        base.roundPixels = p.renderMode === 'pixel'
        base.scale.set((p.w * 32) / external.width)
        base.tint = lit(p.id) ? 0xffe6ae : 0xffffff
      } else {
        base.scale.set(1)
        base.tint = 0xffffff
        const img = this.image(key, () => furniture(p, on)),
          k = key + this.covers.has(key)
        base.texture = this.texture(k, () => img)
        outline.visible = lit(p.id)
        base.visible = !outline.visible
        if (outline.visible) outline.texture = this.texture(k + '-outline', () => border(img))
      }
      if (p.id === EASEL && this.easel && this.painting) {
        const illustrated = !!external
        const texture = this.texture('painting:' + illustrated, () => miniature(this.painting!, illustrated))
        texture.source.scaleMode = 'linear'
        this.easel.texture = texture
        this.easel.width = base.width
        this.easel.height = base.height
        this.easel.visible = true
      }
      if (decor.length) {
        for (const d of decor) d.visible = false
        for (const { slot, itemId } of s.surfaces[p.id] ?? []) {
          const d = decor[slot]
          if (!d) continue
          const def = itemInfo(itemId)
          const image = this.mods.get(def.icon, def.renderMode)
          const tex = image ?? this.texture('item:' + def.id, () => itemArt(def.id))
          if (!image) tex.source.scaleMode = 'linear'
          d.texture = tex
          d.roundPixels = !!image && def.renderMode === 'pixel'
          const point = surfacePoint(p, slot, base.height, !!external)
          d.position.set(point.x, point.y)
          d.scale.set((32 * 0.65) / Math.max(tex.height, tex.width))
          d.visible = true
        }
      }
      light.visible = p.lightRadius !== 0 && s.lights[p.id] && s.weather === 'night_clear'
      if (light.visible) {
        const breath = Math.sin(now / (p.id === 'obj_study_lamp' ? 1100 : 620))
        light.alpha = 0.76 + breath * 0.12 + Math.sin(now / 190) * 0.035
        light.scale.set(
          (p.lightRadius === undefined ? 1 : (p.lightRadius * 32) / 105) * (1 + Math.round(breath * 4) / 100),
        )
      }
      if (p.kind === 'pond')
        this.koi.forEach((f, i) => {
          const a = now * 0.001 + i * 2
          f.position.set(
            p.x * 32 + 80 + Math.round(Math.cos(a) * 39),
            (p.y + 2) * 32 + Math.round(Math.sin(a) * 24),
          )
          f.scale.x = Math.sin(a) < 0 ? 1 : -1
        })
    }
    this.marker.visible = !!s.goal
    if (s.goal) {
      this.marker.position.set(s.goal.x * 32 + 16, s.goal.y * 32 + 18)
      this.marker.scale.set(0.7 + (now % 740) / 1900)
      this.marker.alpha = 1 - (now % 740) / 850
    }
    const balloons: BubbleRect[] = []
    for (const a of s.actors) {
      const fighter = s.defense?.fighters.find((f) => f.id === a.id)
      if (s.defense && !fighter) continue
      const { body, shadow, tag, bubble } = this.people.get(a.id)!
      body.alpha = fighter && !fighter.hp ? 0.38 : 1
      const { x, y } = this.positions.get(a.id)!
      const custom = this.mods.actor(body, a, now, lit(a.id))
      if (!custom) {
        body.scale.set(1)
        body.anchor.set(0.5, 1)
        body.tint = 0xffffff
        body.roundPixels = true
        const { frames, key, unique } = this.sheet(a),
          i = frame(a, now)
        const outline = lit(a.id)
        body.texture = outline
          ? this.texture('lit:' + key + ':' + i, () => {
              const c = canvas(32, 48)
              pen(c).ctx.drawImage(
                this.images.get(unique)!,
                (i % 4) * 32,
                Math.floor(i / 4) * 48,
                32,
                48,
                0,
                0,
                32,
                48,
              )
              return border(c)
            })
          : frames[i]
      }
      const top = custom ? body.height * body.anchor.y : 48
      body.position.set(
        x,
        y +
          (!custom && lit(a.id) ? 2 : 0) -
          (a.seat ? 5 : 0) -
          Math.round(Math.sin((a.jump * Math.PI) / 10) * 15),
      )
      body.zIndex = y + (a.seat ? 3 : 0)
      shadow.visible = !a.seat
      shadow.position.set(x, y - 2)
      const v = a.agent
      const symbol = !v
        ? ''
        : v.state === 'approval'
          ? '⚠️ 待审批 · '
          : v.focus
            ? '🎯'
            : v.state === 'listening'
              ? '👂'
              : v.state === 'error'
                ? '⚠️'
                : v.state === 'executing_plan'
                  ? '🗺️'
                  : v.state === 'paused' || v.fused
                    ? '⏸'
                    : v.state === 'tool'
                      ? '🔧'
                      : v.state === 'thinking' || v.state === 'waking'
                        ? '💭'
                        : v.online
                          ? { stand: '', sleep: '💤', sit_rest: '☕', read_book: '📖' }[v.idle]
                          : ''
      const label = fighter ? (fighter.hp ? roleNames[fighter.role] : '阵亡') : symbol + a.name
      if (tag.textContent !== label) tag.textContent = label
      tag.hidden = !!a.bubble && v?.state !== 'approval'
      tag.style.left = x * z + this.scene.x + 'px'
      tag.style.top = Math.max(24, (body.y - top) * z + this.scene.y) + 'px'
      bubble.hidden = !a.bubble || v?.state === 'approval'
      if (a.bubble && !bubble.hidden) {
        const size = measureBubble(bubble, a.bubble, screen)
        const rect = placeBubble(
          screen,
          size,
          x * z + this.scene.x,
          (body.y - top) * z + this.scene.y,
          y * z + this.scene.y,
          balloons,
        )
        balloons.push(rect)
        bubble.style.left = rect.left + 'px'
        bubble.style.top = rect.top + 'px'
      }
    }
    if (s.defense) {
      this.veil.visible = false
      this.defense?.draw(s.defense, this.positions, now, {
        hovered: this.hovered,
        aim: this.camera?.aim,
        pointer: this.pointer && this.mapPoint(this.pointer),
        last: this.last?.defense,
        t,
      })
    } else this.weather(s, now, w, h)
  }
}
