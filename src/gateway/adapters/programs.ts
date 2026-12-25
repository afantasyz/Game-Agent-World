import { spawn } from 'node:child_process'
import { isAbsolute, basename, join, delimiter } from 'node:path'
import { realpathSync, statSync, readdirSync } from 'node:fs'
import type { Template } from '../../shared/model'
import { localDirectory } from '../workspace'

export function program(t: Template) {
  if (t.adapter !== 'antigravity_acp' && t.adapter !== 'codex') throw Error('未知本机接入')
  const codex = t.adapter === 'codex',
    name = (codex ? 'codex' : 'agy') + (process.platform === 'win32' ? '.exe' : '')
  function valid(p: string) {
    if (!isAbsolute(p) || /^[/\\]{2}/.test(p) || basename(p).toLowerCase() !== name) return
    try {
      const resolved = realpathSync.native(p)
      if (
        !/^[/\\]{2}/.test(resolved) &&
        statSync(resolved).isFile() &&
        basename(resolved).toLowerCase() === name
      )
        return resolved
    } catch {}
  }
  if (t.endpoint) {
    const file = valid(t.endpoint)
    if (!file) throw Error('请指定本机 ' + name + ' 的完整路径')
    return file
  }
  const dirs: string[] = []
  if (process.env.LOCALAPPDATA) {
    const bin = join(process.env.LOCALAPPDATA, codex ? 'OpenAI/Codex/bin' : 'agy/bin')
    dirs.push(bin)
    if (codex)
      try {
        dirs.push(
          ...readdirSync(bin, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => join(bin, e.name))
            .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs),
        )
      } catch {}
  }
  dirs.push(...(process.env.PATH ?? '').split(delimiter).map((s) => s.replace(/^"|"$/g, '')))
  for (const dir of dirs)
    if (isAbsolute(dir)) {
      const file = valid(join(dir, name))
      if (file) return file
    }
  throw Error('找不到 ' + name + '，请在人物配置指定本机程序路径')
}
export function launch(t: Template, args: string[], cwd: string) {
  return spawn(program(t), args, { cwd: localDirectory(cwd), shell: false, windowsHide: true, stdio: 'pipe' })
}
export type Launch = typeof launch

// Local scheduling budget for the built-in CLI bridges, not a promise from
// the host. Custom launchers can supply their own budget (0 = explicit waits).
export const nativeToolBudgetMs = 60_000
