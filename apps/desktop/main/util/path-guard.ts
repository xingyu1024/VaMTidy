import { isAbsolute, normalize, relative, resolve } from 'node:path'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'

/**
 * 路径守卫 — 所有写操作前必须过这里。
 *
 * 规则（不变量 4）：路径判定一律 normalize + relative，禁止字符串前缀比较，
 * 否则 `C:\VaM` 会错误匹配 `C:\VaM2`。
 */

/** 判断 child 是否位于 parent 内（含 parent 自身）。 */
export function isInside(parent: string, child: string): boolean {
  const p = normalize(resolve(parent))
  const c = normalize(resolve(child))
  if (p === c) return true
  const rel = relative(p, c)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 要求 child 在 parent 内，否则抛 pathOutsideRoot。 */
export function assertInside(parent: string, child: string, what = 'path'): string {
  if (!isInside(parent, child)) {
    throw new AppError(
      ERROR_CODE.pathOutsideRoot,
      `${what} 不在允许的目录内：${child}`,
      '请确认操作目标位于所选 VaM 库根目录之下'
    )
  }
  return normalize(resolve(child))
}

/**
 * 多库根守卫：child 必须落在任一 root 内。
 * 用于用户同时挂载多个 VaM 安装的场景。
 */
export function assertInsideAny(roots: readonly string[], child: string, what = 'path'): string {
  if (roots.length === 0) {
    throw new AppError(
      ERROR_CODE.invalidArgument,
      '尚未设置 VaM 库根目录',
      '请先在「设置」中选择 VaM 安装目录'
    )
  }
  for (const root of roots) {
    if (isInside(root, child)) return normalize(resolve(child))
  }
  throw new AppError(ERROR_CODE.pathOutsideRoot, `${what} 不在任何已配置的库根内：${child}`)
}

/** Windows 下路径大小写不敏感，用于去重与比较。 */
export function pathKey(input: string): string {
  const normalized = normalize(resolve(input))
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b)
}
