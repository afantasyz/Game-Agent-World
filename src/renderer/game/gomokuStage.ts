import { Graphics, Sprite, type Container, type Texture } from 'pixi.js'
import type { GomokuView } from '../../shared/gomoku'
import type { Point } from '../../shared/model'
import { gomokuArt } from './catalog'
import { boardArt, boardOffset, gomokuRoomArt, origin, pitch, stoneArt } from './gomokuArt'
import type { ModArt } from './modArt'

const position = ({ x, y }: Point) => ({ x: origin.x + x * pitch, y: origin.y + y * pitch })

export class GomokuStage {
  private revision?: number
  private stones: Sprite[] = []
  private black: Texture
  private white: Texture
  private marks = new Graphics()
  readonly preview = new Sprite()

  constructor(
    private scene: Container,
    mods: ModArt,
    texture: (key: string, create: () => HTMLCanvasElement) => Texture,
  ) {
    const art = (key: string, create: () => HTMLCanvasElement) => {
      const t = texture('gomoku/' + key, create)
      t.source.scaleMode = 'linear'
      return t
    }
    const room = mods.get(gomokuArt.inst_gomoku_bg, 'smooth', true) ?? art('room', gomokuRoomArt)
    const background = new Sprite(room)
    background.width = 512
    background.height = 448
    const board = new Sprite(art('board', boardArt))
    board.scale.set(0.5)
    board.position.copyFrom(boardOffset)
    this.black = art('black', () => stoneArt(false))
    this.white = art('white', () => stoneArt(true))
    this.marks.zIndex = 2
    this.preview.anchor.set(0.5)
    this.preview.alpha = 0.58
    this.preview.zIndex = 3
    this.preview.visible = false
    scene.addChild(background, board, this.marks, this.preview)
  }

  // Only accept a click on the exact revision painted on screen.
  hit(b: GomokuView, p: Point) {
    if (this.revision !== b.turnRevision || b.phase !== 'playing' || b.turn !== b.role) return
    const x = Math.round((p.x - origin.x) / pitch)
    const y = Math.round((p.y - origin.y) / pitch)
    if (b.board[y]?.[x] === '.') return { x, y }
  }

  draw(b: GomokuView, pointer?: Point) {
    if (this.revision !== b.turnRevision) {
      this.revision = b.turnRevision
      this.refresh(b)
    }
    const cell = pointer && this.hit(b, pointer)
    this.preview.visible = !!cell
    if (cell) {
      this.preview.texture = b.role === 'black' ? this.black : this.white
      this.preview.scale.set(1 / 3)
      this.preview.position.copyFrom(position(cell))
    }
    return !!cell
  }

  private refresh(b: GomokuView) {
    let count = 0
    for (const [y, row] of b.board.entries()) {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '.') continue
        const sprite = (this.stones[count++] ??= this.scene.addChild(new Sprite()))
        sprite.texture = row[x] === 'X' ? this.black : this.white
        sprite.zIndex = 1
        sprite.anchor.set(0.5)
        sprite.scale.set(1 / 3)
        sprite.position.copyFrom(position({ x, y }))
        sprite.visible = true
      }
    }
    for (let i = count; i < this.stones.length; i++) this.stones[i].visible = false
    const marks = this.marks.clear()
    if (b.winLine.length) {
      const a = position(b.winLine[0])
      const z = position(b.winLine.at(-1)!)
      marks.moveTo(a.x, a.y).lineTo(z.x, z.y).stroke({ color: 0xffd572, width: 7, cap: 'round' })
      marks.moveTo(a.x, a.y).lineTo(z.x, z.y).stroke({ color: 0xde492b, width: 3, cap: 'round' })
    }
    if (b.lastMove) {
      const { x, y } = position(b.lastMove)
      marks.circle(x, y, 3.6).fill(0xf44234).stroke({ color: 0xffeed3, width: 1.1 })
    }
  }
}
