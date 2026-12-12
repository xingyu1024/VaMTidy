import { AppError, ERROR_CODE } from '@vamtidy/contracts'

/**
 * 网络白名单 — 唯一的出站闸门。
 *
 * 合规边界（AGENTS.md）：不连接 vambox.top 及其私有线路、不绕过授权。
 * 1.2.2 实测端点中，仅以下公开只读源允许：
 *   - hub.virtamate.com  （VaM 官方 Hub API / 下载入口）
 *   - api.github.com     （自身 releases 更新检查）
 *   - github.com         （release 页面，仅用于「去下载」外链）
 *   - rsc.cdn77.org      （Hub 下载 303 跳转后的 CDN 附件主机）
 * 其余 observed-only 端点（vambox.top:3000 / 159.75.111.154:3000 / localhost:3000）
 * 一律拒绝，见 docs/parity/deviations.md D-05。
 *
 * ## 运行时追加的白名单（LLM 自建端点，alignment-plan B4）
 *
 * 内置清单是**代码常量**，任何时候都不变。LLM 是用户自填端点，不可能预设域名，
 * 所以另开一层**运行时白名单**：用户在设置里显式填写的 host 才会进入，
 * 进程重启即失效（从配置重新装载）。
 *
 * 这一层的三条约束不能放宽：
 * 1. **只能由用户显式配置触发**——不存在「代码里偷偷加一条」的路径；
 * 2. **方法仍限 GET/HEAD/POST**；
 * 3. **协议**：内置主机必须 https；运行时主机**允许 http**，因为本地/内网自建
 *    服务（`http://127.0.0.1:11434` 这类 Ollama / LM Studio 默认端点）没有
 *    证书可用。这不是安全妥协——那是用户自己的机器，且协议只影响这一条连接。
 */

/** 内置主机：代码常量，不可运行时修改。 */
export const ALLOWED_HOSTS: readonly string[] = [
  'hub.virtamate.com',
  'api.github.com',
  'github.com',
  'rsc.cdn77.org'
]

/** 允许的 HTTP 方法（只读 + 下载所需的 GET/POST 表单）。 */
const ALLOWED_METHODS: readonly string[] = ['GET', 'HEAD', 'POST']

/**
 * 运行时追加的主机（用户自建 LLM 端点）。
 *
 * 存放的是**规范化后的 hostname**（不含端口、不含路径），便于与
 * `URL.hostname` 直接比较。
 */
const runtimeHosts = new Set<string>()

/** 内置主机的协议要求；运行时主机允许 http。 */
function hostAllowedByBuiltin(hostname: string): boolean {
  return ALLOWED_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`))
}

/**
 * 把用户配置的端点登记进运行时白名单。
 *
 * @returns 登记成功返回规范化 host，URL 非法返回 null（调用方负责提示）。
 */
export function registerRuntimeHost(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  runtimeHosts.add(parsed.hostname)
  return parsed.hostname
}

/** 清空运行时白名单（配置变更 / 退出时调用）。 */
export function clearRuntimeHosts(): void {
  runtimeHosts.clear()
}

/** 当前运行时白名单快照（诊断与测试用）。 */
export function runtimeHostList(): string[] {
  return [...runtimeHosts].sort()
}

export function isHostAllowed(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (hostAllowedByBuiltin(parsed.hostname)) return parsed.protocol === 'https:'
  if (runtimeHosts.has(parsed.hostname)) {
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  }
  return false
}

export function assertHostAllowed(url: string, method = 'GET'): URL {
  if (!ALLOWED_METHODS.includes(method.toUpperCase())) {
    throw new AppError(ERROR_CODE.hostNotAllowed, `不允许的请求方法：${method}`)
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new AppError(ERROR_CODE.invalidArgument, `无效的 URL：${url}`)
  }
  if (!isHostAllowed(url)) {
    throw new AppError(
      ERROR_CODE.hostNotAllowed,
      `目标主机不在白名单：${parsed.hostname}`,
      `内置允许：${ALLOWED_HOSTS.join(', ')}；LLM 端点需在设置中显式填写后才会放行`
    )
  }
  return parsed
}
