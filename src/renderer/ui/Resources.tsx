import { useState } from 'react'
import { FolderOpen, Archive, RefreshCcw, Package, Trash2, BookOpen } from 'lucide-react'
import { worldToolsVersion, type Library, type Bridge } from '../../shared/model'
import type { ModAction } from '../../shared/mods'
import { message } from '../errors'
import './resources.css'

export function Resources({
  data,
  manage,
}: {
  data: Library
  manage: (action: ModAction) => Promise<boolean>
}) {
  const [working, set] = useState(false)
  async function run(op: ModAction) {
    if (working) return
    set(true)
    try {
      await manage(op)
    } finally {
      set(false)
    }
  }
  return (
    <div className="resources">
      <div className="line">
        <h2>
          扩展资源包{' '}
          <small>
            已启用 {data.mods.filter((m) => m.enabled && !m.error).length} / {data.mods.length}
          </small>
        </h2>
        <button disabled={working} className="sub" onClick={() => run({ op: 'open' })}>
          <FolderOpen />
          打开目录
        </button>
        <button disabled={working} className="sub" onClick={() => run({ op: 'reload' })}>
          <RefreshCcw />
          重新加载
        </button>
      </div>
      <div className="row">
        <button disabled={working} className="primary" onClick={() => run({ op: 'folder' })}>
          <FolderOpen />
          导入文件夹
        </button>
        <button disabled={working} className="primary" onClick={() => run({ op: 'zip' })}>
          <Archive />
          导入 ZIP
        </button>
        <small role="status">{working ? '正在处理…' : '新包自动启用，同名包确认后更新。'}</small>
      </div>
      {!data.mods.length && (
        <div className="mod-empty">
          <Package />
          <h3>星糖家园已内置</h3>
          <p>可额外导入皮肤、家具或新地图。</p>
        </div>
      )}
      {data.mods.map(({ manifest: m, id, enabled, warnings, error }) => (
        <article key={id}>
          <div className="line">
            <b>{m?.name ?? id}</b>
            <small className="grow">{m && 'v' + m.version + ' · ' + m.author}</small>
            <button
              className="sub"
              disabled={working || (!!error && !enabled)}
              onClick={() => run({ op: enabled ? 'disable' : 'enable', id })}
            >
              {enabled ? '停用' : '启用'}
            </button>
            <button
              className="icon danger"
              disabled={working}
              aria-label={'删除 ' + id}
              onClick={() => {
                if (
                  confirm(
                    '删除已安装的「' +
                      (m?.name ?? id) +
                      '」及其目录内全部文件？原始导入源保留。缺失区域的住户将返回客厅。',
                  )
                )
                  void run({ op: 'delete', id })
              }}
            >
              <Trash2 />
            </button>
          </div>
          {m && (
            <>
              <div className="mod-tags">
                <b>{error ? '加载失败' : enabled ? '已启用' : '已停用'}</b> · {m.license} · 地图{' '}
                {m.maps.length} · 补丁 {m.mapPatches.length} · 家具 {m.objects.length}
                {m.items.length > 0 && <> · 道具表 {m.items.length}</>} · 皮肤 {m.skins.length}
              </div>
              {m.description && <p>{m.description}</p>}
              {id === 'chibi_star_cabin' && (
                <p className="mod-note">星糖家园已内置，停用外部包可恢复内置版本。</p>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {warnings.map((w, i) => (
            <p className="mod-note" key={i}>
              {w}
            </p>
          ))}
        </article>
      ))}
    </div>
  )
}
const notes = [
  [
    '外部 API · 工具范围',
    '默认仅开放 world_*。勾选的 MCP 可由模型直接调用，权限取决于服务本身。切换服务或地址需重新填写 API Key。',
  ],
  [
    '千问 · 对话记忆',
    'Responses 使用同一地址下的 conversations 和 responses；Agents API 复用托管会话。云端上下文有保留限制，重要信息请写入游戏记忆。DeepSeek 按回合重组摘要。',
  ],
  [
    '千问 · Agents API',
    '使用北京地域的千问 AI 平台密钥。可指定已有 Agent ID，模型留空则继承云端模型。游戏仅在本次会话覆盖指令与工具，不修改云端 Agent 配置。',
  ],
  [
    'MCP 与读图',
    '在「MCP 连接」添加可信服务，再到人物配置中勾选。识图默认关闭，按模型能力选原生视觉，或指定已挂载的识图 MCP。',
  ],
  [
    'Codex · 会话被占用',
    'App Server 与 ChatGPT 客户端共享线程时只允许一个写入者。请等待客户端空闲，或在观测器点「新建会话」保留游戏记忆另开线程。',
  ],
  [
    'DSH · 插件版本 ' + worldToolsVersion,
    '使用同一 Windows 用户和 DSH_HOME，在 Desktop profile 覆盖安装 dsh-agent-world-bridge ' +
      worldToolsVersion +
      ' 并重启。0.9.0 和 0.9.1 仍可上线，沿用手动监听；0.9.0 查询主线任务需升级。',
  ],
]
export function Notices() {
  const [error, set] = useState('')
  const docs: [Parameters<Bridge['document']>[0], string][] = [
    ['protocol', 'Agent 协议与工具规范'],
    ['dsh', 'DSH 安装说明'],
    ['manual', 'Agent 连接手册'],
  ]
  return (
    <div className="editor resource-info">
      <h2>接入注意事项</h2>
      {notes.map(([title, text]) => (
        <article key={title}>
          <b>{title}</b>
          <p>{text}</p>
        </article>
      ))}
      <div className="row">
        {docs.map(([id, label]) => (
          <button
            key={id}
            className="sub"
            onClick={() => window.agentWorld.document(id).catch((e) => set(message(e)))}
          >
            <BookOpen />
            {label}
          </button>
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
