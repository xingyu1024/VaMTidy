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

/**
 * 进程边界客户端的类型：**保留 preload 声明的返回类型**。
 *
 * 背景（性能计划 S7）：早前这里把所有方法一律降到 `Promise<unknown>`，
 * 于是 `db/repositories.ts` 只能写 4 个 `read*` helper 逐字段手工校验。
 * 现在 preload 对高频通道声明了具体返回类型（`VarPackageInfo | null`、
 * `DepParseResult` 等），这里原样透传即可；只有确实未知的（如 `store.get`）
 * 继续保持 `unknown`。
 *
 * 注意：`unknown` 的通道**仍在**运行期可能是任何形状——类型只是省掉样板，
 * 不构成校验。真正需要防御的地方（比如把外部数据写进索引）继续显式判断。
 */
type AsyncMethods<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R>
    ? (...args: A) => Promise<R>
    : T[K] extends (...args: infer A) => infer R
      ? (...args: A) => R
      : T[K]
}

export type ApiClient = {
  [K in keyof RendererApi]: RendererApi[K] extends (...args: never[]) => unknown
    ? (...args: Parameters<RendererApi[K]>) => ReturnType<RendererApi[K]>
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
        return (...args: unknown[]): unknown => {
          const ns = (window.api as unknown as Record<string, Record<string, unknown>>)[namespace]
          const fn = ns?.[method]
          if (typeof fn !== 'function') {
            return Promise.reject(
              new ApiError('unknown_method', `未声明的 API：${namespace}.${method}`)
            )
          }
          // 推送订阅（onXxx）返回取消订阅函数，不能包成 Promise。
          if (method.startsWith('on')) return (fn as (...a: unknown[]) => unknown)(...args)
          return call(() => (fn as (...a: unknown[]) => Promise<unknown>)(...args))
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
