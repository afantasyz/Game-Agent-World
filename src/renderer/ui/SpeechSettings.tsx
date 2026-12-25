import { useEffect, useRef, useState } from 'react'
import { FileUp, Plug, Save, X } from 'lucide-react'
import {
  audioPlaceholder,
  audioWorkflow,
  speechDraft,
  workflowLimit,
  type SpeechConfig,
  type SpeechDraft,
  type SpeechView,
} from '../../shared/speech'
import type { Bridge } from '../../shared/model'
import { message } from '../errors'

type Props = {
  current: SpeechView
  change: (c: Parameters<Bridge['change']>[0]) => Promise<boolean>
}

export function SpeechSettings({ current, change }: Props) {
  const [config, set] = useState<SpeechConfig>(() => ({
    engine: current.engine,
    mode: current.mode,
    altEnabled: current.altEnabled,
    api: current.api,
    qwen: current.qwen,
    comfy: current.comfy,
  }))
  const [key, setKey] = useState('')
  const [clearKey, clear] = useState(false)
  const [workflow, edit] = useState('')
  const [clearGraph, clearWorkflow] = useState(false)
  const [status, report] = useState('')
  const [busy, wait] = useState(false)
  const running = useRef<string | undefined>(undefined)
  const file = useRef<HTMLInputElement>(null)
  const api = config.engine !== 'comfy'
  const engine = config.engine === 'qwen' ? 'qwen' : 'api'
  const hasKey = engine === 'qwen' ? current.hasQwenKey : current.hasKey
  const remote = config[engine]
  const patch = (data: Partial<SpeechConfig['api']>) => set({ ...config, [engine]: { ...remote, ...data } })
  function cancel() {
    if (running.current) {
      void window.agentWorld.cancelSpeech(running.current).catch(() => {})
      running.current = undefined
    }
  }
  useEffect(() => cancel, [])
  function draft(): SpeechDraft {
    if (api && hasKey && current[engine].url !== remote.url.trim() && !clearKey && !key.trim())
      throw Error('语音接口地址已变化，请重填或清除原密钥')
    if (!api && workflow.trim()) audioWorkflow(workflow, config.comfy.outputNode, 'probe.wav')
    // Only commit the engine the player can actually see. A half-edited,
    // hidden URL or graph must not change an already saved connection.
    const result = speechDraft.safeParse({
      config: {
        ...config,
        api: config.engine === 'api' ? config.api : current.api,
        qwen: config.engine === 'qwen' ? config.qwen : current.qwen,
        comfy: api ? current.comfy : config.comfy,
      },
      key: !api ? undefined : clearKey ? null : key.trim() || undefined,
      workflow: api ? undefined : clearGraph ? null : workflow.trim() || undefined,
    })
    if (!result.success) throw Error(result.error.issues[0]?.message || '请检查语音配置')
    return result.data
  }
  async function submit(probe: boolean) {
    if (busy) return
    let testId: string | undefined
    report('')
    try {
      const data = draft()
      wait(true)
      if (probe) {
        const id = crypto.randomUUID()
        testId = id
        running.current = id
        await window.agentWorld.probeSpeech(id, data)
        if (running.current === id) report('语音服务已连接')
      } else if (await change({ type: 'speech', data })) {
        set(data.config)
        setKey('')
        clear(false)
        edit('')
        clearWorkflow(false)
        report('已保存')
      }
    } catch (error) {
      if (!testId || running.current === testId) report(message(error))
    } finally {
      running.current = undefined
      wait(false)
    }
  }
  async function load(input: HTMLInputElement) {
    const selected = input.files?.[0]
    input.value = ''
    if (!selected) return
    report('')
    try {
      if (selected.size > workflowLimit || !/\.json$/i.test(selected.name))
        throw Error('请选择 1 MB 以内的 JSON 文件')
      edit(await selected.text())
    } catch (error) {
      report(message(error))
    }
  }
  return (
    <form
      className="editor stt-editor"
      autoComplete="off"
      onChange={() => report('')}
      onSubmit={(e) => {
        e.preventDefault()
        void submit(false)
      }}
    >
      <h2>语音输入（STT）</h2>
      <fieldset disabled={busy}>
        <div className="row">
          <label className="field">
            <span>识别引擎</span>
            <select
              value={config.engine}
              onChange={(e) => {
                setKey('')
                clear(false)
                set({ ...config, engine: e.target.value as SpeechConfig['engine'] })
              }}
            >
              <option value="api">外部 API · OpenAI 兼容</option>
              <option value="qwen">千问 ASR · HTTP API</option>
              <option value="comfy">本地 ComfyUI 工作流</option>
            </select>
          </label>
          <label className="field">
            <span>识别后</span>
            <select
              value={config.mode}
              onChange={(e) => set({ ...config, mode: e.target.value as SpeechConfig['mode'] })}
            >
              <option value="fill">填入输入框</option>
              <option value="send">直接发送</option>
            </select>
          </label>
        </div>
        <label>
          <input
            type="checkbox"
            checked={config.altEnabled}
            onChange={(e) => set({ ...config, altEnabled: e.target.checked })}
          />
          长按 Alt 语音输入
        </label>
        {api ? (
          <>
            <label className="field">
              <span>转写接口 URL</span>
              <input
                type="url"
                required
                maxLength={1024}
                value={remote.url}
                placeholder={
                  engine === 'api' ? 'https://…/v1/audio/transcriptions' : '千问多模态生成接口完整地址'
                }
                onChange={(e) => patch({ url: e.target.value })}
              />
            </label>
            <div className="row">
              <label className="field">
                <span>模型名</span>
                <input
                  required
                  maxLength={128}
                  value={remote.model}
                  onChange={(e) => patch({ model: e.target.value })}
                />
              </label>
              <label className="field">
                <span>语言码（可选）</span>
                <input
                  maxLength={24}
                  placeholder="zh"
                  value={remote.language}
                  onChange={(e) => patch({ language: e.target.value.trim() })}
                />
              </label>
            </div>
            <label className="field">
              <span>{engine === 'qwen' ? '千问 API Key（与接口地域一致）' : 'API Key'}</span>
              <input
                type="password"
                autoComplete="new-password"
                disabled={clearKey}
                maxLength={4096}
                value={key}
                placeholder={
                  hasKey && !clearKey
                    ? '已加密保存，留空保留'
                    : engine === 'qwen'
                      ? '填写对应地域的 API Key'
                      : '本机免鉴权服务可留空'
                }
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            {hasKey && (
              <label>
                <input
                  type="checkbox"
                  checked={clearKey}
                  onChange={(e) => {
                    clear(e.target.checked)
                    setKey('')
                    if (e.target.checked) set({ ...config, altEnabled: false })
                  }}
                />
                清除已保存的密钥
              </label>
            )}
          </>
        ) : (
          <>
            <div className="row">
              <label className="field">
                <span>ComfyUI 本机地址</span>
                <input
                  type="url"
                  required
                  maxLength={1024}
                  value={config.comfy.url}
                  onChange={(e) => set({ ...config, comfy: { ...config.comfy, url: e.target.value } })}
                />
              </label>
              <label className="field">
                <span>文本输出节点 ID（可选）</span>
                <input
                  maxLength={96}
                  placeholder="自动识别"
                  value={config.comfy.outputNode}
                  onChange={(e) =>
                    set({ ...config, comfy: { ...config.comfy, outputNode: e.target.value.trim() } })
                  }
                />
              </label>
            </div>
            <div className="line">
              <label htmlFor="stt-graph" className="grow">
                API Workflow JSON · ≤ 1 MB
              </label>
              <input
                hidden
                type="file"
                ref={file}
                accept=".json,application/json"
                onChange={(e) => void load(e.currentTarget)}
              />
              <button
                type="button"
                className="sub"
                disabled={clearGraph}
                onClick={() => file.current?.click()}
              >
                <FileUp />
                导入
              </button>
            </div>
            <textarea
              id="stt-graph"
              rows={7}
              disabled={clearGraph}
              spellCheck={false}
              value={workflow}
              maxLength={workflowLimit}
              placeholder={
                current.hasWorkflow && !clearGraph ? '已加密保存，留空保留' : '粘贴或导入 API 格式工作流'
              }
              onChange={(e) => edit(e.target.value)}
            />
            {current.hasWorkflow && (
              <label>
                <input
                  type="checkbox"
                  checked={clearGraph}
                  onChange={(e) => {
                    clearWorkflow(e.target.checked)
                    edit('')
                    if (e.target.checked) set({ ...config, altEnabled: false })
                  }}
                />
                清除已保存的工作流
              </label>
            )}
            <small>音频输入值填 {audioPlaceholder}。仅使用可信工作流，输出节点需返回文本。</small>
          </>
        )}
      </fieldset>
      <small>
        {api ? '录音会提交给所选 API。测试使用 1 秒静音，可能计费。' : '测试将使用 1 秒静音运行工作流。'}
      </small>
      {status && <small role="status">{status}</small>}
      <footer>
        {busy && running.current ? (
          <button
            type="button"
            className="sub"
            onClick={() => {
              cancel()
              report('已取消测试')
            }}
          >
            <X />
            取消测试
          </button>
        ) : (
          <button type="button" className="sub" disabled={busy} onClick={() => void submit(true)}>
            <Plug />
            测试连接
          </button>
        )}
        <button type="submit" className="primary" disabled={busy}>
          <Save />
          保存设置
        </button>
      </footer>
    </form>
  )
}
