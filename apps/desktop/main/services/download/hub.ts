import { AppError, ERROR_CODE, type HubPackageInfo } from '@vamtidy/contracts'
import { assertHostAllowed } from '../../net/whitelist'

/**
 * Hub 包信息查询 —— 对齐 1.2.2 `getPackageInfo`。
 *
 * 原版把包名数组用逗号连接，POST 到 `citizenx/api.php`：
 * `{ source: 'VaM', action: 'findPackages', packages: '<a,b,c>' }`。
 * 响应按包名索引；查不到的包补一条全 `"null"` 的占位（原版同样如此），
 * 让调用方能区分「没有下载地址」与「请求失败」。
 *
 * 网络失败返回 `null`（原版行为），由渲染层提示；参数错误抛 AppError。
 */

export const HUB_API_URL = 'https://hub.virtamate.com/citizenx/api.php'
export const HUB_LOOKUP_LIMIT = 500

const NULL_INFO: HubPackageInfo = {
  filename: 'null',
  file_size: 'null',
  licenseType: 'null',
  package_id: 'null',
  resource_id: 'null',
  username: 'null',
  downloadUrl: 'null'
}

/** Hub 返回值的字段可能缺失；统一收敛成字符串，避免界面拿到 undefined。 */
function normalizeInfo(value: unknown): HubPackageInfo {
  if (!value || typeof value !== 'object') return { ...NULL_INFO }
  const raw = value as Record<string, unknown>
  const field = (key: keyof HubPackageInfo): string =>
    typeof raw[key] === 'string'
      ? (raw[key] as string)
      : typeof raw[key] === 'number'
        ? String(raw[key])
        : 'null'
  return {
    filename: field('filename'),
    file_size: field('file_size'),
    licenseType: field('licenseType'),
    package_id: field('package_id'),
    resource_id: field('resource_id'),
    username: field('username'),
    downloadUrl: field('downloadUrl')
  }
}

export async function fetchHubPackages(
  packageNames: readonly string[],
  fetchImpl: typeof fetch = fetch
): Promise<HubPackageInfo[] | null> {
  const names = [...new Set(packageNames.map((name) => String(name).trim()).filter(Boolean))]
  if (names.length === 0) return []
  if (names.length > HUB_LOOKUP_LIMIT) {
    throw new AppError(
      ERROR_CODE.invalidArgument,
      `一次最多查询 ${HUB_LOOKUP_LIMIT} 个包`,
      '请分批查询，避免 Hub 请求过大'
    )
  }
  assertHostAllowed(HUB_API_URL, 'POST')

  let response: Response
  try {
    response = await fetchImpl(HUB_API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: 'VaM',
        action: 'findPackages',
        packages: names.join(',')
      }),
      signal: AbortSignal.timeout(15_000)
    })
  } catch {
    return null
  }
  if (!response.ok) return null

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    return null
  }
  let packages: unknown
  if (payload && typeof payload === 'object' && 'packages' in payload) {
    packages = payload.packages
  }
  const lookup: Record<string, unknown> =
    packages && typeof packages === 'object' ? (packages as Record<string, unknown>) : {}
  return names.map((name) => normalizeInfo(lookup[name]))
}
