import type { ImagePort } from '../core/tools'
import type { Shot } from '../shared/agents'
import { HOST, type Template } from '../shared/model'
import { EASEL, type Picture } from '../shared/furniture'
import type { Save, Store } from '../storage'
import { checkPicture } from '../storage/uploads'
import type { McpTools } from './mcp/client'
import { writeArtwork, writePortrait, writeShot } from './workspace'

// Private wire attachment. JSON.stringify of a result, a log, or a tool error
// cannot accidentally serialize bytes. Only the API adapters unpack this symbol.
const attachment = Symbol('vision image')
export function visionData(value: unknown) {
  if (!value || typeof value !== 'object' || !(attachment in value)) return
  const pic = value[attachment] as Picture
  return 'data:' + pic.mime + ';base64,' + Buffer.from(pic.bytes).toString('base64')
}
export function responseOutput(value: unknown) {
  const text = JSON.stringify(value),
    image_url = visionData(value)
  return image_url
    ? [
        { type: 'input_text', text },
        { type: 'input_image', image_url },
      ]
    : text
}
export function imagePort(
  save: Save,
  store: Store,
  id: string,
  template: Template,
  cwd: string,
  signal: AbortSignal,
  mcp: McpTools,
  screen?: (request: Omit<Shot, 'id'>) => Promise<Uint8Array | undefined>,
): ImagePort {
  const external = template.adapter === 'external_api'
  const server = template.vision?.startsWith('mcp:') ? template.vision.slice(4) : undefined
  const unavailable =
    !external || template.vision === 'native'
      ? undefined
      : server
        ? mcp.hasVision(server)
          ? undefined
          : '识图 MCP 未挂载或指定工具不可用'
        : '当前角色未启用识图，请配置原生视觉或识图 MCP；场景可改用 world_observe_area'
  const fail = (reason: string) => ({ available: false, reason })
  return {
    unavailable,
    async read({ source, scope = 'local', target_id = 'self' }) {
      signal.throwIfAborted()
      const unavailable = this.unavailable
      const { world } = save,
        actor = world.actor(id),
        zone = actor.mapId
      let picture: Picture | undefined,
        summary = ''
      try {
        if (source === 'portrait') {
          const target =
            target_id === 'self'
              ? actor
              : world.state.actors.find(
                  (a) =>
                    a.id === target_id &&
                    a.mapId === zone &&
                    (a === actor || world.instance(a.id)?.role(a.id) !== 'spectator'),
                )
          if (!target) return fail('只能查看自己或同房可见角色的立绘')
          if (unavailable) return fail(unavailable)
          if (target.id !== HOST) picture = store.portrait(save.memory.session(target.id).templateId)
          if (!picture) return fail('这位角色还没有设置立绘')
          summary = target.name + '的立绘'
        } else if (source === 'easel') {
          if (zone !== 'study_room') return fail('请到书房查看画作')
          if (unavailable) return fail(unavailable)
          const file = world.state.objects[EASEL]?.artwork?.file
          if (!file) return fail('画架上还没有上传的图片，可用 read 查看作品说明')
          picture = save.uploads.read(file)
          summary = world.painting().title
        } else {
          if (unavailable) return fail(unavailable)
          if (!screen || world.actor(HOST).mapId !== zone)
            return fail('当前没有同房画面，请改用 world_observe_area')
          const bytes = await screen({ zone, scope })
          signal.throwIfAborted()
          if (!bytes || actor.mapId !== zone || world.actor(HOST).mapId !== zone)
            return fail('画面已切换或暂不可用，请改用 world_observe_area')
          picture = { bytes, mime: 'image/png' }
          checkPicture(picture)
          summary = world.room(zone).name + ' · ' + actor.name
        }
        const meta = { available: true, source, summary }
        if (!external) {
          const path =
            source === 'screenshot'
              ? writeShot(cwd, picture.bytes, template.cwd ? save.id : undefined)
              : source === 'portrait'
                ? writePortrait(cwd, save.id, picture)
                : writeArtwork(cwd, save.id, picture)
          return { ...meta, path }
        }
        if (server) {
          const description = await mcp.describe(server, picture)
          signal.throwIfAborted()
          return { ...meta, description }
        }
        return { ...meta, [attachment]: picture }
      } catch {
        signal.throwIfAborted()
        return fail(server ? '识图 MCP 读取失败，请检查工具和图片参数' : '图片读取失败，请检查图片或当前画面')
      }
    },
  }
}
