import { providers, type Provider } from '../../shared/providers'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Gamepad2,
  Package,
  Plus,
  Settings2,
  Trash2,
  UsersRound,
  Play,
  PencilLine,
  RotateCcw,
  Save,
  House,
  MapPin,
} from 'lucide-react'
import {
  adapters,
  skies,
  weatherNames,
  type Bridge,
  type Library,
  type Skill,
  type Template,
} from '../../shared/model'
import { rooms, zones, skins } from '../game/catalog'
import { Resources, Notices } from './Resources'
import { blank } from '../../assets/home'
import { prompt } from '../../assets/text'
import { panorama } from '../game/landscape'
import { Portrait } from './Portrait'
import { McpSettings, ApiTools } from './Connections'
import { SpeechSettings } from './SpeechSettings'
import { PortraitImport } from './PortraitImport'
import { message } from '../errors'
import type { ModelChoice } from '../../shared/agents'

type Props = {
  data: Library
  change: (c: Parameters<Bridge['change']>[0]) => Promise<boolean>
  open: (c: Parameters<Bridge['open']>[0]) => Promise<boolean>
}
const nav = [
  ['开始游戏', Gamepad2],
  ['人物配置', UsersRound],
  ['资源导入', Package],
  ['设置', Settings2],
] as const
const adapterLabel = {
  dsh: 'DSH · 推荐',
  antigravity_acp: 'Antigravity ACP',
  codex: 'Codex',
  external_api: '外部 API',
}
function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{name}</span>
      {children}
    </label>
  )
}
function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id]
}
function NumberField({
  label,
  value,
  min = 1,
  max = 100,
  set,
}: {
  label: string
  value: number
  min?: number
  max?: number
  set: (v: number) => void
}) {
  return (
    <Field name={label}>
      <input
        type="number"
        required
        min={min}
        max={max}
        value={value || ''}
        onChange={(e) => set(Number(e.target.value))}
      />
    </Field>
  )
}
function Confirm({ label, run }: { label: string; run: () => void }) {
  return (
    <button
      type="button"
      className="icon danger"
      aria-label={'删除' + label}
      title="删除"
      onClick={() => {
        if (window.confirm('确定删除「' + label + '」？此操作不可撤销。')) run()
      }}
    >
      <Trash2 />
    </button>
  )
}
function NewHome({ data, open, back }: Props & { back: () => void }) {
  const [name, setName] = useState('我的小屋')
  const [members, setMembers] = useState(data.templates.slice(0, 32).map((t) => t.id))
  return (
    <form
      className="new"
      onSubmit={(e) => {
        e.preventDefault()
        open({ name, members })
      }}
    >
      <div className="section-title">
        {data.saves.length > 0 && (
          <button className="icon" type="button" aria-label="返回存档列表" onClick={back}>
            <ChevronLeft />
          </button>
        )}
        新建存档
        <span className="rule" />
      </div>
      <Field name="家园名称">
        <div className="inset">
          <House />
          <input
            aria-label="家园名称"
            required
            maxLength={32}
            placeholder="给小屋起个名字"
            value={name}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setName(e.target.value)}
          />
          <PencilLine />
        </div>
      </Field>
      <div className="field">
        <span>
          入住伙伴{' '}
          <small>
            已选 {members.length} / {data.templates.length}
          </small>
        </span>
        <div className="cards">
          {data.templates.map((t) => {
            const on = members.includes(t.id)
            return (
              <button
                key={t.id}
                type="button"
                className={'card ' + (on ? 'chosen' : '')}
                aria-pressed={on}
                disabled={!on && members.length >= 32}
                onClick={() => setMembers(toggle(members, t.id))}
              >
                <i>{on && <Check strokeWidth={4} />}</i>
                <Portrait a={t} />
                <b>{t.name}</b>
              </button>
            )
          })}
          {!data.templates.length && <small>暂无伙伴，可在人物配置中新建。</small>}
        </div>
      </div>
      <button className="primary big" disabled={!name.trim()}>
        <Play fill="currentColor" />
        创建并进入
      </button>
    </form>
  )
}
function Saves(p: Props) {
  const [creating, set] = useState(false)
  if (creating || !p.data.saves.length) return <NewHome {...p} back={() => set(false)} />
  return (
    <div className="new">
      <div className="section-title">
        我的家园
        <span className="rule" />
      </div>
      <div className="saves">
        {p.data.saves.map((s) => (
          <div className="save" key={s.id}>
            <button className="row grow" onClick={() => p.open({ id: s.id })}>
              <span className="homeicon">
                <House />
              </span>
              <span className="grow">
                <strong>{s.name}</strong>
                <small>
                  <MapPin />
                  {rooms[s.mapId]?.name ?? '原地图已停用 · 回客厅'} · {s.members.length} 位伙伴
                </small>
                <small>{new Date(s.updated).toLocaleString('zh-CN', { hour12: false })}</small>
              </span>
              <ChevronRight />
            </button>
            <Confirm label={s.name} run={() => p.change({ type: 'deleteSave', id: s.id })} />
          </div>
        ))}
      </div>
      <button className="primary big" onClick={() => set(true)}>
        <Plus />
        新建存档
      </button>
    </div>
  )
}
function Templates({ data, change }: Props) {
  const [id, select] = useState(data.templates[0]?.id ?? '')
  const t = data.templates.find((t) => t.id === id)
  return (
    <div className="columns">
      <aside>
        {data.templates.map((a) => (
          <button
            className={'person ' + (id === a.id ? 'selected' : '')}
            key={a.id}
            onClick={() => select(a.id)}
          >
            <Portrait a={a} />
            <span>
              {a.name}
              <small>{adapterLabel[a.adapter].split(' ·')[0]}</small>
            </span>
          </button>
        ))}
        <button className="sub" onClick={() => select(crypto.randomUUID())}>
          <Plus />
          新增人物
        </button>
      </aside>
      {id ? (
        <TemplateEdit
          key={id + !!t}
          data={data}
          change={change}
          initial={t ?? blank(id, data.settings.limit)}
          hasKey={!!t?.hasKey}
          existing={!!t}
          deleted={() => select(data.templates.find((v) => v.id !== id)?.id ?? '')}
        />
      ) : (
        <div className="empty">新增一位伙伴，和你一起生活。</div>
      )}
    </div>
  )
}
function TemplateEdit({
  data,
  change,
  initial,
  hasKey,
  existing,
  deleted,
}: Pick<Props, 'data' | 'change'> & {
  initial: Template
  hasKey: boolean
  existing: boolean
  deleted: () => void
}) {
  const [a, set] = useState(initial),
    [key, setKey] = useState(''),
    [clear, setClear] = useState(false)
  const edit = (p: Partial<Template>) => set({ ...a, ...p })
  const [models, refresh] = useState<ModelChoice[]>([])
  const [status, report] = useState('')
  const [portraitTicket, selectPortrait] = useState<string | null>()
  const local = a.adapter === 'antigravity_acp' || a.adapter === 'codex'
  const api = a.adapter === 'external_api'
  const changed =
    initial.adapter !== a.adapter || initial.provider !== a.provider || initial.endpoint !== a.endpoint
  const service = (patch: Partial<Template>) => {
    refresh([])
    setKey('')
    setClear(false)
    report('')
    edit({ sandbox: undefined, effort: undefined, vision: undefined, ...patch })
  }
  const chooseProvider = (provider: Provider) => {
    const { endpoint, model } = providers[provider]
    service({
      adapter: 'external_api',
      provider,
      endpoint,
      model,
      cwd: undefined,
      agentId: undefined,
      skinId:
        (provider === 'qwen' || provider === 'qwen_agent') && a.skinId === 'guest' && skins.ai_qwen
          ? 'ai_qwen'
          : a.skinId,
    })
  }
  const probe = async (op: 'test' | 'models') => {
    report('连接中…')
    try {
      if (api) {
        await window.agentWorld.probeApi(a, key, clear)
        report('模型连接成功')
        return
      }
      const { models: result, warning } = local
        ? { models: await window.agentWorld.probeNative(a, op), warning: undefined }
        : await window.agentWorld.dsh(op)
      if (op === 'models') refresh(result)
      report(
        warning ??
          (op === 'test'
            ? local
              ? '本机程序已连接'
              : '家园插件已连接'
            : '已读取 ' + result.length + ' 个模型'),
      )
    } catch (e) {
      report(message(e))
    }
  }
  return (
    <form
      className="editor"
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault()
        if (await change({ type: 'template', data: a, key, clear, portraitTicket })) {
          selectPortrait(undefined)
          setKey('')
          setClear(false)
        }
      }}
    >
      <div className="line">
        <h2>{existing ? '编辑人物' : '新增人物'}</h2>
        <span className="grow" />
        {existing && (
          <Confirm
            label={initial.name}
            run={async () => {
              if (await change({ type: 'deleteTemplate', id: a.id })) deleted()
            }}
          />
        )}
      </div>
      <div className="row">
        <div className="avatar">
          <Portrait a={a} />
        </div>
        <Field name="角色名称">
          <input required maxLength={32} value={a.name} onChange={(e) => edit({ name: e.target.value })} />
        </Field>
        <Field name="初始区域">
          <select value={a.spawn} onChange={(e) => edit({ spawn: e.target.value as Template['spawn'] })}>
            {!rooms[a.spawn] && <option value={a.spawn}>{a.spawn}（未加载，回退客厅）</option>}
            {zones.map((z) => (
              <option value={z} key={z}>
                {rooms[z].name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <PortraitImport
        id={a.id}
        stored={!!data.templates.find((t) => t.id === a.id)?.hasPortrait}
        change={selectPortrait}
      />
      <Field name="简介">
        <input
          maxLength={120}
          value={a.description}
          onChange={(e) => edit({ description: e.target.value })}
        />
      </Field>
      <div className="row">
        {Object.keys(skins).length > 0 && (
          <Field name="可用皮肤">
            <select
              value={skins[a.skinId] ? a.skinId : ''}
              onChange={(e) => edit({ skinId: e.target.value || 'guest' })}
            >
              <option value="">默认 / 手动输入</option>
              {Object.keys(skins).map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field name="皮肤 ID">
          <input
            pattern="[a-zA-Z0-9_\-]{1,64}"
            title="英文字母、数字、下划线或短横线"
            required
            maxLength={64}
            value={a.skinId}
            onChange={(e) => edit({ skinId: e.target.value })}
          />
        </Field>
        {(['hair', 'clothes', 'accent'] as const).map((k, i) => (
          <Field key={k} name={['发色', '服装', '饰品'][i]}>
            <input type="color" value={a[k]} onChange={(e) => edit({ [k]: e.target.value })} />
          </Field>
        ))}
      </div>
      <Field name="人设 · Persona">
        <textarea
          rows={3}
          maxLength={8000}
          value={a.persona}
          onChange={(e) => edit({ persona: e.target.value })}
        />
      </Field>
      {data.skills.length > 0 && (
        <div className="checks">
          挂载 Skill
          {data.skills.map((s) => (
            <label key={s.id}>
              <input
                type="checkbox"
                checked={a.skills.includes(s.id)}
                onChange={() => edit({ skills: toggle(a.skills, s.id) })}
              />
              {s.name}
              {!s.enabled && ' · 已停用'}
            </label>
          ))}
        </div>
      )}
      <h3>接入配置</h3>
      <div className="row">
        <Field name="连接类型">
          <select
            value={a.adapter}
            onChange={(e) =>
              e.target.value === 'external_api'
                ? chooseProvider('deepseek')
                : service({
                    adapter: e.target.value as Template['adapter'],
                    model: '',
                    provider: undefined,
                    agentId: undefined,
                    endpoint: '',
                    cwd: undefined,
                  })
            }
          >
            {adapters.map((k) => (
              <option key={k} value={k}>
                {adapterLabel[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field name="模型">
          {!api ? (
            <select
              value={JSON.stringify([a.provider ?? '', a.model])}
              onChange={(e) => {
                const [provider, model] = JSON.parse(e.target.value)
                edit({ provider, model })
              }}
            >
              <option value={JSON.stringify(['', ''])}>跟随宿主默认</option>
              {a.model && !models.some((m) => m.provider === a.provider && m.model === a.model) && (
                <option value={JSON.stringify([a.provider ?? '', a.model])}>{a.model}</option>
              )}
              {models.map((m) => (
                <option
                  key={JSON.stringify([m.provider, m.model])}
                  value={JSON.stringify([m.provider, m.model])}
                >
                  {m.name}
                  {m.provider ? ' · ' + m.provider : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={a.model}
              maxLength={128}
              required={!(a.provider === 'qwen_agent' && a.agentId?.trim())}
              placeholder={a.provider === 'qwen_agent' && a.agentId?.trim() ? '跟随云端 Agent' : '填写模型名'}
              onChange={(e) => {
                report('')
                edit({ model: e.target.value })
              }}
            />
          )}
        </Field>
        <NumberField label="工具调用上限" value={a.budget} set={(budget) => edit({ budget })} />
      </div>
      {changed && hasKey && !key && <small role="status">已切换服务或地址，保存将清除旧密钥。</small>}
      {!api ? (
        <>
          <div className="row">
            <button type="button" className="sub" onClick={() => probe('test')}>
              测试连接
            </button>
            <button type="button" className="sub" onClick={() => probe('models')}>
              刷新模型列表
            </button>
            <small role="status" className="dsh-feedback">
              {status}
            </small>
          </div>
          {local && (
            <>
              <Field name={a.adapter === 'codex' ? 'Codex 程序路径' : 'Antigravity 程序路径'}>
                <input
                  value={a.endpoint}
                  maxLength={512}
                  placeholder={a.adapter === 'codex' ? '自动查找 codex.exe' : '自动查找 agy.exe'}
                  onChange={(e) => {
                    report('')
                    refresh([])
                    edit({ endpoint: e.target.value, model: '', provider: undefined })
                  }}
                />
              </Field>
              <div className="row">
                <Field name="本机权限">
                  <select
                    disabled={a.sandbox === 'full'}
                    value={a.sandbox ?? (a.adapter === 'codex' ? 'read-only' : 'sandbox')}
                    onChange={(e) => edit({ sandbox: e.target.value as Template['sandbox'] })}
                  >
                    {a.sandbox === 'full' && <option value="full">完全权限 · 无需审批</option>}
                    {a.adapter === 'codex' ? (
                      <>
                        <option value="read-only">只读 · 按需审批</option>
                        <option value="workspace-write">工作区写入 · 按需审批</option>
                      </>
                    ) : (
                      <>
                        <option value="sandbox">沙箱 · 按需审批</option>
                        <option value="ask">宿主默认 · 按需审批</option>
                      </>
                    )}
                  </select>
                </Field>
                {a.adapter === 'codex' && (
                  <Field name="推理强度">
                    <select
                      value={a.effort ?? ''}
                      onChange={(e) => edit({ effort: (e.target.value || undefined) as Template['effort'] })}
                    >
                      <option value="">跟随模型</option>
                      {['low', 'medium', 'high', 'xhigh'].map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
            </>
          )}
          <label className="row">
            <input
              type="checkbox"
              checked={a.sandbox === 'full'}
              onChange={(e) => {
                if (
                  e.target.checked &&
                  !confirm(
                    '允许「' +
                      a.name +
                      '」无需审批执行本机命令、读写工作目录外的文件？自动唤醒与其他角色的消息也可能触发操作。此设置对使用该模板的所有家园生效。',
                  )
                )
                  return
                edit({ sandbox: e.target.checked ? 'full' : undefined })
              }}
            />
            完全权限 · 无需审批
          </label>
          {a.sandbox === 'full' && (
            <small role="status">
              允许自动执行游戏外操作，工作目录不限制访问范围。
              {a.adapter === 'dsh' ? 'DSH 回合结束时还原会话预设，异常退出后请检查。' : ''}
            </small>
          )}
          <Field name="工作目录">
            <input
              maxLength={1024}
              value={a.cwd ?? ''}
              onChange={(e) => edit({ cwd: e.target.value })}
              placeholder="默认使用存档内的 workspace，或填写本机已有目录"
            />
          </Field>
        </>
      ) : (
        <>
          <div className="row">
            <Field name="服务商">
              <select value={a.provider ?? ''} onChange={(e) => chooseProvider(e.target.value as Provider)}>
                <option value="" disabled>
                  请选择
                </option>
                {Object.entries(providers).map(([k, p]) => (
                  <option key={k} value={k}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field name={a.provider === 'openai_compat' ? 'Base URL' : 'API 地址'}>
              <input
                value={a.endpoint}
                readOnly={a.provider === 'deepseek'}
                required
                maxLength={512}
                onChange={(e) => service({ endpoint: e.target.value })}
                placeholder="https://…"
              />
            </Field>
          </div>
          {a.provider === 'qwen_agent' && (
            <Field name="Agent ID（可选）">
              <input
                maxLength={64}
                value={a.agentId ?? ''}
                placeholder="留空用当前模型创建；指定后由游戏接管本会话的指令和工具"
                onChange={(e) => {
                  report('')
                  edit({ agentId: e.target.value })
                }}
              />
            </Field>
          )}
          <div className="row">
            <Field name="API Key">
              <input
                type="password"
                autoComplete="new-password"
                maxLength={4096}
                placeholder={
                  hasKey && !changed && !clear
                    ? '已加密保存，留空保留'
                    : a.provider === 'openai_compat'
                      ? '可选'
                      : '由系统加密保存'
                }
                value={key}
                onChange={(e) => {
                  setKey(e.target.value)
                  setClear(false)
                  report('')
                }}
              />
            </Field>
            {hasKey && !changed && (
              <label>
                <input
                  type="checkbox"
                  checked={clear}
                  onChange={() => {
                    setClear(!clear)
                    setKey('')
                  }}
                />
                清除密钥
              </label>
            )}
            <button
              type="button"
              className="sub"
              disabled={status === '连接中…'}
              onClick={() => probe('test')}
            >
              测试连接
            </button>
          </div>
          {status && (
            <small className="dsh-feedback" role="status">
              {status}
            </small>
          )}
          <ApiTools servers={data.mcpServers} template={a} edit={edit} />
        </>
      )}
      <div className="row">
        <label>
          <input
            type="checkbox"
            checked={!!a.sensitive}
            onChange={(e) => edit({ sensitive: e.target.checked })}
          />
          环境敏感（邻域动态、伙伴闲聊与天气）
        </label>
      </div>
      <footer>
        <button className="primary">
          <Save />
          保存人物
        </button>
      </footer>
    </form>
  )
}
function Settings({ data, change }: Props) {
  const [tab, setTab] = useState(0),
    [a, set] = useState(data.settings)
  const [editing, edit] = useState<Skill>()
  const [patrol, setPatrol] = useState(
    a.patrolMinutes === undefined ? 'legacy' : a.patrolMinutes === 0 ? 'off' : 'on',
  )
  return (
    <div className="columns">
      <aside>
        {['常规设置', '系统提示词', 'Skill 编辑器', 'MCP 连接', '语音输入（STT）', '接入注意事项'].map(
          (n, i) => (
            <button key={n} className={i === tab ? 'selected' : ''} onClick={() => setTab(i)}>
              {n}
            </button>
          ),
        )}
      </aside>
      {tab === 3 ? (
        <McpSettings servers={data.mcpServers} change={change} />
      ) : tab === 4 ? (
        <SpeechSettings current={data.speech} change={change} />
      ) : tab === 5 ? (
        <Notices />
      ) : tab < 2 ? (
        <form
          className="editor"
          onSubmit={(e) => {
            e.preventDefault()
            change({ type: 'settings', data: a })
          }}
        >
          {tab === 0 ? (
            <>
              <h2>常规设置</h2>
              <Field name="默认像素倍率">
                <select value={a.zoom} onChange={(e) => set({ ...a, zoom: +e.target.value })}>
                  {[1, 2, 3].map((v) => (
                    <option key={v} value={v}>
                      {v}×
                    </option>
                  ))}
                </select>
              </Field>
              <Field name="新家园天气">
                <select
                  value={a.weather}
                  onChange={(e) => set({ ...a, weather: e.target.value as typeof a.weather })}
                >
                  {skies.map((k) => (
                    <option key={k} value={k}>
                      {weatherNames[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="row">
                <Field name="新家园天气模式">
                  <select
                    value={a.weatherMode}
                    onChange={(e) => set({ ...a, weatherMode: e.target.value as typeof a.weatherMode })}
                  >
                    <option value="auto">自动演进</option>
                    <option value="manual">手动锁定</option>
                  </select>
                </Field>
                <NumberField
                  label="演进间隔（1–60 分钟）"
                  max={60}
                  value={a.weatherMinutes}
                  set={(weatherMinutes) => set({ ...a, weatherMinutes })}
                />
              </div>
              <NumberField
                label="自动保存间隔（2–300 秒）"
                min={2}
                max={300}
                value={a.interval}
                set={(interval) => set({ ...a, interval })}
              />
              <label>
                <input
                  type="checkbox"
                  checked={a.idleChoreography}
                  onChange={(e) => set({ ...a, idleChoreography: e.target.checked })}
                />{' '}
                待机生活托管
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={a.guard}
                  onChange={(e) => set({ ...a, guard: e.target.checked })}
                />{' '}
                防互聊循环
              </label>
              <div className="row">
                <NumberField
                  label="唤醒冷却（1–3600 秒）"
                  max={3600}
                  value={a.cooldown}
                  set={(cooldown) => set({ ...a, cooldown })}
                />
                {a.guard ? (
                  <NumberField
                    label="互聊上限（1–100 轮）"
                    value={a.limit}
                    set={(limit) => set({ ...a, limit })}
                  />
                ) : (
                  <small>保留 100 轮硬上限</small>
                )}
              </div>
              <div className="row">
                <NumberField
                  label="熔断恢复（1–120 分钟）"
                  max={120}
                  value={a.fuseMinutes}
                  set={(fuseMinutes) => set({ ...a, fuseMinutes })}
                />
                <Field name="定时巡检">
                  <select
                    value={patrol}
                    onChange={(e) => {
                      setPatrol(e.target.value)
                      set({
                        ...a,
                        patrolMinutes:
                          e.target.value === 'legacy' ? undefined : e.target.value === 'on' ? 10 : 0,
                      })
                    }}
                  >
                    {data.settings.patrolMinutes === undefined && (
                      <option value="legacy">沿用各角色旧设置</option>
                    )}
                    <option value="off">关闭</option>
                    <option value="on">开启</option>
                  </select>
                </Field>
                {patrol === 'on' && a.patrolMinutes !== undefined && (
                  <NumberField
                    label="间隔（2–120 分钟）"
                    min={2}
                    max={120}
                    value={a.patrolMinutes}
                    set={(patrolMinutes) => set({ ...a, patrolMinutes })}
                  />
                )}
              </div>
              <h3>未读容量</h3>
              <div className="row">
                <NumberField
                  label="信箱事件（1–100 条）"
                  value={a.mailboxCapacity}
                  set={(mailboxCapacity) => set({ ...a, mailboxCapacity })}
                />
                <NumberField
                  label="可见消息（1–100 条）"
                  value={a.messageCapacity}
                  set={(messageCapacity) => set({ ...a, messageCapacity })}
                />
              </div>
              <small>超出容量时略过最旧的未读，历史保留。专注自动投递每类最多取最新 15 条。</small>
              <h3>专注模式</h3>
              <div className="row">
                <NumberField
                  label="检查间隔（2–30 秒）"
                  min={2}
                  max={30}
                  value={a.focusInterval}
                  set={(focusInterval) => set({ ...a, focusInterval })}
                />
                <NumberField
                  label="最长时长（1–120 分）"
                  max={120}
                  value={a.focusMinutes}
                  set={(focusMinutes) => set({ ...a, focusMinutes })}
                />
                <NumberField
                  label="保活心跳（15–120 秒）"
                  min={15}
                  max={120}
                  value={a.focusHeartbeat}
                  set={(focusHeartbeat) => set({ ...a, focusHeartbeat })}
                />
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={a.focusContacts}
                  onChange={(e) => set({ ...a, focusContacts: e.target.checked })}
                />{' '}
                被拍、被牵手或收到礼物时打断专注等待
              </label>
              <h3>等待与监听</h3>
              <label title="勾选后，普通回合和专注模式都改用显式等待，下次唤醒生效">
                <input
                  type="checkbox"
                  checked={!a.autoWait}
                  onChange={(e) => set({ ...a, autoWait: !e.target.checked })}
                />{' '}
                禁用自动等待
              </label>
              <div className="row">
                <NumberField
                  label="默认等待（秒）"
                  max={a.listenMax || 300}
                  value={a.listenDefault}
                  set={(listenDefault) => set({ ...a, listenDefault })}
                />
                <NumberField
                  label="单次上限（1–300 秒）"
                  max={300}
                  value={a.listenMax}
                  set={(listenMax) => set({ ...a, listenMax })}
                />
                <NumberField
                  label="每轮上限（1–100 次）"
                  value={a.listenLimit}
                  set={(listenLimit) => set({ ...a, listenLimit })}
                />
              </div>
              {a.listenDefault > a.listenMax && (
                <small role="alert">默认等待时间需小于或等于单次上限。</small>
              )}
              <small>普通回合的自动等待与主动监听共用时长和次数，只有主动监听另计工具调用。</small>
            </>
          ) : (
            <>
              <div className="line">
                <h2>系统提示词</h2>
                <button className="sub" type="button" onClick={() => set({ ...a, prompt })}>
                  <RotateCcw />
                  恢复默认
                </button>
              </div>
              <textarea
                aria-label="系统提示词"
                required
                maxLength={16000}
                className="grow"
                rows={12}
                value={a.prompt}
                onChange={(e) => set({ ...a, prompt: e.target.value })}
              />
            </>
          )}
          <footer>
            <button className="primary">
              <Save />
              保存设置
            </button>
          </footer>
        </form>
      ) : editing ? (
        <form
          className="editor"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await change({ type: 'skill', data: editing })) edit(undefined)
          }}
        >
          <h2>编辑 Skill</h2>
          <Field name="名称">
            <input
              required
              maxLength={32}
              value={editing.name}
              onChange={(e) => edit({ ...editing, name: e.target.value })}
            />
          </Field>
          <Field name="说明">
            <input
              maxLength={120}
              value={editing.description}
              onChange={(e) => edit({ ...editing, description: e.target.value })}
            />
          </Field>
          <Field name="正文 · Markdown">
            <textarea
              required
              maxLength={16000}
              rows={10}
              value={editing.body}
              onChange={(e) => edit({ ...editing, body: e.target.value })}
            />
          </Field>
          <label>
            <input
              type="checkbox"
              checked={editing.enabled}
              onChange={() => edit({ ...editing, enabled: !editing.enabled })}
            />
            启用 Skill
          </label>
          <footer>
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
            <button className="primary">保存 Skill</button>
          </footer>
        </form>
      ) : (
        <div className="editor">
          <div className="line">
            <h2>Skill 编辑器</h2>
            <button
              className="sub"
              onClick={() =>
                edit({ id: crypto.randomUUID(), name: '', description: '', enabled: true, body: '' })
              }
            >
              <Plus />
              新建
            </button>
          </div>
          {data.skills.map((s) => (
            <div className="save" key={s.id}>
              <button className="grow row" onClick={() => edit(s)}>
                <BookOpen />
                <span>
                  {s.name}
                  <small>{s.description}</small>
                </span>
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={s.enabled}
                  onChange={() => change({ type: 'skill', data: { ...s, enabled: !s.enabled } })}
                />
                启用
              </label>
              <Confirm label={s.name} run={() => change({ type: 'deleteSkill', id: s.id })} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
export function Home(props: Props & { manage: (op: Parameters<Bridge['mods']>[0]) => Promise<boolean> }) {
  const [tab, setTab] = useState(0)
  const [saved, setSaved] = useState('')
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(''), saved === '已保存' ? 1700 : 4500)
    return () => clearTimeout(timer)
  }, [saved])
  const bg = useMemo(panorama, [])
  const change: Props['change'] = async (c) => {
    const ok = await props.change(c)
    if (ok) {
      const previous = c.type === 'template' && props.data.templates.find((t) => t.id === c.data.id)
      setSaved(
        c.type === 'template' && previous && previous.skinId !== c.data.skinId
          ? '已保存。已有存档可在角色观测器中换肤或同步模板外观。'
          : '已保存',
      )
    }
    return ok
  }
  return (
    <main className="home">
      <img className="sky" src={bg} alt="" />
      <div className={'shelf ' + (tab ? 'wide' : '')}>
        {!tab && (
          <header className="brand">
            <h1>星屿小屋</h1>
            <div>
              <i />
              AGENT WORLD
              <i />
            </div>
          </header>
        )}
        <section className="paper">
          <nav>
            {nav.map(([title, Icon], i) => (
              <button key={title} className={tab === i ? 'current' : ''} onClick={() => setTab(i)}>
                <Icon />
                {title}
              </button>
            ))}
          </nav>
          {tab === 0 ? (
            <Saves {...props} />
          ) : tab === 1 ? (
            <Templates {...props} change={change} />
          ) : tab === 2 ? (
            <Resources data={props.data} manage={props.manage} />
          ) : (
            <Settings {...props} change={change} />
          )}
        </section>
      </div>
      {saved && (
        <div role="status" className="toast">
          {saved}
        </div>
      )}
      <small className="version">v0.1.0</small>
    </main>
  )
}
