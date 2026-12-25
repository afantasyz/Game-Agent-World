import { useState } from 'react'
import { ChevronLeft, Plug, Plus, Save, Trash2 } from 'lucide-react'
import type { Bridge, Template } from '../../shared/model'
import {
  executable,
  mcpDraft,
  type McpConfig,
  type McpDraft,
  type McpListing,
  type McpSecrets,
} from '../../shared/mcp'
import { message } from '../errors'

type Props = {
  servers: McpListing[]
  change: (value: Parameters<Bridge['change']>[0]) => Promise<boolean>
}

function keyValues(raw: string) {
  const pairs: Record<string, string> = Object.create(null)
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const i = line.indexOf('=')
    const key = line.slice(0, i).trim()
    if (i < 1 || !key || Object.hasOwn(pairs, key)) throw Error('请按每行一个 名称=值 填写，名称不可重复')
    pairs[key] = line.slice(i + 1)
  }
  return pairs
}

const endpoint = (c: McpConfig) => (c.transport === 'stdio' ? c.command : c.url)

function Editor({ servers, change, initial, close }: Props & { initial?: McpListing; close: () => void }) {
  const [id, setId] = useState(initial?.id ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [enabled, enable] = useState(initial?.enabled ?? true)
  const [transport, select] = useState<McpConfig['transport']>(initial?.transport ?? 'stdio')
  const [address, setAddress] = useState(initial ? endpoint(initial) : '')
  const [secretMode, setMode] = useState(initial?.hasSecrets ? 'keep' : 'replace')
  const [params, setParams] = useState('')
  const [variables, setVariables] = useState('')
  const [vision, setVision] = useState(!!initial?.vision)
  const [tool, setTool] = useState(initial?.vision?.tool ?? '')
  const [field, setField] = useState(initial?.vision?.field ?? 'image')
  const [promptField, setPrompt] = useState(initial?.vision?.promptField ?? '')
  const [base64, setBase64] = useState(initial?.vision?.format === 'base64')
  const [busy, setBusy] = useState(false)
  const [status, report] = useState('')
  const [tools, list] = useState<string[]>([])
  const local = transport === 'stdio'
  function invalidate() {
    list([])
    report('')
  }
  function updateParams(value: string) {
    invalidate()
    setParams(value)
  }
  function draft(probe: boolean): McpDraft {
    if (!initial && servers.some((s) => s.id === id)) throw Error('此服务 ID 已存在')
    if (local && !executable.safeParse(address.trim()).success)
      throw Error('程序只填命令名或本机绝对路径，参数请另填，每行一项')
    if (
      initial &&
      secretMode === 'keep' &&
      (endpoint(initial) !== address.trim() || initial.transport !== transport)
    )
      throw Error('地址或命令已改变，请替换或清空加密参数')
    let secrets: McpSecrets | undefined
    if (secretMode !== 'keep') secrets = {}
    if (secrets && secretMode === 'replace') {
      if (local) {
        if (params) secrets.args = params.split(/\r?\n/).filter((l) => l !== '')
        if (variables.trim()) secrets.env = keyValues(variables)
      } else {
        if (params.trim()) secrets.token = params.trim()
        if (variables.trim()) secrets.headers = keyValues(variables)
      }
    }
    const config = {
      id,
      name,
      enabled,
      ...(local
        ? { transport: 'stdio', command: address.trim() }
        : { transport: 'http', url: address.trim() }),
      // Discovery supplies the original names for the vision dropdown. It
      // needs only the connection, not a completed mapping or sample image.
      ...(vision && !probe
        ? {
            vision: {
              tool: tool.trim(),
              field: field.trim(),
              format: base64 ? 'base64' : 'data_uri',
              promptField: promptField.trim() || undefined,
            },
          }
        : {}),
    }
    const parsed = mcpDraft.safeParse({ config, secrets })
    if (!parsed.success) throw Error('请检查 ID、命令或地址、加密参数和识图字段')
    return parsed.data
  }
  async function submit(test: boolean) {
    setBusy(true)
    report('')
    try {
      const data = draft(test)
      if (test) {
        const names = await window.agentWorld.probeMcp(data)
        list(names)
        report(
          '连接成功 · ' +
            names.length +
            ' 个工具' +
            (vision && tool.trim() && !names.includes(tool.trim()) ? ' · 未找到指定识图工具' : ''),
        )
      } else if (await change({ type: 'mcp', data })) close()
    } catch (error) {
      report(message(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="editor mcp-editor"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void submit(false)
      }}
    >
      <div className="line">
        <button className="icon" type="button" aria-label="返回 MCP 连接" onClick={close}>
          <ChevronLeft />
        </button>
        <h2 className="grow">{initial ? '编辑连接' : '新增连接'}</h2>
        <label>
          <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
          启用
        </label>
      </div>
      <div className="row">
        <label className="field">
          <span>名称</span>
          <input required value={name} maxLength={48} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>服务 ID</span>
          <input
            required
            readOnly={!!initial}
            value={id}
            maxLength={24}
            placeholder="字母、数字或短横线"
            onChange={(e) => setId(e.target.value)}
          />
        </label>
      </div>
      <label className="field">
        <span>传输方式</span>
        <select
          value={transport}
          onChange={(e) => {
            select(e.target.value as McpConfig['transport'])
            setParams('')
            setVariables('')
            setAddress('')
            setMode('replace')
            invalidate()
          }}
        >
          <option value="stdio">Stdio · 本机命令</option>
          <option value="http">Streamable HTTP</option>
        </select>
      </label>
      <label className="field">
        <span>{local ? '可执行程序' : '服务地址'}</span>
        <input
          required
          maxLength={local ? 4096 : 1024}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value)
            invalidate()
          }}
          placeholder={local ? 'node、npx 或程序完整路径，参数另填' : 'https://example.com/mcp'}
        />
      </label>
      <small>
        {local
          ? '测试和挂载会启动本机程序，仅使用信任的来源。'
          : '仅 HTTPS 或本机 HTTP。凭据请填在加密参数中。'}
      </small>
      {initial?.hasSecrets && (
        <label className="field">
          <span>加密参数</span>
          <select
            value={secretMode}
            onChange={(e) => {
              setMode(e.target.value)
              setParams('')
              setVariables('')
              invalidate()
            }}
          >
            <option value="keep">保留已保存的参数</option>
            <option value="replace">全部替换</option>
            <option value="clear">清空</option>
          </select>
        </label>
      )}
      {secretMode === 'replace' && (
        <>
          <label className="field">
            <span>{local ? '启动参数 · 每行一项' : 'Bearer Token'}</span>
            {local ? (
              <textarea
                rows={3}
                spellCheck={false}
                placeholder="脚本绝对路径或参数"
                maxLength={65536}
                value={params}
                onChange={(e) => updateParams(e.target.value)}
              />
            ) : (
              <input
                type="password"
                autoComplete="new-password"
                maxLength={4096}
                value={params}
                onChange={(e) => updateParams(e.target.value)}
              />
            )}
          </label>
          <label className="field">
            <span>{local ? '环境变量' : '自定义 Header'} · 每行一个 名称=值</span>
            <textarea
              rows={3}
              spellCheck={false}
              maxLength={65536}
              value={variables}
              onChange={(e) => {
                setVariables(e.target.value)
                invalidate()
              }}
            />
          </label>
        </>
      )}
      <label>
        <input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
        用于识图
      </label>
      {vision && (
        <>
          <div className="row">
            <label className="field">
              <span>识图工具名</span>
              <input
                list="mcp-tools"
                required
                value={tool}
                maxLength={128}
                placeholder="测试连接后可选"
                onChange={(e) => setTool(e.target.value)}
              />
              <datalist id="mcp-tools">
                {tools.map((t) => (
                  <option value={t} key={t} />
                ))}
              </datalist>
            </label>
            <label className="field">
              <span>图片格式</span>
              <select
                value={base64 ? 'base64' : 'data_uri'}
                onChange={(e) => setBase64(e.target.value === 'base64')}
              >
                <option value="data_uri">Data URI</option>
                <option value="base64">Base64</option>
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>图片参数名</span>
              <input required value={field} maxLength={64} onChange={(e) => setField(e.target.value)} />
            </label>
            <label className="field">
              <span>提示词参数名（可选）</span>
              <input value={promptField} maxLength={64} onChange={(e) => setPrompt(e.target.value)} />
            </label>
          </div>
        </>
      )}
      {status && <small role="status">{status}</small>}
      {!!tools.length && (
        <details>
          <summary>工具清单</summary>
          <small>{tools.join('、')}</small>
        </details>
      )}
      <footer>
        <button type="button" className="sub" disabled={busy} onClick={() => submit(true)}>
          <Plug />
          测试连接
        </button>
        <button type="submit" className="primary" disabled={busy}>
          <Save />
          保存连接
        </button>
      </footer>
    </form>
  )
}

export function McpSettings(props: Props) {
  const [editing, edit] = useState<string>()
  if (editing !== undefined)
    return (
      <Editor
        {...props}
        initial={props.servers.find((s) => s.id === editing)}
        close={() => edit(undefined)}
      />
    )
  return (
    <div className="editor">
      <div className="line">
        <h2>MCP 连接</h2>
        <button className="sub" onClick={() => edit('')}>
          <Plus />
          添加
        </button>
      </div>
      {!props.servers.length && <small>添加连接后，可在外部 API 人物配置中勾选。</small>}
      {props.servers.map((s) => (
        <div className="save" key={s.id}>
          <button className="grow row" onClick={() => edit(s.id)}>
            <Plug />
            <span>
              {s.name}
              <small>
                {s.transport === 'stdio' ? 'Stdio' : 'Streamable HTTP'} · {s.id}
                {s.vision ? ' · 识图' : ''}
              </small>
            </span>
          </button>
          <label>
            <input
              type="checkbox"
              checked={s.enabled}
              onChange={(e) => props.change({ type: 'enableMcp', id: s.id, enabled: e.target.checked })}
            />
            启用
          </label>
          <button
            type="button"
            className="icon danger"
            aria-label={'删除' + s.name}
            onClick={() => {
              if (window.confirm('删除「' + s.name + '」和加密参数？将同时解除所有角色的挂载。'))
                void props.change({ type: 'deleteMcp', id: s.id })
            }}
          >
            <Trash2 />
          </button>
        </div>
      ))}
    </div>
  )
}

export function ApiTools({
  servers,
  template,
  edit,
}: Pick<Props, 'servers'> & { template: Template; edit: (patch: Partial<Template>) => void }) {
  const ids = template.mcpServers ?? []
  const enabled = servers.filter((s) => s.enabled)
  const vision = enabled.filter((s) => ids.includes(s.id) && s.vision)
  return (
    <>
      {!!enabled.length && (
        <>
          <h3>MCP 连接</h3>
          <div className="checks">
            {enabled.map((s) => {
              const checked = ids.includes(s.id)
              return (
                <label key={s.id} title={s.id}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && ids.length >= 16}
                    onChange={() => {
                      edit({
                        mcpServers: checked ? ids.filter((id) => id !== s.id) : [...ids, s.id],
                        ...(checked && template.vision === 'mcp:' + s.id ? { vision: undefined } : {}),
                      })
                    }}
                  />
                  {s.name}
                </label>
              )
            })}
          </div>
        </>
      )}
      <label className="field">
        <span>识图方式</span>
        <select value={template.vision ?? ''} onChange={(e) => edit({ vision: e.target.value || undefined })}>
          <option value="">关闭</option>
          <option value="native">模型原生视觉</option>
          {vision.map((s) => (
            <option key={s.id} value={'mcp:' + s.id}>
              {s.name} · MCP
            </option>
          ))}
          {template.vision?.startsWith('mcp:') && !vision.some((s) => template.vision === 'mcp:' + s.id) && (
            <option value={template.vision} disabled>
              已选识图服务不可用
            </option>
          )}
        </select>
      </label>
      {template.vision && <small>读图时，图片会发送给所选的模型或识图服务。</small>}
    </>
  )
}
