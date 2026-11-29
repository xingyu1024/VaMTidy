import { AppError, ERROR_CODE } from '@vamtidy/contracts'

/**
 * 网络白名单 — 唯一的出站闸门。
 *
 * 合规边界（AGENTS.md）：不连接 vambox.top 及其私有线路、不绕过授权。
 * 1.2.2 实测端点中，仅以下两个作为公开只读源允许：
 *   - hub.virtamate.com  （VaM 官方 Hub API）
 *   - api.github.com     （自身 releases 更新检查）
 * 其余observed-only 端点（vambox.top:3000 / 159.75.111.154:3000 / localhost:3000）
 * 一律拒绝，见 docs/parity/deviations.md D-05。
 */

export const ALLOWED_HOSTS: readonly string[] = ['hub.virtamate.com', 'api.github.com']

/** 允许的 HTTP 方法（只读 + 下载所需的 GET/POST 表单）。 */
const ALLOWED_METHODS: readonly string[] = ['GET', 'HEAD', 'POST']

export function isHostAllowed(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  return ALLOWED_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))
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
      `仅允许访问：${ALLOWED_HOSTS.join(', ')}`
    )
  }
  return parsed
}
