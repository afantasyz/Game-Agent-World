import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from '../shared/model'
function listen<T>(channel: string, fn: (data: T) => void) {
  const handler = (_: unknown, value: T) => fn(value)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.off(channel, handler)
  }
}
const api: Bridge = {
  probeSpeech: (id, data) => ipcRenderer.invoke('speech:probe', { id, data }),
  transcribe: (id, wav) => ipcRenderer.invoke('speech:transcribe', { id, wav }),
  cancelSpeech: (id) => ipcRenderer.invoke('speech:cancel', id),
  probeMcp: (input) => ipcRenderer.invoke('app:mcp-test', input),
  portrait: (input) => ipcRenderer.invoke('app:portrait', input),
  approve: (input) => ipcRenderer.invoke('agent:approve', input),
  probeNative: (data, op) => ipcRenderer.invoke('agent:native', { data, op }),
  probeApi: (data, key, clear) => ipcRenderer.invoke('agent:api', { type: 'template', data, key, clear }),
  dsh: (op) => ipcRenderer.invoke('agent:dsh', op),
  control: (action) => ipcRenderer.invoke('agent:control', action),
  inspect: (id, encyclopedia) => ipcRenderer.invoke('agent:inspect', { id, encyclopedia }),
  onShot: (fn) =>
    listen<import('../shared/agents').Shot>('world:shot', async (request) => {
      try {
        ipcRenderer.send('world:shot-result', request.id, await fn(request))
      } catch {
        ipcRenderer.send('world:shot-result', request.id)
      }
    }),
  mods: (data) => ipcRenderer.invoke('app:mods', data),
  document: (id) => ipcRenderer.invoke('app:document', id),
  library: () => ipcRenderer.invoke('app:library'),
  toggleFullscreen: () => ipcRenderer.invoke('app:fullscreen'),
  change: (c) => ipcRenderer.invoke('app:change', c),
  open: (data) => ipcRenderer.invoke('app:open', data),
  leave: () => ipcRenderer.invoke('app:leave'),
  command: (c) => ipcRenderer.invoke('world:command', c),
  studio: (c) => ipcRenderer.invoke('world:studio', c),
  logs: (q) => ipcRenderer.invoke('logs:query', q),
  tasks: () => ipcRenderer.invoke('world:tasks'),
  subscribe: (fn) => listen('world:snapshot', fn),
  onMessages: (fn) => listen('world:messages', fn),
  onError: (fn) => listen('world:error', fn),
}
contextBridge.exposeInMainWorld('agentWorld', api)
