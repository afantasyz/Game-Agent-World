import { Container, Graphics, Sprite, Texture } from 'pixi.js'
import {
  arena,
  inSpell,
  type DefenseFX,
  type DefenseView,
  type Job,
  type SkillId,
} from '../../shared/defense'
import type { Point } from '../../shared/model'
import { defenseArt } from './catalog'
import { enemyArt, monsterSize } from './defenseArt'
import type { ModArt } from './modArt'

export type BattleCamera = { follow?: Job; zoom: number; aim?: SkillId }
type TextureCache = (key: string, create: () => HTMLCanvasElement) => Texture
const colors = { mage: 0xdab5ff, archer: 0x8cd7ff, tank: 0xffd486, producer: 0x83f0ba }
const px = (n: number) => n * 32 + 16

function bar(g: Graphics, x: number, y: number, w: number, hp: number, max: number, color: number) {
  g.roundRect(x - w / 2 - 1, y - 1, w + 2, 6, 2).fill(0x281d40)
  if (hp > 0) g.roundRect(x - w / 2, y, (w * hp) / max, 4, 1).fill(color)
}
function spark(g: Graphics, x: number, y: number, r: number, color: number, alpha: number) {
  g.poly([
    x,
    y - r,
    x + 2,
    y - 2,
    x + r,
    y,
    x + 2,
    y + 2,
    x,
    y + r,
    x - 2,
    y + 2,
    x - r,
    y,
    x - 2,
    y - 2,
  ]).fill({ color, alpha })
}
function area(g: Graphics, x: number, y: number, ult: boolean, alpha: number) {
  const radius = ult ? 3 : 1,
    color = ult ? 0xffca74 : 0xbda4ff
  for (let i = -radius; i <= radius; i++)
    for (let j = -radius; j <= radius; j++) {
      if (!inSpell({ x: 0, y: 0 }, { x: i, y: j }, ult)) continue
      const u = x + i * 32,
        v = y + j * 32
      if (u < 32 || u >= (arena.width - 1) * 32 || v < 32 || v >= (arena.height - 1) * 32) continue
      g.roundRect(u - 15, v - 15, 30, 30, 4)
        .fill({ color, alpha })
        .stroke({ color: 0xfff3dd, width: 1, alpha: Math.min(1, alpha * 1.8) })
    }
}
function effect(g: Graphics, under: Graphics, fx: DefenseFX) {
  const x = px(fx.to.x),
    y = px(fx.to.y),
    t = fx.progress,
    alpha = 1 - t
  switch (fx.kind) {
    case 'bash':
      g.circle(x, y, 10 + 12 * t).stroke({ color: 0xffca74, alpha, width: 4 })
      spark(g, x, y, 19 * alpha, 0xfff1b7, alpha)
      break
    case 'square':
    case 'meteor':
      area(g, x, y, fx.kind === 'meteor', alpha * 0.68)
      spark(g, x, y, 18 + t * 24, 0xfff1a9, alpha)
      break
    case 'arrow':
    case 'pierce': {
      // Feet are 14 px below tile center. Shoot from the hand (±9, -13);
      // steep upward shots pass behind the archer rather than across the face.
      const dx = fx.to.x - fx.from.x,
        dy = fx.to.y - fx.from.y,
        beam = dy < 0 && -dy >= Math.abs(dx) ? under : g,
        handX = px(fx.from.x) + (dx < 0 ? -9 : 9),
        handY = px(fx.from.y) + 1
      for (const [width, color] of fx.kind === 'pierce'
        ? [
            [10, 0xff9f52],
            [4, 0xfff0a7],
          ]
        : [
            [5, 0x78d7ff],
            [2, 0xfffae4],
          ])
        beam.moveTo(handX, handY).lineTo(x, y).stroke({ width, color, alpha })
      spark(g, x, y, 14, 0xffffff, alpha)
      break
    }
    case 'shield':
    case 'taunt':
    case 'shock': {
      const radius = fx.kind === 'taunt' ? 160 : fx.kind === 'shock' ? 80 : 36
      g.circle(x, y, 8 + t * (radius - 8)).stroke({
        width: 5,
        color: fx.kind === 'shock' ? 0xff474e : fx.kind === 'shield' ? 0x8de2ff : 0xffbd6a,
        alpha,
      })
      break
    }
    case 'charge':
    case 'heal':
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3 + t
        spark(
          g,
          x + Math.cos(a) * 23,
          y + Math.sin(a) * 19 - 32 * t,
          6,
          fx.kind === 'heal' ? 0x8cffc0 : 0xffe77e,
          alpha,
        )
      }
      break
    case 'hit':
      spark(g, x, y - 8, 13 * alpha, 0xff6576, alpha)
  }
}

// Children have the same lifetime and sorting space as Stage's actors. Reuse sprites
// across waves, and reuse the stage texture cache across rebuilds and rematches.
export class DefenseStage {
  private ground = new Graphics()
  private overlay = new Graphics()
  private enemies: { sprite: Sprite; id: string }[] = []
  constructor(
    private scene: Container,
    private mods: ModArt,
    private texture: TextureCache,
  ) {
    this.ground.zIndex = -1
    this.overlay.zIndex = 570
    scene.addChild(this.ground, this.overlay)
  }
  hit(p: Point) {
    let closest = Infinity,
      id: string | undefined
    for (const enemy of this.enemies) {
      const s = enemy.sprite
      if (!s.visible || Math.abs(p.x - s.x) > s.width / 2 || p.y < s.y - s.height || p.y > s.y + 3) continue
      const d = Math.hypot(p.x - s.x, p.y - s.y + s.height / 2)
      if (d < closest) {
        closest = d
        id = enemy.id
      }
    }
    return id
  }
  draw(
    view: DefenseView,
    positions: Map<string, Point>,
    now: number,
    {
      hovered,
      aim,
      pointer,
      last,
      t,
    }: { hovered?: string; aim?: SkillId; pointer?: Point; last?: DefenseView; t: number },
  ) {
    const under = this.ground.clear(),
      g = this.overlay.clear()
    for (const tile of view.reachable) {
      const hot =
        !aim && pointer && Math.floor(pointer.x / 32) === tile.x && Math.floor(pointer.y / 32) === tile.y
      under
        .roundRect(px(tile.x) - 15, px(tile.y) - 15, 30, 30, 4)
        .fill({ color: 0x238aff, alpha: hot ? 0.65 : 0.3 })
        .stroke({ color: hot ? 0xdaf7ff : 0x6bc3ff, width: hot ? 2 : 1, alpha: 0.8 })
    }
    for (const enemy of this.enemies) enemy.sprite.visible = false
    for (const [i, e] of view.enemies.entries()) {
      const prev = last?.enemies.find((old) => old.id === e.id) ?? e
      const x = px(prev.x + (e.x - prev.x) * t),
        y = px(prev.y + (e.y - prev.y) * t),
        size = monsterSize[e.kind]
      let entry = this.enemies[i]
      if (!entry) {
        const sprite = new Sprite(Texture.EMPTY)
        sprite.anchor.set(0.5, 0.94)
        this.scene.addChild(sprite)
        entry = { sprite, id: e.id }
        this.enemies.push(entry)
      }
      entry.id = e.id
      const s = entry.sprite
      const slot = ('enemy_' + e.kind) as 'enemy_mob' | 'enemy_elite' | 'enemy_boss'
      s.texture = this.mods.get(defenseArt[slot]) ?? this.texture(slot, () => enemyArt(e.kind))
      s.visible = true
      s.width = s.height = size
      s.position.set(x, y + 12 + Math.sin(now / 280 + i) * 1.6)
      s.zIndex = y + 12
      s.tint = hovered === e.id ? 0xffd389 : 0xffffff
      under.ellipse(x, y + 9, size * 0.39, 6).fill({ color: 0x1c153f, alpha: 0.45 })
      if (e.taunt > 0) under.ellipse(x, y + 6, 18, 10).stroke({ color: 0xffc164, width: 2 })
      if (e.shock_turn) {
        under.circle(x, y, 80).fill({ color: 0xf31b42, alpha: 0.32 + 0.1 * Math.sin(now / 70) })
        g.circle(x, y, 80).stroke({ width: 3, color: 0xff5965 })
        g.circle(x, y, 75).stroke({ width: 2, color: 0xffdb99 })
      }
      bar(g, x, Math.max(3, y - size + 7), size, e.hp, e.max, e.kind === 'boss' ? 0xffb55b : 0xff718d)
    }
    for (const f of view.fighters) {
      const p = positions.get(f.id)
      if (!p) continue
      const { x, y } = p
      under.ellipse(x, y - 4, 17, 8).stroke({ color: colors[f.role], width: 2, alpha: f.hp ? 0.94 : 0.33 })
      if (f.shield > 0)
        g.circle(x, y - 21, 28)
          .fill({ color: 0x83e0ff, alpha: 0.15 })
          .stroke({ color: 0x9ae3ff, width: 2 })
      if (f.charged) spark(g, x + 20, y - 32, 7, 0xffdd62, 0.86 + Math.cos(now / 100) * 0.13)
      bar(g, x, y + 3, 32, f.hp, f.max, f.hp / f.max < 0.35 ? 0xff665e : 0x7ce2ad)
    }
    if (
      pointer &&
      view.role === 'mage' &&
      view.fighters.some((f) => f.role === 'mage' && f.can_act) &&
      (aim === 'cast' || aim === 'ult' || view.enemies.some((e) => e.id === hovered))
    ) {
      const e = view.enemies.find((e) => e.id === hovered)
      const x = e ? Math.round(e.x) : Math.floor(pointer.x / 32),
        y = e ? Math.round(e.y) : Math.floor(pointer.y / 32)
      if (x >= 1 && x < arena.width - 1 && y >= 1 && y < arena.height - 1)
        area(under, px(x), px(y), aim === 'ult', 0.35)
    }
    for (const fx of view.effects) effect(g, under, fx)
  }
}
