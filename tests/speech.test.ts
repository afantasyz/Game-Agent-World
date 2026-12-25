import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSQL, { type SqlJsStatic } from 'sql.js'
import { SpeechService } from '../src/main/speech'
import { VoiceHold, holdDelay, plainAlt, speechIntent } from '../src/renderer/speech/hold'
import { openMic } from '../src/renderer/speech/record'
import { Store } from '../src/storage'
import {
  audioPlaceholder,
  audioWorkflow,
  defaultSpeech,
  sampleRate,
  speechConfig,
  type SpeechDraft,
} from '../src/shared/speech'
import { encodeWav, validWav } from '../src/shared/wav'

const key = 'isolated-voice-key-57638'
const api = { engine: 'api' as const, ...defaultSpeech.api, language: 'zh', key }
const graph = {
  '7': { class_type: 'LoadAudio', inputs: { audio: audioPlaceholder } },
  '8': {
    class_type: 'Whisper',
    inputs: { source: ['7', 0], language: 'zh', extra: 'node-test-private-parameter' },
  },
  '9': { class_type: 'ShowText', inputs: { text: ['8', 0] } },
}
const workflow = JSON.stringify(graph)
const comfy = { engine: 'comfy' as const, url: 'http://127.0.0.1:8188', outputNode: '9', workflow }
const wav = encodeWav(new Float32Array(sampleRate))
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const sql = initSQL()
let SQL: SqlJsStatic
const dirs: string[] = []
function directory() {
  const p = mkdtempSync(join(tmpdir(), 'world-stt-'))
  dirs.push(p)
  return p
}
beforeAll(async () => {
  SQL = await sql
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const encode = (s: string) => Buffer.from(s).reverse(),
  decode = (b: Uint8Array) => Buffer.from(b).reverse().toString()
const config = { ...defaultSpeech, altEnabled: true, mode: 'send' as const }

it('语音目录默认填入、Alt 未开启；密钥和工作流加密重开，菜单只给标志，两种引擎互不透传', () => {
  const dir = directory()
  let store = new Store(SQL, dir, encode, decode)
  expect(store.library().speech).toMatchObject({
    mode: 'fill',
    altEnabled: false,
    ready: false,
    hasKey: false,
    hasWorkflow: false,
  })
  const save = (data: SpeechDraft) => store.change({ type: 'speech', data })
  save({ config, key, workflow })
  expect(store.speech.resolve()).toEqual({ ...api, language: '' })
  const view = store.library()
  expect(view.speech).toMatchObject({
    hasKey: true,
    hasWorkflow: true,
    mode: 'send',
    ready: true,
    altEnabled: true,
  })
  for (const secret of [key, 'node-test-private-parameter']) {
    expect(JSON.stringify(view)).not.toContain(secret)
    expect(readFileSync(join(dir, 'global.sqlite')).includes(secret)).toBe(false)
  }
  store = new Store(SQL, dir, encode, decode)
  save({ config: { ...config, engine: 'comfy' } })
  expect(store.speech.resolve()).toEqual({ ...comfy, outputNode: '' })
  expect(store.speech.resolve({ config })).toMatchObject({ key })
  const switched = { ...config, api: { ...config.api, url: 'https://speech.example.invalid/v1' } }
  expect(() => store.speech.resolve({ config: switched })).toThrow('重填')
  expect(() => save({ config: switched })).toThrow('重填')
  expect(store.speech.resolve({ config })).toMatchObject({ key })
  save({ config: { ...switched, altEnabled: false }, key: null })
  expect(store.library().speech).toMatchObject({ hasKey: false, ready: false })
})
it('系统密钥服务不可用时不保存明文或覆盖旧配置，未导入工作流时不打开快捷键', () => {
  const dir = directory()
  const store = new Store(SQL, dir, () => {
    throw Error(key)
  })
  expect(() => store.change({ type: 'speech', data: { config, key } })).toThrow('系统加密服务')
  expect(store.speech.view().hasKey).toBe(false)
  expect(readFileSync(join(dir, 'global.sqlite')).includes(key)).toBe(false)
  expect(() => store.change({ type: 'speech', data: { config: { ...config, engine: 'comfy' } } })).toThrow(
    '工作流',
  )
  expect(store.speech.view().altEnabled).toBe(false)
})
it('地址校验：ComfyUI 仅回环且不接受路径或凭据；外部 API 仅支持 HTTPS 或回环 HTTP', () => {
  const check = (url: string) =>
    speechConfig.safeParse({ ...defaultSpeech, comfy: { url, outputNode: '' } }).success
  for (const url of ['http://localhost:8188/', 'https://127.0.0.1:8888', 'http://[::1]:8188'])
    expect(check(url)).toBe(true)
  for (const url of [
    'http://192.168.1.1:8188',
    'data:,x',
    'http://127.0.0.1.evil.invalid:8188',
    'https://example.invalid',
    'http://guest:token@localhost',
    'http://localhost/path',
    'http://localhost?key=value',
    'file:///C:/',
  ])
    expect(check(url)).toBe(false)
  for (const url of [
    'http://remote.invalid/v1',
    'https://secret@remote.invalid',
    'file:///C:/',
    'https://remote.invalid?secret=key',
    'https://remote.invalid#part',
  ])
    expect(speechConfig.safeParse({ ...defaultSpeech, api: { ...defaultSpeech.api, url } }).success).toBe(
      false,
    )
})
it('PCM 编码为标准 16 kHz 单声道 16 位 WAV，钳位、长度、字节偏移、损坏和超限', () => {
  const source = new Float32Array(sampleRate)
  source.set([-1.2, -0.5, 0, 0.5, 1.3])
  const data = encodeWav(source)
  const buf = Buffer.from(data)
  expect(validWav(data)).toBe(true)
  expect(data.length).toBe(32044)
  expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
  expect(buf.toString('ascii', 8, 16)).toBe('WAVEfmt ')
  expect([buf.readUInt16LE(22), buf.readUInt32LE(24), buf.readUInt16LE(34), buf.readUInt32LE(40)]).toEqual([
    1, 16000, 16, 32000,
  ])
  expect([44, 46, 48, 50, 52].map((i) => buf.readInt16LE(i))).toEqual([-32768, -16384, 0, 16384, 32767])
  expect(validWav(Buffer.concat([Buffer.from('123'), buf]).subarray(3))).toBe(true)
  for (const i of [0, 4, 20, 22, 24, 34, 36, 40]) {
    const invalid = data.slice()
    invalid[i] ^= 1
    expect(validWav(invalid)).toBe(false)
  }
  expect(validWav(data.subarray(0, 85))).toBe(false)
  expect(() => encodeWav(new Float32Array(sampleRate * 60 + 1))).toThrow('最长')
})
it('STT API Mock 使用 multipart WAV、Bearer、模型和可选语言；探测发一秒静音，不要求有识别内容', async () => {
  const fetch = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => json({ text: '  你好小屋  ' }))
  const stt = new SpeechService(fetch)
  expect(await stt.run('a', api, wav)).toBe('你好小屋')
  const [url, request] = fetch.mock.calls[0]
  expect(url).toBe('https://api.openai.com/v1/audio/transcriptions')
  expect(request?.redirect).toBe('error')
  expect(request?.headers).toEqual({ Authorization: 'Bearer ' + key })
  const body = request?.body as FormData
  const audio = body.get('file') as File
  expect(audio.type).toBe('audio/wav')
  expect(body.get('model')).toBe(api.model)
  expect(body.get('language')).toBe('zh')
  expect(Buffer.from(await audio.arrayBuffer())).toEqual(Buffer.from(wav))
  fetch.mockImplementationOnce(async () => json({ text: '' }))
  await stt.probe('b', { ...api, url: 'http://localhost:8090/v1/', language: '', key: '' })
  const [local, options] = fetch.mock.calls[1]
  expect(local).toBe('http://localhost:8090/v1/audio/transcriptions')
  expect(options?.headers).toEqual({})
  const probe = options?.body as FormData
  expect(probe.has('language')).toBe(false)
  const silent = new Uint8Array(await (probe.get('file') as File).arrayBuffer())
  expect(validWav(silent)).toBe(true)
  expect(silent.slice(44).every((n) => n === 0)).toBe(true)
})
it('接口失败、重定向、空结果和凭据回显都不转为玩家发言，也不吐出服务端诊断', async () => {
  const request = vi.fn(async () => json({ text: '' }))
  const stt = new SpeechService(request)
  await expect(stt.run('bad', api, new Uint8Array(4))).rejects.toThrow('格式')
  await expect(stt.run('bad', { ...comfy, url: 'https://remote.invalid' }, wav)).rejects.toThrow('配置')
  expect(request).not.toHaveBeenCalled()
  for (const res of [
    json({ diagnostic: key }, 401),
    json({ text: key }),
    json({ text: ' ' }),
    json({ text: 'xx' }, 302),
    new Response('not-json ' + key),
  ]) {
    request.mockResolvedValueOnce(res)
    await expect(stt.run('a', api, wav)).rejects.toThrow(/^(?!.*isolated-voice-key)/)
  }
  request.mockRejectedValueOnce(Error(key))
  await expect(stt.run('a', api, wav)).rejects.toThrow('语音服务连接失败')
})
it('ComfyUI 工作流只替换输入值，拒绝编辑器图、缺占位、非法节点或找不到的输出节点', () => {
  expect(audioWorkflow(JSON.stringify({ prompt: graph }), '9', 'speech.wav')).toEqual({
    ...graph,
    '7': { class_type: 'LoadAudio', inputs: { audio: 'speech.wav' } },
  })
  expect(() => audioWorkflow(workflow, '202', 'x.wav')).toThrow('输出节点')
  expect(() =>
    audioWorkflow(workflow.replace(audioPlaceholder, 'here' + audioPlaceholder), '', 'x.wav'),
  ).toThrow('音频输入')
  for (const raw of [
    'bad json',
    '[]',
    '{"nodes":[]}',
    '{"__proto__":{"inputs":{},"class_type":"a"}}',
    '{"1":{"inputs":"text"}}',
  ])
    expect(() => audioWorkflow(raw, '', 'x.wav')).toThrow()
})
it('ComfyUI Mock 完成上传、占位符、提交与轮询；只读当前 prompt 指定文本输出，忽略他人历史与节点', async () => {
  const responses = [
    { name: 'renamed.wav', subfolder: '', type: 'input' },
    { prompt_id: 'task_1' },
    { other: { outputs: { 9: { text: ['其他队列'] } } } },
    { task_1: { status: { completed: false }, outputs: { 9: { text: '半成品' } } } },
    {
      task_1: {
        status: { completed: true },
        outputs: { 8: { text: ['错节点'] }, 9: { text: ['小屋', '有星星'] } },
      },
    },
  ]
  const request = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => json(responses.shift()))
  const stt = new SpeechService(request, 3000, 1)
  expect(await stt.run('a', comfy, wav)).toBe('小屋\n有星星')
  const calls = request.mock.calls
  expect(calls.map(([u]) => String(u).slice(comfy.url.length))).toEqual([
    '/upload/image',
    '/prompt',
    '/history/task_1',
    '/history/task_1',
    '/history/task_1',
  ])
  expect(
    calls.every(([, o]) => o?.redirect === 'error' && !new Headers(o.headers).has('Authorization')),
  ).toBe(true)
  const body = calls[0][1]?.body as FormData
  expect((body.get('image') as File).type).toBe('audio/wav')
  expect(body.get('type')).toBe('input')
  expect(JSON.parse(String(calls[1][1]?.body)).prompt['7'].inputs.audio).toBe('renamed.wav')
  expect(calls[1][1]?.body).not.toContain(audioPlaceholder)
})
it('ComfyUI 音频上传前验证工作流；错误文件、跨路径任务号、执行失败和多义输出全部停止', async () => {
  const request = vi.fn(async () => json({}))
  const stt = new SpeechService(request, 1000, 1)
  await expect(stt.run('bad', { ...comfy, workflow: '{}' }, wav)).rejects.toThrow('音频输入')
  expect(request).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(json({ name: '../bad.wav' }))
  await expect(stt.run('a', comfy, wav)).rejects.toThrow('文件名')
  request
    .mockResolvedValueOnce(json({ name: 'in.wav' }))
    .mockResolvedValueOnce(json({ prompt_id: '../../x' }))
  await expect(stt.run('a', comfy, wav)).rejects.toThrow('格式')
  for (const [item, reason] of [
    [{ status: { status_str: 'error', messages: [key] } }, '执行失败'],
    [{ outputs: { 9: { images: [{ filename: 'photo' }] } } }, '文本'],
    [{ outputs: { 9: { text: '甲' }, 10: { string: ['乙'] } } }, '多个'],
  ] as const) {
    request
      .mockResolvedValueOnce(json({ name: 'in.wav' }))
      .mockResolvedValueOnce(json({ prompt_id: 'job' }))
      .mockResolvedValueOnce(json({ job: item }))
    await expect(stt.run('x', { ...comfy, outputNode: '' }, wav)).rejects.toThrow(reason)
  }
})
it('超时与取消中断当前请求；错 ID 不影响请求；取消上传后迟到响应不再排队', async () => {
  let resolve!: (res: Response) => void
  const upload = new Promise<Response>((r) => {
    resolve = r
  })
  const request = vi.fn(() => upload)
  const stt = new SpeechService(request)
  const pending = stt.run('a', comfy, wav)
  await expect(stt.run('b', api, wav)).rejects.toThrow('等待')
  stt.cancel('other')
  await expect(stt.run('b', api, wav)).rejects.toThrow('等待')
  stt.cancel('a')
  resolve(json({ name: 'demo.wav' }))
  await expect(pending).rejects.toThrow('取消')
  expect(request).toHaveBeenCalledTimes(1)
  const stalled = new SpeechService(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Error(key)))
      }),
    25,
  )
  await expect(stalled.run('t', api, wav)).rejects.toThrow('超时')
})
it('中断 ComfyUI 轮询仅停止自己的任务，不请求全局 interrupt', async () => {
  const request = vi
    .fn(async () => json({}))
    .mockResolvedValueOnce(json({ name: 'in.wav' }))
    .mockResolvedValueOnce(json({ prompt_id: 'job' }))
  const stt = new SpeechService(request, 2000, 600)
  const pending = stt.run('x', comfy, wav)
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  stt.cancel()
  await expect(pending).rejects.toThrow('取消')
  expect(request).toHaveBeenCalledTimes(3)
})

it('只接受独立 Alt；组合键、重复按下和输入法事件不触发', () => {
  const alt = {
    code: 'AltLeft',
    key: 'Alt',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
  }
  expect(plainAlt(alt)).toBe(true)
  expect(plainAlt({ ...alt, code: 'AltRight' })).toBe(true)
  for (const patch of [
    { key: 'AltGraph' },
    { code: 'Tab' },
    { code: 'F4' },
    { ctrlKey: true },
    { shiftKey: true },
    { metaKey: true },
    { repeat: true },
    { isComposing: true },
  ])
    expect(plainAlt({ ...alt, ...patch })).toBe(false)
})
function voice() {
  const finish = vi.fn(() => wav)
  const port = {
    open: vi.fn(async (_s: AbortSignal) => finish),
    notify: vi.fn(),
    transcribe: vi.fn(async () => '你好'),
    cancel: vi.fn(),
    deliver: vi.fn(),
    error: vi.fn(),
  }
  return { port, finish, hold: new VoiceHold(port) }
}
it('按住 250ms 才开麦，短按和取消不上传；鼠标和 Alt 互斥，松开一次只发一个 IPC', async () => {
  vi.useFakeTimers()
  const { port, finish, hold } = voice()
  hold.press('AltLeft', 'a')
  await vi.advanceTimersByTimeAsync(holdDelay - 1)
  await hold.release('AltLeft')
  expect(port.open).not.toHaveBeenCalled()
  hold.press('AltLeft', 'a')
  await vi.advanceTimersByTimeAsync(holdDelay)
  expect(hold.phase).toBe('recording')
  hold.cancel()
  expect(port.open.mock.calls[0][0].aborted).toBe(true)
  expect(port.transcribe).not.toHaveBeenCalled()
  hold.press('pointer', 'b')
  hold.press('AltRight', 'c')
  await vi.advanceTimersByTimeAsync(holdDelay)
  await hold.release('AltRight')
  expect(hold.phase).toBe('recording')
  await Promise.all([hold.release('pointer'), hold.release('pointer')])
  expect(port.transcribe).toHaveBeenCalledOnce()
  expect(finish).toHaveBeenCalledOnce()
  expect(port.deliver).toHaveBeenCalledWith('你好', 'b')
  expect(hold.phase).toBe('idle')
})
it('权限等待中松手、识别中失焦或 Esc，迟到的麦克风或文本均作废', async () => {
  vi.useFakeTimers()
  const { port, hold, finish } = voice()
  let ready!: (f: typeof finish) => void
  port.open.mockImplementationOnce(
    () =>
      new Promise((r) => {
        ready = r
      }),
  )
  hold.press('AltLeft', 'a')
  await vi.advanceTimersByTimeAsync(holdDelay)
  expect(hold.phase).toBe('opening')
  await hold.release('AltLeft')
  ready(finish)
  await vi.advanceTimersByTimeAsync(0)
  expect(hold.phase).toBe('idle')
  let resolve!: (s: string) => void
  port.transcribe.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  hold.press('pointer', 'a')
  await vi.advanceTimersByTimeAsync(holdDelay)
  const result = hold.release('pointer')
  hold.cancel()
  resolve('迟到的识别结果')
  await result
  expect(port.cancel).toHaveBeenCalledOnce()
  expect(port.deliver).not.toHaveBeenCalled()
  expect(hold.phase).toBe('idle')
})

it('默认回填，直发仅限同频道同名单，已有草稿/超长/收件人变化时不覆盖、不自动发送', () => {
  const raw = ' 你好\n小屋  '
  expect(speechIntent(raw, 'fill', 'one', 'one', '', true)).toEqual({
    value: '你好 小屋',
    direct: false,
    changed: false,
  })
  expect(speechIntent(raw, 'send', 'one', 'one', '', true)?.direct).toBe(true)
  expect(speechIntent(raw, 'send', 'one', 'two', '', true)).toMatchObject({ direct: false, changed: true })
  expect(speechIntent(raw, 'send', 'one', 'one', '草稿', true)?.direct).toBe(false)
  expect(speechIntent(raw, 'send', 'one', 'one', '', false)?.direct).toBe(false)
  const long = '一'.repeat(301)
  expect(speechIntent(long, 'send', 'one', 'one', '', true)).toMatchObject({ direct: false, value: long })
  expect(speechIntent('  ', 'send', 'one', 'one', '', true)).toBeUndefined()
})
it('WebAudio Mock 在 16 kHz 单声道采集，松手关闭设备并输出 WAV，取消时迟到的麦克风也会释放', async () => {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const getUserMedia = vi.fn(async () => stream)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const disconnect = vi.fn(),
    close = vi.fn(async () => {})
  const audioWorklet = { addModule: vi.fn(async () => {}) }
  const port = { onmessage: null as ((e: { data: Float32Array }) => void) | null, close: vi.fn() }
  vi.stubGlobal(
    'AudioContext',
    class {
      sampleRate: number
      constructor(opts: AudioContextOptions) {
        this.sampleRate = opts.sampleRate!
      }
      state = 'running'
      audioWorklet = audioWorklet
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect }
      }
      close = close
    },
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = port
      connect = vi.fn()
      disconnect = disconnect
      constructor(_ctx: unknown, _name: string, opts: AudioWorkletNodeOptions) {
        expect(opts.channelCount).toBe(1)
      }
    },
  )
  const ctl = new AbortController()
  const finish = await openMic(ctl.signal, vi.fn())
  expect(getUserMedia).toHaveBeenCalledWith(
    expect.objectContaining({ video: false, audio: expect.objectContaining({ channelCount: 1 }) }),
  )
  port.onmessage!({ data: new Float32Array(1600).fill(0.25) })
  port.onmessage!({ data: new Float32Array(1600).fill(-0.25) })
  const result = finish()
  expect(validWav(result)).toBe(true)
  expect(result.length).toBe(6444)
  expect(Buffer.from(result).readInt16LE(44)).toBe(8192)
  expect(Buffer.from(result).readInt16LE(44 + 3200)).toBe(-8192)
  ctl.abort()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(disconnect).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledOnce()
  const late = new AbortController()
  const opening = openMic(late.signal, vi.fn())
  late.abort()
  await expect(opening).rejects.toThrow()
  expect(track.stop).toHaveBeenCalledTimes(2)
  const silence = await openMic(new AbortController().signal, vi.fn())
  port.onmessage!({ data: new Float32Array(3200) })
  expect(() => silence()).toThrow('静音')
  expect(track.stop).toHaveBeenCalledTimes(3)
})
it('响应流卡住时超时主动关闭读取，不触发额外提交', async () => {
  const cancel = vi.fn()
  const request = vi.fn(async () => new Response(new ReadableStream({ cancel })))
  const stt = new SpeechService(request, 50)
  await expect(stt.run('test', api, wav)).rejects.toThrow('超时')
  expect(request).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledOnce()
})
