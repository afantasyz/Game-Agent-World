import type { Database } from 'sql.js'
import {
  audioWorkflow,
  defaultSpeech,
  loopback,
  speechConfig,
  speechDraft,
  type SpeechDraft,
  type SpeechConfig,
  type SpeechView,
} from '../shared/speech'
import { rows } from './sql'

export const speechTable = `CREATE TABLE IF NOT EXISTS speech_settings (
  id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL, api_key BLOB, workflow BLOB, qwen_key BLOB
)`

export type SpeechConnection =
  | (SpeechConfig['api'] & { engine: 'api'; key: string })
  | (SpeechConfig['qwen'] & { engine: 'qwen'; key: string })
  | (SpeechConfig['comfy'] & { engine: 'comfy'; workflow: string })

// The app menu sees public settings and presence flags only. Keep even a
// locally imported workflow private: custom nodes can contain credentials.
export class SpeechDirectory {
  constructor(
    private db: () => Database,
    private encrypt: (value: string) => Uint8Array,
    private decrypt?: (b: Uint8Array) => string,
  ) {}

  private stored() {
    const r = rows(this.db(), 'SELECT * FROM speech_settings WHERE id=1')[0]
    const config: SpeechConfig = r
      ? speechConfig.parse(JSON.parse(String(r.config)))
      : structuredClone(defaultSpeech)
    return {
      config,
      key: r?.api_key instanceof Uint8Array ? r.api_key : null,
      qwenKey: r?.qwen_key instanceof Uint8Array ? r.qwen_key : null,
      workflow: r?.workflow instanceof Uint8Array ? r.workflow : null,
    }
  }
  view(): SpeechView {
    // Library refreshes and Chromium permission checks need no secret blobs.
    const row = rows(
      this.db(),
      'SELECT config, api_key IS NOT NULL AS hasKey, qwen_key IS NOT NULL AS hasQwenKey, workflow IS NOT NULL AS hasWorkflow FROM speech_settings WHERE id=1',
    )[0]
    const config = row ? speechConfig.parse(JSON.parse(String(row.config))) : structuredClone(defaultSpeech)
    const hasKey = !!row?.hasKey,
      hasWorkflow = !!row?.hasWorkflow
    const hasQwenKey = !!row?.hasQwenKey
    const ready =
      config.engine === 'comfy'
        ? hasWorkflow
        : (config.engine === 'api' ? hasKey : hasQwenKey) || loopback(new URL(config[config.engine].url))
    return { ...config, hasKey, hasQwenKey, hasWorkflow, ready }
  }
  private reveal(cipher: Uint8Array | null) {
    if (!cipher) return ''
    try {
      if (!this.decrypt) throw Error()
      return this.decrypt(cipher)
    } catch {
      throw Error('语音配置解密失败，请重新填写密钥或导入工作流')
    }
  }
  private protect(value: string | null | undefined, previous: Uint8Array | null) {
    if (value === undefined) return previous
    if (value === null) return null
    try {
      const bytes = this.encrypt(value)
      if (!bytes.length) throw Error()
      return bytes
    } catch {
      throw Error('系统加密服务不可用，语音配置未保存')
    }
  }
  private prepare(input?: SpeechDraft) {
    const old = this.stored()
    const draft = input ? speechDraft.safeParse(input) : undefined
    if (draft && !draft.success) throw Error('请检查语音引擎、服务地址和参数')
    const { config, key, workflow }: SpeechDraft = draft?.data ?? { config: old.config }
    for (const engine of ['api', 'qwen'] as const) {
      const saved = engine === 'api' ? old.key : old.qwenKey
      if (
        saved &&
        old.config[engine].url !== config[engine].url &&
        (key === undefined || config.engine !== engine)
      )
        throw Error('语音接口地址已变化，请重填或清除原密钥')
    }
    return { old, config, key, workflow }
  }
  resolve(input?: SpeechDraft): SpeechConnection {
    const { old, config, key, workflow } = this.prepare(input)
    if (config.engine !== 'comfy') {
      const remote = config[config.engine]
      const token =
        key === undefined ? this.reveal(config.engine === 'api' ? old.key : old.qwenKey) : key || ''
      if (!token && !loopback(new URL(remote.url))) throw Error('请先填写语音 API Key')
      return { engine: config.engine, ...remote, key: token }
    }
    const raw = workflow === undefined ? this.reveal(old.workflow) : workflow || ''
    if (!raw) throw Error('请先导入或粘贴语音工作流')
    return { engine: 'comfy', ...config.comfy, workflow: raw }
  }
  save(input: SpeechDraft) {
    const { old, config, key, workflow } = this.prepare(input)
    if (typeof workflow === 'string') audioWorkflow(workflow, config.comfy.outputNode, 'test.wav')
    else if (workflow === undefined && old.workflow && config.engine === 'comfy')
      audioWorkflow(this.reveal(old.workflow), config.comfy.outputNode, 'test.wav')
    if (config.altEnabled) this.resolve(input)
    this.db().run(
      'INSERT OR REPLACE INTO speech_settings(id,config,api_key,workflow,qwen_key) VALUES(1,?,?,?,?)',
      [
        JSON.stringify(config),
        this.protect(config.engine === 'api' ? key : undefined, old.key),
        this.protect(workflow, old.workflow),
        this.protect(config.engine === 'qwen' ? key : undefined, old.qwenKey),
      ],
    )
  }
}
