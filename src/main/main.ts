import { existsSync } from 'node:fs'
import { identifier } from '../shared/mods'
import { app, BrowserWindow, dialog, ipcMain, safeStorage, protocol, shell } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AcpAdapter } from '../gateway/adapters/acp'
import { CodexAdapter } from '../gateway/adapters/codex'
import { program } from '../gateway/adapters/programs'
import { AgentRuntime } from '../gateway/runtime'
import { ApiAdapter, endpoint } from '../gateway/adapters/api'
import { DshAdapter } from '../gateway/adapters/dsh'
import { localDirectory } from '../gateway/workspace'
import type { Shot } from '../shared/agents'
import initSQL from 'sql.js'
import { Store, type Save } from '../storage'
import { HOST } from '../shared/model'
import { maxImageBytes } from '../shared/furniture'
import { change, openSave, command, logQuery } from '../shared/commands'
import { artworkInbox } from '../gateway/artwork'
import { Studio } from './studio'
import { mcpDraft } from '../shared/mcp'
import { probeMcp } from '../gateway/mcp/client'
import { SpeechService } from './speech'
import { speechDraft } from '../shared/speech'
import { validWav } from '../shared/wav'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aw-mod',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
])
async function start() {
  const SQL = await initSQL({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') })
  const store = new Store(
    SQL,
    app.getPath('userData'),
    (secret) => {
      if (!safeStorage.isEncryptionAvailable()) throw Error('系统密钥服务不可用，密钥未保存')
      return safeStorage.encryptString(secret)
    },
    (cipher) => safeStorage.decryptString(Buffer.from(cipher)),
  )
  protocol.handle('aw-mod', (req) => {
    if (req.method !== 'GET' || !['image', 'audio', ''].includes(req.destination ?? ''))
      return new Response(null, { status: 403 })
    try {
      const { data, mime } = store.mods.serve(req.url)
      return new Response(new Uint8Array(data), {
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
          'Content-Security-Policy': "default-src 'none'",
        },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  const win = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 960,
    minHeight: 680,
    title: '星屿小屋',
    backgroundColor: '#202338',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  win.setMenu(null)
  const toggleFullscreen = () => win.setFullScreen(!win.isFullScreen())
  win.webContents.on('before-input-event', (event, key) => {
    if (key.type !== 'keyDown' || key.code !== 'F11' || key.control || key.alt || key.meta) return
    event.preventDefault()
    if (!key.isAutoRepeat) toggleFullscreen()
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('render-process-gone', (_, d) => console.error('Renderer:', d.reason))
  win.webContents.on('console-message', (d) => {
    if (d.level === 'error') console.error('UI:', d.message)
  })
  let save: Save | undefined
  let studio: Studio | undefined
  let runtime: AgentRuntime | undefined
  const dsh = new DshAdapter()
  const speech = new SpeechService()
  const shots = new Map<string, (bytes?: Uint8Array) => void>()
  const visible = () => !win.isDestroyed() && win.isVisible() && !win.isMinimized()
  const mayRecord = () => !!save && visible() && win.isFocused() && store.speech.view().ready
  // The only media permission used here is the foreground game's microphone.
  const session = win.webContents.session
  session.setPermissionCheckHandler(
    (web, permission, _origin, details) =>
      web === win.webContents &&
      details.isMainFrame &&
      (permission === 'clipboard-sanitized-write' ||
        permission === 'fullscreen' ||
        (permission === 'media' && details.mediaType === 'audio' && mayRecord())),
  )
  session.setPermissionRequestHandler((web, permission, answer, details) => {
    const audio =
      'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'
    answer(
      web === win.webContents &&
        details.isMainFrame &&
        (permission === 'clipboard-sanitized-write' ||
          permission === 'fullscreen' ||
          (permission === 'media' && audio && mayRecord())),
    )
  })
  const capture = (request: Omit<Shot, 'id'>) =>
    new Promise<Uint8Array | undefined>((resolve) => {
      if (!visible()) return resolve(undefined)
      const id = randomUUID()
      const timer = setTimeout(() => {
        shots.delete(id)
        resolve(undefined)
      }, 3500)
      shots.set(id, (bytes) => {
        clearTimeout(timer)
        shots.delete(id)
        resolve(visible() ? bytes : undefined)
      })
      win.webContents.send('world:shot', { ...request, id })
    })
  ipcMain.on('world:shot-result', (e, id, bytes) => {
    if (e.senderFrame !== win.webContents.mainFrame || typeof id !== 'string') return
    shots.get(id)?.(bytes instanceof Uint8Array && bytes.byteLength <= maxImageBytes ? bytes : undefined)
  })
  let nextSave = 0,
    interval = 10000
  const active = () => {
    if (!save) throw Error('请先进入家园')
    return save
  }
  const leave = () => {
    speech.cancel()
    runtime?.dispose()
    runtime = undefined
    for (const end of shots.values()) end()
    save?.close()
    studio = undefined
    save = undefined
  }
  const handle = (name: string, fn: (input: unknown) => unknown) => {
    ipcMain.handle(name, (event, data) => {
      if (event.senderFrame !== win.webContents.mainFrame) throw Error('未知窗口')
      return fn(data)
    })
  }
  handle('app:library', () => store.library())
  handle('speech:probe', (raw) => {
    if (save) throw Error('请返回设置页测试语音服务')
    const input = z.strictObject({ id: z.uuid(), data: speechDraft }).safeParse(raw)
    if (!input.success) throw Error('请检查语音配置')
    const { id, data } = input.data
    return speech.probe(id, store.speech.resolve(data))
  })
  handle('speech:transcribe', (raw) => {
    if (!mayRecord()) throw Error('请在游戏窗口内使用已配置的语音输入')
    const result = z
      .strictObject({ id: z.uuid(), wav: z.instanceof(Uint8Array).refine(validWav) })
      .safeParse(raw)
    if (!result.success) throw Error('录音过短或格式不正确')
    return speech.run(result.data.id, store.speech.resolve(), result.data.wav)
  })
  handle('speech:cancel', (raw) => speech.cancel(z.uuid().parse(raw)))
  win.once('closed', () => speech.cancel())
  let testingMcp: AbortController | undefined
  win.once('closed', () => testingMcp?.abort())
  handle('app:mcp-test', async (raw) => {
    if (save || testingMcp) throw Error('请返回主菜单并等待上次连接测试完成')
    const draft = mcpDraft.safeParse(raw)
    if (!draft.success) throw Error('请检查 MCP 地址、启动参数或请求头')
    testingMcp = new AbortController()
    try {
      return await probeMcp(store.mcp.resolve(draft.data), testingMcp.signal)
    } finally {
      testingMcp = undefined
    }
  })
  handle('app:portrait', async (raw) => {
    if (save) throw Error('请先返回主菜单')
    const { op, id } = z.strictObject({ op: z.enum(['pick', 'preview']), id: identifier }).parse(raw)
    if (op === 'preview') {
      try {
        const picture = store.portrait(id)
        return picture ? { picture } : undefined
      } catch {
        throw Error('立绘已损坏或缺失，请重新选择图片')
      }
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择角色立绘',
      properties: ['openFile'],
      filters: [{ name: '图片 · 最大 8 MB', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    })
    if (save || canceled || !filePaths[0]) return
    try {
      return store.portraits.select(id, filePaths[0])
    } catch (e) {
      if (e instanceof Error && !('code' in e)) throw e
      throw Error('立绘读取失败，请选择本机普通图片文件')
    }
  })
  handle('app:fullscreen', toggleFullscreen)
  handle('app:document', async (raw) => {
    const key = z.enum(['protocol', 'dsh', 'manual']).parse(raw)
    const path = join(
      app.getAppPath(),
      ...{
        protocol: ['docs', 'Agent协议与工具规范.md'],
        dsh: ['dsh-plugin', 'README.md'],
        manual: ['docs', 'Agent连接手册.md'],
      }[key],
    )
    if (!existsSync(path) || (await shell.openPath(path))) throw Error('请手动查阅：' + path)
  })
  let managing = false
  handle('app:mods', async (raw) => {
    if (save || managing) throw Error('请回到主菜单并等待本次导入完成')
    const { op, id } = z
      .strictObject({
        op: z.enum(['folder', 'zip', 'open', 'reload', 'enable', 'disable', 'delete']),
        id: identifier.optional(),
      })
      .parse(raw)
    managing = true
    try {
      if (op === 'folder' || op === 'zip') {
        const picked = await dialog.showOpenDialog(win, {
          title: op === 'zip' ? '选择 ZIP 资源包' : '选择包含 mod.json 的文件夹',
          properties: [op === 'zip' ? 'openFile' : 'openDirectory'],
          filters: op === 'zip' ? [{ name: 'ZIP', extensions: ['zip'] }] : [],
        })
        if (!picked.canceled)
          await store.mods.install(picked.filePaths[0], {
            zip: op === 'zip',
            confirmReplace: async (id, name) => {
              const { response } = await dialog.showMessageBox(win, {
                type: 'question',
                title: '更新资源包',
                message: '已存在同名资源包「' + name + '」，是否覆盖更新（保留启用状态）？',
                detail: '资源包 ID：' + id + '。已安装目录内的文件将全部替换。',
                buttons: ['取消', '覆盖更新'],
                defaultId: 0,
                cancelId: 0,
              })
              return response === 1
            },
          })
      } else if (op === 'open') {
        if (await shell.openPath(store.mods.root)) throw Error('打开资源目录失败')
      } else if (op === 'reload') store.mods.reload()
      else store.mods.change(identifier.parse(id), op)
      return store.library()
    } finally {
      managing = false
    }
  })
  handle('agent:dsh', async (op) => ({
    models: await dsh.probe(z.enum(['test', 'models']).parse(op)),
    warning: dsh.warning,
  }))
  const api = new ApiAdapter((t) => store.apiKey(t))
  const native = { codex: new CodexAdapter(), antigravity_acp: new AcpAdapter() }
  handle('agent:native', (raw) => {
    if (save) throw Error('请先返回主菜单')
    const { data, op } = z.strictObject({ data: z.unknown(), op: z.enum(['test', 'models']) }).parse(raw)
    const c = change.safeParse({ type: 'template', data })
    if (!c.success || c.data.type !== 'template') throw Error('请检查人物配置')
    const t = c.data.data
    if (t.adapter !== 'codex' && t.adapter !== 'antigravity_acp') throw Error('请选择本机程序')
    return native[t.adapter].probe(t, localDirectory(t.cwd || app.getPath('userData')), op)
  })
  handle('agent:approve', (raw) => {
    if (!runtime) throw Error('审批已过期')
    const { approvalId, decision } = z
      .strictObject({ approvalId: z.uuid(), decision: z.enum(['allow', 'deny']) })
      .parse(raw)
    runtime.approve(approvalId, decision)
  })
  handle('agent:api', (raw) => {
    if (save) throw Error('请先返回主菜单')
    const c = change.safeParse(raw)
    if (!c.success || c.data.type !== 'template') throw Error('请检查人物配置和数值范围')
    return api.probe(c.data.data, c.data.key, c.data.clear)
  })
  handle('agent:inspect', (raw) => {
    const save = active()
    const { id, encyclopedia } = z
      .strictObject({
        id: z.string().min(1).max(64),
        encyclopedia: z.strictObject({ cursor: z.int().min(0), entry_id: z.uuid().optional() }).optional(),
      })
      .parse(raw)
    return {
      ...save.memory.inspect(id, true),
      inventory: save.world.inventory.slots(id),
      ...(encyclopedia ? { encyclopedia: save.memory.encyclopedia.inspect(id, encyclopedia) } : {}),
    }
  })
  const actor = z.string().min(1).max(64)
  const controls = z.discriminatedUnion('op', [
    z.strictObject({ op: z.enum(['pause', 'playerOnly']), value: z.boolean() }),
    z.strictObject({
      op: z.enum(['exitFocus', 'online', 'offline', 'wake', 'stop', 'reset', 'rebuild']),
      id: actor,
    }),
    z.strictObject({
      op: z.literal('enterFocus'),
      id: actor,
      reason: z.string().trim().min(1).max(200).optional(),
    }),
    z.strictObject({ op: z.literal('skin'), id: actor, skinId: identifier }),
    z.strictObject({ op: z.literal('syncAppearance'), id: actor }),
    z.strictObject({
      op: z.literal('rebind'),
      id: actor,
      templateId: actor,
      syncAppearance: z.boolean().optional(),
    }),
  ])
  handle('agent:control', (raw) => {
    if (!runtime) throw Error('请先进入家园')
    return runtime.control(controls.parse(raw))
  })
  handle('app:change', (raw) => {
    if (save) throw Error('请先返回主菜单')
    const c = change.safeParse(raw)
    if (!c.success) throw Error('请检查名称、皮肤 ID、输入长度和数值范围')
    if (c.data.type === 'template' && c.data.data.cwd) c.data.data.cwd = localDirectory(c.data.data.cwd)
    if (c.data.type === 'template' && c.data.data.adapter === 'external_api') endpoint(c.data.data)
    if (
      c.data.type === 'template' &&
      c.data.data.endpoint &&
      ['codex', 'antigravity_acp'].includes(c.data.data.adapter)
    )
      c.data.data.endpoint = program(c.data.data)
    store.change(c.data)
    return store.library()
  })
  handle('app:open', (raw) => {
    if (managing) throw Error('资源正在更新，请稍后进档')
    if (save) throw Error('已有打开的家园')
    const input = openSave.safeParse(raw)
    if (!input.success) throw Error('请填写存档名，最多选择 32 位伙伴')
    testingMcp?.abort()
    speech.cancel()
    store.portraits.clearSelection()
    interval = store.settings().interval * 1000
    save = store.open(input.data)
    const opened = save
    studio = new Studio(opened, () => save === opened, {
      async openInbox() {
        if (await shell.openPath(artworkInbox(app.getPath('userData'), opened.id)))
          throw Error('打开共享投画目录失败')
      },
      async pick(kind) {
        const picture = kind === 'image'
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
          title: picture ? '为画架选择一张图片' : '导入 UTF-8 文本',
          properties: ['openFile'],
          filters: [
            picture
              ? { name: '图片 · 最大 8 MB', extensions: ['png', 'jpg', 'jpeg', 'webp'] }
              : { name: '文本', extensions: ['txt', 'md'] },
          ],
        })
        if (!canceled) return filePaths[0]
      },
      async destination(name) {
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: '导出文本文件',
          defaultPath: name,
          filters: [{ name: '文本', extensions: ['txt', 'md'] }],
          properties: ['showOverwriteConfirmation'],
        })
        if (!canceled) return filePath
      },
    })
    save.onMessages = (msgs) => {
      if (!win.isDestroyed()) win.webContents.send('world:messages', msgs)
    }
    nextSave = Date.now() + interval
    runtime = new AgentRuntime(save, store, app.getPath('userData'), dsh, capture, api, native)
    return { ...runtime.project(save.world.snapshot(HOST)), catalog: save.world.registry.catalog() }
  })
  handle('app:leave', () => {
    leave()
    store.mods.reload()
    return store.library()
  })
  handle('world:studio', async (raw) => {
    if (!studio) throw Error('请先进入家园')
    try {
      return await studio.handle(raw)
    } catch (error) {
      if (error instanceof Error && 'code' in error)
        throw Error('文件操作失败，请检查文件位置、读写权限和磁盘空间')
      throw error
    }
  })
  handle('world:command', (raw) => {
    const c = command.safeParse(raw)
    if (!c.success) throw Error('请检查指令或发言内容')
    const s = active()
    const result = s.world.execute(HOST, c.data)
    if (
      s.world.log.entries.length ||
      s.world.games.dirty ||
      s.world.inventory.dirty.size ||
      s.world.folder.dirty.size ||
      ['weather', 'climate'].includes(c.data.type)
    )
      s.persist()
    return result
  })
  handle('logs:query', (raw) => active().logs(logQuery.parse(raw)))
  handle('world:tasks', () => active().tasks.list())
  win.on('blur', () => {
    if (save) speech.cancel()
    save?.world.execute(HOST, { type: 'walk', x: 0, y: 0 })
  })
  win.webContents.on('did-start-loading', () => {
    if (save) leave()
  })
  let retry = 0
  const timer = setInterval(() => {
    if (!save || win.isDestroyed()) return
    const w = save.world
    w.tick()
    const now = Date.now()
    if (
      now >= retry &&
      (now >= nextSave ||
        w.log.entries.length ||
        w.games.dirty ||
        w.inventory.dirty.size ||
        w.folder.dirty.size ||
        save.memory.planDirty)
    ) {
      try {
        save.persist()
        nextSave = now + interval
      } catch {
        retry = now + 5000
        win.webContents.send('world:error', '保存失败，请检查磁盘空间和权限，5 秒后重试')
      }
    }
    runtime?.tick()
    const snapshot = w.snapshot(HOST)
    win.webContents.send('world:snapshot', runtime?.project(snapshot) ?? snapshot)
  }, 50)
  win.on('close', (event) => {
    try {
      leave()
    } catch {
      if (
        dialog.showMessageBoxSync(win, {
          message: '保存失败，仍要退出吗？',
          buttons: ['留在游戏', '放弃未保存的进度'],
          defaultId: 0,
          cancelId: 0,
        }) === 0
      )
        event.preventDefault()
    }
  })
  win.once('closed', () => clearInterval(timer))
  const url = process.env.WORLD_DEV_URL
  if (!app.isPackaged && url && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) await win.loadURL(url)
  else await win.loadFile(join(__dirname, 'ui', 'index.html'))
  console.log('星屿小屋 · 窗口已加载')
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0]
    w?.restore()
    w?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(start)
    .catch((e) => {
      console.error(e)
      app.quit()
    })
}
