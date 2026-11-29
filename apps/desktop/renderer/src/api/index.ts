import type { RendererApi } from '../../../preload'

/**
 * 渲染层唯一的进程边界出口。
 *
 * 规则（不变量 2）：只有本目录可以访问 window.api / window.electron，
 * 页面与组件一律从这里导入，便于测试时替换。
 *
 * 返回类型：preload 的方法经 ipcRenderer.invoke 返回 Promise<unknown>，
 * 这里统一按调用方给的泛型收窄；调用点用 `as` 或显式泛型指定期望形状。
 */

/** 窄化后的 API：所有方法返回 Promise<unknown>，由调用处断言具体类型。 */
type AsyncMethods<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => unknown ? (...args: A) => Promise<unknown> : T[K]
}

export type ApiClient = {
  [K in keyof RendererApi]: RendererApi[K] extends (...args: never[]) => unknown
    ? (...args: Parameters<RendererApi[K]>) => Promise<unknown>
    : AsyncMethods<RendererApi[K]>
}

declare global {
  interface Window {
    api: RendererApi
  }
}

export class ApiError extends Error {
  readonly code: string
  readonly hint?: string

  constructor(code: string, message: string, hint?: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    if (hint !== undefined) this.hint = hint
  }
}

async function call(fn: () => Promise<unknown>): Promise<unknown> {
  const result = (await fn()) as
    | { ok: true; data: unknown }
    | { ok: false; error: { code: string; message: string; hint?: string } }
  if (typeof result === 'object' && result !== null && 'ok' in result) {
    if (result.ok) return result.data
    throw new ApiError(result.error.code, result.error.message, result.error.hint)
  }
  return result
}

function makeNamespace(namespace: string): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get(_t, method: string) {
        return (...args: unknown[]): Promise<unknown> => {
          const ns = (window.api as unknown as Record<string, Record<string, unknown>>)[namespace]
          if (!ns || typeof ns[method] !== 'function') {
            return Promise.reject(new ApiError('unknown_method', `未声明的 API：${namespace}.${method}`))
          }
          return call(() => (ns[method] as (...a: unknown[]) => Promise<unknown>)(...args))
        }
      }
    }
  )
}

const cache = new Map<string, Record<string, unknown>>()

/** 进程边界客户端。用法：await api.app.versions() as AppVersions */
export const api: ApiClient = new Proxy({} as ApiClient, {
  get(_target, namespace: string) {
    let ns = cache.get(namespace)
    if (!ns) {
      ns = makeNamespace(namespace)
      cache.set(namespace, ns)
    }
    return ns
  }
})
