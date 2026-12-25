import { renderToStaticMarkup as render } from 'react-dom/server'
import { it, expect } from 'vitest'
import { defaults, presets, rooms } from '../src/assets/home'
import { createWorld } from '../src/core/world'
import { HOST } from '../src/shared/model'
import { change } from '../src/shared/commands'
import { AgentBar, Observer } from '../src/renderer/ui/Agents'
import { Notices } from '../src/renderer/ui/Resources'
import { ApiTools, McpSettings } from '../src/renderer/ui/Connections'
import { PortraitImport } from '../src/renderer/ui/PortraitImport'
import { Commands } from '../src/renderer/ui/Commands'
import { InventoryView } from '../src/renderer/ui/Inventory'
import { InteractionMenu } from '../src/renderer/ui/InteractionMenu'
import { UserPanel } from '../src/renderer/ui/Pond'
import { Fridge } from '../src/renderer/ui/Furniture'
import { Computer } from '../src/renderer/ui/Computer'
import { Gallery } from '../src/renderer/ui/Gallery'
import { FRIDGE } from '../src/shared/furniture'
import { BED_CONSOLE } from '../src/shared/defense'
import { RolePicker, CameraBar, DefensePanel, TurnBar, useDefense } from '../src/renderer/ui/Defense'

const s = createWorld([presets[0]], 'sunny').snapshot(HOST)
const id = presets[0].id
s.controls = {
  agents: [
    {
      id,
      templateId: id,
      online: true,
      state: 'idle',
      idle: 'stand',
      fused: false,
      missing: false,
      available: true,
      activity: '挂机',
    },
  ],
  approvals: [],
  paused: false,
  playerOnly: false,
}
const noop = () => {}
const panel = {
  s,
  send: async () => true,
  close: noop,
  set: noop,
  broadcast: { enabled: false, seconds: 10, adjust: noop, toggle: noop },
}

it('冰箱贴和两栏 16/12 格支持按来源存取；小电脑只渲染目录，大图标题和说明按纯文本显示', () => {
  const world = createWorld([], 'sunny')
  const player = world.actor(HOST)
  Object.assign(player, { mapId: 'kitchen_dining', x: 14, y: 2 })
  world.inventory.add(HOST, 'item_cookie')
  world.state.objects[FRIDGE].storage = [{ slot: 15, itemId: 'item_latte', count: 3 }]
  const fridge = render(<Fridge {...panel} s={world.snapshot(HOST)} memo="牛奶在左边" />)
  expect(fridge).toContain('奶油小冰箱 · 储物柜')
  expect(fridge).toContain('牛奶在左边')
  expect(fridge.match(/class="bag-cell/g)).toHaveLength(28)
  expect(fridge).toContain('取出手冲拿铁，本格 3 件')
  expect(fridge).toMatch(/aria-label="存入[^"]+本格 1 件"/)
  Object.assign(player, { mapId: 'study_room', x: 11, y: 5 })
  world.folder.writeNote('计划.md\n私密草稿', HOST)
  const computer = render(<Computer {...panel} s={world.snapshot(HOST)} files={world.folder.list()} />)
  for (const text of [
    '星屿小电脑',
    '计划.md',
    'readme.txt',
    '新建',
    '导入',
    '导出',
    '删除',
    '文件正文',
    '8,000',
    '保存',
  ])
    expect(computer).toContain(text)
  expect(computer).not.toContain('私密草稿')
  Object.assign(player, { x: 2, y: 6 })
  const gallery = render(
    <Gallery
      {...panel}
      s={world.snapshot(HOST)}
      display={{ image: { src: 'blob:local' } as HTMLImageElement }}
      painting={{ title: '春天', caption: '<script>仅文字</script>', has_custom_image: true }}
    />,
  )
  for (const text of [
    '画架大图观赏',
    '查看原始尺寸',
    '上传新图片',
    '编辑说明',
    '恢复默认画作',
    '水彩小画卡',
    '&lt;script&gt;',
  ])
    expect(gallery).toContain(text)
  expect(gallery).not.toContain('<script>')
})

it('连接图提供可操作的传送节点，当前位置禁用；指令面板只保留伙伴传送', () => {
  const graph = render(<UserPanel {...panel} tab={2} />)
  expect(graph.match(/<button[^>]+class="room-node"/g)).toHaveLength(Object.keys(rooms).length)
  expect(graph).toMatch(/aria-current="location"[^>]+disabled/)
  expect(graph).toContain('aria-label="传送至' + rooms.courtyard.name + '"')
  expect(graph).toContain('aria-keyshortcuts="M"')
  const commands = render(<Commands {...panel} />)
  expect(commands).not.toContain('观测')
  expect(commands).not.toContain('区域传送')
  expect(commands).toContain('去身边')
  expect(render(<UserPanel {...panel} tab={1} />)).toContain('aria-keyshortcuts="F11"')
})
it('总控条隐藏进入专注，观测器保留专注、会话 ID 和熔断倒计时，移除重绑及局内换肤', () => {
  const bar = render(<AgentBar s={s} open={noop} flash={noop} />)
  expect(bar).not.toContain('进入专注')
  const observer = render(<Observer s={s} id={id} close={noop} flash={noop} />)
  expect(observer).toContain('进入专注')
  expect(observer).not.toMatch(/重绑模板|关联模板/)
  expect(observer).toContain('会话 ID')
  expect(observer).toContain('主线任务')
  expect(observer.indexOf('会话 ID')).toBeLessThan(observer.indexOf('observe-tabs'))
  expect(observer).not.toMatch(/当前皮肤|同步模板外观|同步皮肤与配色/)
  const sample = {
    ...s,
    controls: {
      ...s.controls!,
      agents: [{ ...s.controls!.agents[0], fused: true, fusedUntil: Date.now() + 75000 }],
    },
  }
  const fused = render(<Observer s={sample} id={id} close={noop} flash={noop} />)
  expect(fused).toMatch(/1:1\d 后自动恢复/)
  expect(fused).toContain('重置熔断')
})

it('A02/A15：旧设置默认启用自动等待，显式关闭保留，旧 DSH 的手动监听提示可见', () => {
  const { autoWait, ...old } = defaults
  expect(autoWait).toBe(true)
  expect(change.parse({ type: 'settings', data: old })).toMatchObject({ data: { autoWait: true } })
  expect(change.parse({ type: 'settings', data: { ...old, autoWait: false } })).toMatchObject({
    data: { autoWait: false },
  })
  expect(render(<Notices />)).toMatch(/0\.9\.0.*0\.9\.1.*手动监听/)
})

it('A07/A12：自动等待与原订阅独立展示；战棋等待可唤回，恢复思考后移除倒计时', () => {
  const sample = structuredClone(s)
  const agent = sample.controls!.agents[0]
  const bar = () => render(<AgentBar s={sample} open={noop} flash={noop} />)
  const observer = () => render(<Observer s={sample} id={id} close={noop} flash={noop} />)
  agent.state = 'tool'
  agent.activity = '工具：world_send_message'
  agent.subscription = {
    wake_when: [{ type: 'actor_enter_area', actor_id: HOST }],
    deadline: Date.now() + 30000,
    restrictions: [],
  }
  agent.autoWait = { source: '发言', remaining_seconds: 14, count: 2, battle: false }
  expect(bar()).toContain('等回复')
  expect(bar()).not.toMatch(/world_send_message|本轮第/)
  expect(observer()).toMatch(/发言 · 剩余 14 秒 · 本轮第 2 次等待.*用户进房.*到期/)
  agent.state = 'focus'
  agent.focus = {
    active: true,
    frame: 1,
    waiting: true,
    turn_driven: true,
    reason: '星屿守卫战',
    elapsed_seconds: 3,
    max_minutes: 15,
    heartbeat_seconds: 45,
    interval_seconds: 3,
  }
  agent.autoWait = { source: '守卫战', remaining_seconds: 8, count: 3, battle: true }
  expect(bar()).toContain('等我方回合')
  expect(observer()).toMatch(/守卫战 · 剩余 8 秒 · 本轮第 3 次等待.*立即唤醒.*停止本轮/)
  agent.autoWait = undefined
  agent.focus.waiting = false
  expect(bar()).toContain('思考中')
  expect(observer()).not.toMatch(/本轮第|等我方回合/)
  expect(observer()).toContain('用户进房')
  agent.focus = undefined
  agent.state = 'listening'
  expect(bar()).toContain('监听中')
  expect(observer()).toContain('立即唤醒')
})

it('R 第四页 12 格可操作，观测器物品栏只读、缺包显示纪念品并可清理', () => {
  const slots = [
    { slot: 1, itemId: 'item_latte', count: 2 },
    { slot: 3, itemId: 'unavailable', count: 1 },
  ]
  const bag = render(<UserPanel {...panel} s={{ ...s, inventory: slots }} tab={3} />)
  expect(bag).toContain('背包')
  expect(bag).toContain('主线任务')
  expect(bag.match(/class="bag-cell/g)).toHaveLength(12)
  expect(bag).toContain('手冲拿铁')
  expect(bag).toContain('品尝')
  expect(bag).toContain('丢弃')
  const missing = render(<UserPanel {...panel} s={{ ...s, inventory: slots.slice(1) }} tab={3} />)
  expect(missing).toContain('未知纪念品')
  expect(missing).toContain('丢弃')
  expect(missing).not.toMatch(/品尝|欣赏/)
  expect(render(<Observer s={s} id={id} close={noop} flash={noop} />)).toContain('物品栏')
  const view = render(<InventoryView slots={slots} />)
  expect(view).toContain('手冲拿铁')
  expect(view).toContain('未知纪念品')
  expect(view).not.toMatch(/<button|<select/)
})
it('互动菜单有数字快捷键，同名库存与摆件只列一次，人物显示赠礼选项', () => {
  const w = createWorld([presets[0]], 'sunny')
  Object.assign(w.actor(HOST), { x: 10, y: 9 })
  Object.assign(w.actor(id), { mapId: 'living_room', x: 11, y: 9 })
  w.inventory.add(HOST, 'item_orange', 2)
  w.execute(HOST, {
    type: 'interact',
    action: 'place_item',
    target: 'obj_living_table',
    item_id: 'item_orange',
  })
  const snap = w.snapshot(HOST)
  const menu = (key: string) =>
    render(
      <InteractionMenu
        target={snap.near.find((t) => t.id === key)!}
        slots={snap.inventory}
        close={noop}
        act={noop}
      />,
    )
  expect(menu('obj_living_table').match(/拿取甜小橘子/g)).toHaveLength(1)
  expect(menu('obj_living_table')).toContain('摆放物品…')
  expect(menu('obj_living_table')).toContain('aria-keyshortcuts="2"')
  expect(menu(id)).toContain('赠礼')
  expect(menu(id)).not.toMatch(/赠送礼物给|观测/)
})

it('守卫战选择菜单显示五个热键及占用者，家园指令拦截，观战栏只呈现切镜和战况', () => {
  const w = createWorld([presets[0]], 'sunny')
  for (const a of w.state.actors) Object.assign(a, { mapId: 'bedroom', x: 8, y: 3 })
  const enter = (id: string, text: string) =>
    w.execute(id, { type: 'interact', target: BED_CONSOLE, action: 'minigame', text })
  enter(id, 'mage')
  const shot = w.snapshot(HOST)
  const roles = shot.near.find((t) => t.id === BED_CONSOLE)!.roles!
  const picker = render(<RolePicker roles={roles} send={panel.send} close={noop} />)
  expect(picker.match(/aria-keyshortcuts/g)).toHaveLength(5)
  expect(picker).toContain('已选 · 小鲸')
  const commands = render(<Commands {...panel} s={shot} />)
  expect(commands).not.toMatch(/去身边|召唤/)
  expect(render(<AgentBar s={{ ...shot, controls: s.controls }} open={noop} flash={noop} />)).toContain(
    '星屿守卫战',
  )
  enter(HOST, 'spectator')
  function HUD() {
    const view = w.snapshot(HOST).defense!
    const control = useDefense(view, panel.send, noop)
    return (
      <>
        {control.watching && <CameraBar view={view} control={control} />}
        <TurnBar view={view} control={control} />
        <DefensePanel view={view} roster={shot.roster} control={control} />
      </>
    )
  }
  const spectator = render(<HUD />)
  expect(spectator).toContain('全图')
  expect(spectator.match(/跟随/g)).toHaveLength(4)
  expect(spectator).toContain('Token')
  expect(spectator).toContain('魔法师生命')
  expect(spectator).not.toMatch(/开始挑战|取消挑战|撤退/)
  w.leaveDefense(HOST)
  enter(HOST, 'archer')
  expect(render(<HUD />)).toContain('开始挑战')
  w.defense!.battle.start()
  const active = render(<HUD />)
  expect(active).toMatch(/第 1 回合 · 我方回合.*结束本回合.*结束我方回合.*待行动/)
  expect(active).toMatch(/狙击.*贯星箭.*撤退.*取消挑战/)
  w.defense!.command(w.actor(HOST), 'end')
  expect(render(<HUD />)).toContain('已结束')
})

it('设置可管理两个协议，角色只列启用服务，识图候选只来自已勾选的 MCP；可导入立绘', () => {
  const service = {
    id: 'vision',
    name: '星空相机',
    enabled: true,
    transport: 'stdio' as const,
    command: 'node',
    hasSecrets: true,
    vision: { tool: 'look', field: 'picture', format: 'data_uri' as const },
  }
  const servers = [
    service,
    { ...service, id: 'inactive', name: '未启用', enabled: false },
    {
      id: 'http',
      name: '远程图书馆',
      enabled: true,
      transport: 'http' as const,
      url: 'https://example.invalid/mcp',
      hasSecrets: false,
    },
  ]
  const settings = render(<McpSettings servers={servers} change={async () => true} />)
  expect(settings).toMatch(/MCP 连接.*添加.*Stdio.*Streamable HTTP/)
  const role = (ids: string[]) =>
    render(<ApiTools servers={servers} template={{ ...presets[3], mcpServers: ids }} edit={noop} />)
  expect(role([])).toContain('远程图书馆')
  expect(role([])).not.toMatch(/mcp:vision|未启用/)
  expect(role(['vision'])).toMatch(/模型原生视觉.*mcp:vision/)
  expect(render(<PortraitImport id={id} stored={false} change={noop} />)).toMatch(/角色立绘.*8 MB.*导入/)
})
