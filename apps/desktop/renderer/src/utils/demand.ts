/**
 * 按需启动页的纯逻辑：相对时间、自动规则合并、转移校验。
 *
 * 抽出来是为了单测能覆盖「规则命中」「缺失引用清理」这类会静默改数据库的
 * 判断——页面只负责把结果写回仓储。
 */

export interface RelativeTimeLabels {
  justNow: string
  minutesAgo: string
  hoursAgo: string
  daysAgo: string
}

/** 创建时间（原版详情抽屉 `YYYY-MM-DD HH:mm:ss`）。 */
export function formatCreatedAt(ms: number): string {
  const d = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 方案行的相对时间（原版「刚刚 / N 分钟前 / N 小时前 / N 天前」）。 */
export function formatRelativeTime(
  createdAt: number,
  now: number,
  labels: RelativeTimeLabels
): string {
  const diff = Math.max(0, now - createdAt)
  const minute = 60_000
  if (diff < minute) return labels.justNow
  if (diff < 60 * minute) return labels.minutesAgo.replace('{n}', String(Math.floor(diff / minute)))
  if (diff < 24 * 60 * minute) {
    return labels.hoursAgo.replace('{n}', String(Math.floor(diff / (60 * minute))))
  }
  return labels.daysAgo.replace('{n}', String(Math.floor(diff / (24 * 60 * minute))))
}

/**
 * 把规则命中的包并入方案（原版「自动执行」= 按规则扫描新 Var 包并更新方案）。
 * 保留人工添加的包；只追加未见过的名字。
 */
export function mergeRuleMatches(
  existing: readonly string[],
  matched: readonly string[]
): string[] {
  const out = [...existing]
  const seen = new Set(existing)
  for (const name of matched) {
    if (seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/**
 * 清理失效引用：方案里在库内找不到的显式 VAR 名与不存在的预设/文件夹路径。
 *
 * 只动确定的失效项：解析失败不等于失效，调用方只传「已确认不在磁盘上」的集合。
 */
export interface PlanReferences {
  varNames: string[]
  presetPaths: string[]
  folderPaths: string[]
}

export function pruneMissingReferences(
  refs: PlanReferences,
  missing: {
    varNames?: readonly string[]
    presetPaths?: readonly string[]
    folderPaths?: readonly string[]
  }
): { next: PlanReferences; removed: number } {
  const dropVars = new Set((missing.varNames ?? []).map((name) => name.toLowerCase()))
  const dropPresets = new Set((missing.presetPaths ?? []).map((path) => path.toLowerCase()))
  const dropFolders = new Set((missing.folderPaths ?? []).map((path) => path.toLowerCase()))
  const varNames = refs.varNames.filter((name) => !dropVars.has(name.toLowerCase()))
  const presetPaths = refs.presetPaths.filter((path) => !dropPresets.has(path.toLowerCase()))
  const folderPaths = refs.folderPaths.filter((path) => !dropFolders.has(path.toLowerCase()))
  return {
    next: { varNames, presetPaths, folderPaths },
    removed:
      refs.varNames.length -
      varNames.length +
      (refs.presetPaths.length - presetPaths.length) +
      (refs.folderPaths.length - folderPaths.length)
  }
}

/**
 * 转移校验：`AddonPackages` 必须已腾空（只允许本仓管理的三个链接目录），
 * 且用户指出的原内容目录必须存在。
 *
 * 返回 `reason` 供 UI 给出与原版一致的步骤提示；不做任何写操作。
 */
export function validateTransfer(input: {
  addonEntries: readonly { name: string; isDirectory: boolean }[]
  managedDirs: readonly string[]
  sourcePath: string
  sourceExists: boolean
}): { ok: boolean; reason?: 'notEmpty' | 'noSource' } {
  const managed = new Set(input.managedDirs.map((name) => name.toLowerCase()))
  const leftovers = input.addonEntries.filter(
    (entry) => entry.isDirectory && !managed.has(entry.name.toLowerCase())
  )
  const files = input.addonEntries.filter((entry) => !entry.isDirectory)
  if (leftovers.length > 0 || files.length > 0) return { ok: false, reason: 'notEmpty' }
  if (!input.sourcePath.trim() || !input.sourceExists) return { ok: false, reason: 'noSource' }
  return { ok: true }
}
