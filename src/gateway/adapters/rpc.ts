import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { worldToolsVersion } from '../../shared/constants'

// Only the local JSON-RPC boundary is untyped. Never include raw stderr, arguments or server errors in logs.
export type Params = Record<string, any>
type Pending = { method: string; resolve: (value: any) => void; reject: (e: Error) => void }
export class RpcError extends Error {
  constructor(
    method: string,
    readonly code: number,
    message: string,
  ) {
    super(
      /active writer|already.*(?:in use|locked)|writer conflict/i.test(message)
        ? '会话已被其他客户端占用，请稍后重试或新建会话恢复记忆'
        : method + ' 请求失败（' + code + '），请检查客户端版本、登录和模型配置',
    )
  }
}
export const clientInfo = { name: 'agent_world', title: '星屿小屋', version: worldToolsVersion }
export class Rpc {
  private next = 1
  private pending = new Map<number, Pending>()
  private failure?: Error
  private finished = false
  private resolveExit!: () => void
  private exited = new Promise<void>((r) => {
    this.resolveExit = r
  })
  private onFailure?: (error: Error) => void
  requestHandler?: (method: string, params: Params, requestId: number | string) => Promise<unknown>
  notification?: (method: string, params: Params) => void
  interrupt?: () => void
  constructor(
    private child: ChildProcessWithoutNullStreams,
    private signal: AbortSignal,
  ) {
    child.stderr.on('error', () => {}).resume()
    child.stdout.on('error', () => this.fail(Error('本机程序输出已关闭')))
    child.stdout.once('end', () => this.fail(Error('本机程序输出已关闭')))
    child.once('error', () => this.fail(Error('本机程序启动失败')))
    child.stdin.on('error', () => this.fail(Error('本机程序输入已关闭')))
    child.once('close', () => {
      this.resolveExit()
      this.fail(Error('本机程序已退出'))
    })
    createInterface({ input: child.stdout })
      .on('error', () => this.fail(Error('读取本机消息失败')))
      .on('line', (line) => {
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (!msg || typeof msg !== 'object') return
        if (typeof msg.method === 'string') {
          if (this.failure || this.finished) return
          if (msg.id === undefined) {
            try {
              this.notification?.(msg.method, msg.params ?? {})
            } catch {
              this.fail(Error('本机通知格式异常'))
            }
          } else void this.answer(msg.id, msg.method, msg.params ?? {})
          return
        }
        const item = this.pending.get(msg.id)
        if (!item) return
        if (msg.error)
          item.reject(new RpcError(item.method, Number(msg.error.code), String(msg.error.message)))
        else item.resolve(msg.result)
      })
    signal.addEventListener('abort', this.abort, { once: true })
    if (signal.aborted) this.abort()
  }
  private abort = () => {
    this.interrupt?.()
    this.fail(new DOMException('回合已取消', 'AbortError'))
  }
  private fail(error: Error) {
    if (this.failure) return
    this.failure = error
    for (const p of this.pending.values()) p.reject(error)
    this.onFailure?.(error)
  }
  private async answer(id: number | string, method: string, params: Params) {
    try {
      if (!this.requestHandler) throw Error()
      const result = await this.requestHandler(method, params, id)
      if (result === undefined) throw Error()
      this.send({ id, result })
    } catch {
      this.send({ id, error: { code: -32601, message: 'Request declined or unsupported' } })
    }
  }
  private send(payload: Params) {
    if (!this.finished && this.child.stdin.writable)
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')
  }
  notify(method: string, params: Params = {}, request = false) {
    this.send({ method, params, ...(request ? { id: this.next++ } : {}) })
  }
  request(method: string, params: Params = {}, timeout = 30000): Promise<any> {
    if (this.failure) return Promise.reject(this.failure)
    const id = this.next++
    return new Promise((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer)
        this.pending.delete(id)
      }
      const timer =
        timeout === 0
          ? undefined
          : setTimeout(() => {
              clear()
              reject(Error(method + ' 请求超时'))
            }, timeout)
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clear()
          resolve(value)
        },
        reject: (e) => {
          clear()
          reject(e)
        },
      })
      this.send({ id, method, params })
    })
  }
  // A Codex turn ends via notification, not the turn/start response.
  until<T>(done: Promise<T>): Promise<T> {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      this.onFailure = reject
      done.then(resolve, reject)
    })
  }
  async close() {
    this.signal.removeEventListener('abort', this.abort)
    this.finished = true
    this.child.stdin.end()
    const timer = setTimeout(() => {
      if (this.child.exitCode === null) this.child.kill()
      this.resolveExit()
    }, 2500)
    try {
      await this.exited
    } finally {
      clearTimeout(timer)
    }
  }
}
