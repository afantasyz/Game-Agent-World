import { afterEach, expect, it, vi } from 'vitest'
import { rooms } from '../src/assets/home'
import { landscape, furniture, isDeskAccessory } from '../src/renderer/game/roomArt'
import { ModArt } from '../src/renderer/game/modArt'
import { miniature } from '../src/renderer/game/easel'
import { arenaArt, enemyArt } from '../src/renderer/game/defenseArt'
import { arena } from '../src/shared/defense'

vi.mock('pixi.js', () => ({ Texture: { from: () => ({ source: {} }) } }))
afterEach(() => {
  vi.unstubAllGlobals()
})

it('上传画作居中等比裁切至纸面，Q 版裁出调色板缺口，像素画架使用独立矩形', () => {
  const fn = () => {}
  const ctx = {
    beginPath: fn,
    moveTo: fn,
    lineTo: fn,
    quadraticCurveTo: fn,
    bezierCurveTo: vi.fn(),
    closePath: fn,
    clip: vi.fn(),
    fillRect: fn,
    drawImage: vi.fn(),
  }
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
  const wide = { naturalWidth: 400, naturalHeight: 109 } as HTMLImageElement
  expect(miniature(wide, true)).toMatchObject({ width: 256, height: 300 })
  expect(ctx.clip).toHaveBeenCalledOnce()
  expect(ctx.bezierCurveTo).toHaveBeenCalledOnce()
  expect(ctx.drawImage).toHaveBeenLastCalledWith(wide, 113, 0, 174, 109, 41, 65, 174, 109)
  const tall = { naturalWidth: 160, naturalHeight: 400 } as HTMLImageElement
  expect(miniature(tall, false)).toMatchObject({ width: 256, height: 256 })
  expect(ctx.drawImage).toHaveBeenLastCalledWith(tall, 0, 144, 160, 112, 48, 52, 160, 112)
  expect(ctx.clip).toHaveBeenCalledOnce()
})

it('仅书桌三件套共用书桌的地面投影，桌子本身及其他家具保持独立投影', () => {
  const props = Object.values(rooms).flatMap((room) => room.props)
  expect(
    props
      .filter(isDeskAccessory)
      .map((p) => p.id)
      .sort(),
  ).toEqual(['obj_study_computer', 'obj_study_guidebook', 'obj_study_lamp'])
  expect(props.find((p) => p.id === 'obj_study_lamp')?.lightRadius).toBeGreaterThan(0)
})

it('整房画加载期间或解码失败时不替代底图，成功后按 smooth 采样并触发重绘', async () => {
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      width = 1408
      height = 1024
      decode() {
        return this.src.endsWith('bad.png') ? Promise.reject(new Error('bad image')) : Promise.resolve()
      }
    },
  )
  const rebuild = vi.fn()
  const art = new ModArt(rebuild)
  const room = {
    ...rooms.living_room,
    renderMode: 'pixel' as const,
    backdropTexture: 'aw-mod://decor.mod/tiles/living_room_bg.png',
  }
  const bad = { ...room, backdropTexture: 'aw-mod://decor.mod/tiles/bad.png' }
  expect(art.backdrop(rooms.living_room)).toBeFalsy()
  expect(art.backdrop(bad)).toBeFalsy()
  expect(art.backdrop(room)).toBeFalsy()
  await Promise.resolve()
  await Promise.resolve()
  expect(art.backdrop(bad)).toBeFalsy()
  expect(art.backdrop(room)?.source.scaleMode).toBe('linear')
  expect(rebuild).toHaveBeenCalledTimes(1)
})

it('无素材时五个房间及全部家具都有绘制指令，开关切换改变绘制内容', () => {
  const palette = new Set<string>()
  const ctx = {
    fillStyle: '',
    fillRect() {
      palette.add(this.fillStyle)
    },
    translate() {},
    save() {},
    restore() {},
    scale() {},
  }
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
  expect(arenaArt()).toMatchObject({ width: 640, height: 512 })
  expect(palette.size).toBeGreaterThan(6)
  for (const kind of ['mob', 'elite', 'boss'] as const) {
    palette.clear()
    expect(enemyArt(kind)).toMatchObject({ width: 64, height: 64 })
    expect(palette.size).toBeGreaterThan(3)
  }
  palette.clear()
  expect(furniture(arena.props[0]).width).toBe(64)
  expect(palette.size).toBeGreaterThan(5)
  for (const [id, r] of Object.entries(rooms)) {
    palette.clear()
    expect(landscape(id)).toMatchObject({ width: r.width * 32, height: r.height * 32 })
    expect(palette.size, id).toBeGreaterThan(1)
    for (const p of r.props) {
      palette.clear()
      expect(furniture(p).width, p.id).toBe(p.w * 32)
      expect(palette.size, p.id).toBeGreaterThan(1)
      if (p.actions.includes('toggle')) {
        const lit = [...palette]
        palette.clear()
        furniture(p, false)
        expect([...palette], p.id).not.toEqual(lit)
      }
    }
  }
})
