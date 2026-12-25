import { expect, it } from 'vitest'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { presets } from '../src/assets/home'
import { createWorld } from '../src/core/world'
import { HOST } from '../src/shared/model'
import { command } from '../src/shared/commands'
import { audienceKey } from '../src/shared/chat'
import { ChatBar, chatPreview, PrivateTargets, toggleRecipient } from '../src/renderer/ui/ChatBar'
import { SpeechSettings } from '../src/renderer/ui/SpeechSettings'
import { defaultSpeech } from '../src/shared/speech'
import { TaskCards } from '../src/renderer/ui/Tasks'
import { TaskRegistry } from '../src/core/tasks'
import { BED_CONSOLE } from '../src/shared/defense'
import { perform } from '../src/core/tools/actions'

const [a, b, c, d] = presets.map((t) => t.id)
const setup = () => {
  const w = createWorld(presets, 'sunny')
  const move = (id: string, x: number, y = 6, mapId = 'living_room') =>
    Object.assign(w.actor(id), { x, y, mapId })
  move(HOST, 5)
  move(a, 6.5)
  move(b, 5, 10.5)
  move(c, 9.6)
  move(d, 5, 6, 'study_room')
  for (const t of presets) w.online.add(t.id)
  return { w, move }
}
const noop = () => {}
const speech = { ...defaultSpeech, ready: true, hasKey: true, hasWorkflow: false }
it('用户聊天栏默认 auto，实时显示最近收件人、邻域人数、区域兜底；广播只留在指令面板，保留麦克风', () => {
  const { w, move } = setup()
  const draw = () =>
    render(
      <ChatBar
        s={w.snapshot(HOST)}
        speech={speech}
        input={{ current: null }}
        send={async () => true}
        stop={noop}
        flash={noop}
        blocked={false}
      />,
    )
  expect(draw()).toMatch(/value="auto" selected="".*自动（按距离）.*区域公聊.*私聊/)
  expect(draw()).not.toMatch(/全屋广播|自动 →/)
  expect(draw()).toContain('按住说话')
  expect(draw()).toContain('私聊 ' + w.actor(a).name)
  move(a, 7)
  expect(draw()).toContain('邻域 2 人')
  move(a, 11)
  move(b, 5, 10.51)
  expect(draw()).toContain('>区域公聊</small>')
})
it('预览、玩家执行和 Agent 距离路由同源：1.5/4.5 含边界，发送时重新解析，同距按 ID', () => {
  const { w, move } = setup()
  const send = () => w.execute(HOST, command.parse({ type: 'say', text: '玩家' }))
  const preview = () => chatPreview(w.snapshot(HOST), 'auto', [])
  expect(preview()).toEqual({ resolved_scope: 'private', recipients: [a] })
  expect(send()).toMatchObject(preview())
  move(b, 3.5)
  expect(send().recipients).toEqual([[a, b].sort((l, r) => l.localeCompare(r))[0]])
  move(a, 7)
  move(b, 5, 10.5)
  expect(preview()).toEqual({ resolved_scope: 'private', recipients: [a, b] })
  expect(send()).toMatchObject(preview())
  expect(w.log.messages.at(-1)!.visibleTo.sort()).toEqual([HOST, a, b].sort())
  expect(w.execute(HOST, { type: 'say', text: '公聊', scope: 'area' })).toMatchObject({
    resolved_scope: 'area',
    recipients: [a, b, c],
  })
  move(b, 5, 10.51)
  move(a, 12)
  expect(send()).toMatchObject({ resolved_scope: 'area', recipients: [a, b, c] })
  move(a, 6)
  expect(perform(w, a, { tool: 'world_send_message', args: { content: '回信' } })).toMatchObject({
    resolved_scope: 'private',
    recipients: [HOST],
  })
})
it('私聊复选可取消，按完整名单投递，多人不会拆成数条单聊；无资格时不发，旧单收件人兼容', () => {
  const { w } = setup()
  const selected = toggleRecipient(toggleRecipient([], a), d)
  expect(toggleRecipient(selected, a)).toEqual([d])
  const html = render(<PrivateTargets s={w.snapshot(HOST)} selected={selected} change={noop} />)
  expect(html.match(/type="checkbox"/g)).toHaveLength(4)
  expect(html.match(/checked=""/g)).toHaveLength(2)
  const say = { type: 'say', scope: 'private', text: '收件人测试' }
  for (const bad of [
    {},
    { target_ids: [] },
    { target: a, target_ids: [d] },
    { scope: 'area', target_ids: [a] },
    { scope: 'auto', target: a },
    { target_ids: [a], wake: true },
  ])
    expect(command.safeParse({ ...say, ...bad }).success).toBe(false)
  for (const ids of [
    [a, HOST],
    [a, 'nobody'],
  ])
    expect(() => w.execute(HOST, command.parse({ ...say, target_ids: ids }))).toThrow()
  expect(w.log.messages).toHaveLength(0)
  expect(w.execute(HOST, command.parse({ ...say, target_ids: [...selected, d] }))).toMatchObject({
    recipients: [a, d],
  })
  expect(w.log.messages).toHaveLength(1)
  expect(w.log.messages[0].visibleTo).toEqual([a, d, HOST].sort())
  expect(w.snapshot(b).actors.find((t) => t.id === HOST)?.bubble).toBeUndefined()
  expect(w.execute(HOST, command.parse({ ...say, target: a }))).toMatchObject({ recipients: [a] })
})
it('广播不跨副本，唤醒由用户勾选；副本旁观者不参与自动距离匹配，私聊不跨边界', () => {
  const { w, move } = setup()
  for (const id of [c, HOST]) move(id, 8, 3, 'bedroom')
  const join = (id: string, text: string) =>
    w.execute(id, { type: 'interact', action: 'minigame', text, target: BED_CONSOLE })
  join(c, 'spectator')
  w.execute(HOST, { type: 'say', scope: 'broadcast', text: '公告' })
  expect(w.log.messages.at(-1)!.visibleTo).not.toContain(c)
  expect(w.log.mailbox.pending.filter((m) => m.event.type === 'message').every((m) => !m.wake)).toBe(true)
  w.execute(HOST, { type: 'say', scope: 'broadcast', text: '叫醒', wake: true })
  expect(w.log.mailbox.pending.filter((m) => m.event.type === 'message' && m.wake)).toHaveLength(3)
  expect(() => w.execute(HOST, { type: 'say', scope: 'private', target_ids: [a, c], text: '跨界' })).toThrow()
  join(HOST, 'mage')
  const { x, y } = w.actor(HOST)
  Object.assign(w.actor(c), { x, y })
  const preview = chatPreview(w.snapshot(HOST), 'auto', [])
  expect(preview.resolved_scope).toBe('area')
  expect(w.execute(HOST, { type: 'say', scope: 'auto', text: '临时' })).toMatchObject(preview)
  expect(() => w.execute(HOST, { type: 'say', scope: 'broadcast', text: '广播' })).toThrow()
  expect(w.log.messages).toHaveLength(2)
})
it('语音直发二次确认范围：在转写期间临时换人或切房时，主进程不会扩大投递范围', () => {
  const { w, move } = setup()
  const expected = audienceKey('living_room', chatPreview(w.snapshot(HOST), 'auto', []))
  const say = command.parse({ type: 'say', scope: 'auto', expected, text: '对你说' })
  move(a, 10)
  expect(() => w.execute(HOST, say)).toThrow('收件人')
  expect(w.log.messages).toHaveLength(0)
  move(a, 6)
  expect(w.execute(HOST, say)).toMatchObject({ recipients: [a] })
})
it('任务列表显示真实进度、进行中与已完成分组；STT 设置双引擎和默认待确认', () => {
  const reg = new TaskRegistry([], noop)
  const w = setup().w
  w.send(HOST, 'area', '招呼')
  reg.observe(w.log.entries.at(-1)!)
  const html = render(<TaskCards tasks={reg.list()} />)
  expect(html).toMatch(/进行中.*趁热喝一杯.*0 \/ 2.*已完成 · 1.*小屋的第一声招呼/)
  const draw = (engine: 'comfy' | 'api') =>
    render(<SpeechSettings current={{ ...speech, engine }} change={async () => true} />)
  expect(draw('api')).toMatch(/语音输入.*value="fill" selected="".*直接发送.*长按 Alt.*API Key.*测试连接/)
  expect(draw('comfy')).toMatch(/127.0.0.1:8188.*节点 ID.*导入.*\{\{AUDIO_FILE\}\}/)
})
