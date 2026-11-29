import type { VarPackageId } from '@vamtidy/contracts'

/**
 * VaM VAR 包命名规则：`Creator.PackageName.Version[.latest].var`
 *
 * 边界（以 VaM 实际文件为准）：
 * - 作者名与包名本身可能含点号，只有倒数两段有固定含义；
 * - 版本必须是整数（VaM 用整数递增，不支持 1.2 形态）；
 * - 扩展名大小写不敏感（历史文件有 .VAR）。
 */

const VAR_EXT = /\.var$/i

export function parseVarFileName(input: string): VarPackageId | null {
  const normalized = input.replace(/\\/g, '/').replace(/\/+$/, '')
  const fileName = normalized.slice(normalized.lastIndexOf('/') + 1)
  if (!VAR_EXT.test(fileName)) return null

  const stem = fileName.slice(0, -4)
  const parts = stem.split('.')
  if (parts.length < 3) return null

  // 末尾可能带 latest 标记
  let isLatest = false
  if (parts.length >= 4 && parts[parts.length - 1].toLowerCase() === 'latest') {
    isLatest = true
    parts.pop()
  }
  if (parts.length < 3) return null

  const version = parts[parts.length - 1]
  if (!/^\d+$/.test(version)) return null

  const creator = parts[0]
  const packageName = parts.slice(1, -1).join('.')
  if (!creator || !packageName) return null

  return { creator, packageName, version, isLatest }
}

export function formatVarFileName(id: VarPackageId): string {
  const base = `${id.creator}.${id.packageName}.${id.version}`
  return `${id.isLatest ? `${base}.latest` : base}.var`
}

/** VaM 版本号是整数；用 BigInt 比较以容纳极端值而不溢出。 */
export function compareVarVersion(a: string, b: string): number {
  const left = BigInt(a)
  const right = BigInt(b)
  return left < right ? -1 : left > right ? 1 : 0
}
