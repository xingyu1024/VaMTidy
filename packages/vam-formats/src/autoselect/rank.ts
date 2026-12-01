/**
 * 自动选择：每组重复文件里挑一个保留（alignment-plan A5）。
 *
 * **纯函数**，零 IO：输入是已经算好的组与信号，输出是每组要保留的路径。
 * 决策顺序按 `capability-design.md` §4.2（用户已确认「可解释性优先」）：
 *
 * ```
 * 1. conflict 组且未允许处理 → 整组跳过
 * 2. 裁剪：有 saveMatched → 只留它们；否则有「不在删除目录」(deletePriority===65535)
 *    → 只留它们；裁剪为空则用全组
 * 3. 容量：largest / smallest / none
 * 4. 兜底：size 相同或 none → pathSortRank 最小
 * ```
 *
 * 为什么先裁剪再比容量：若把两者写成同级打分，`largest` 会挑出「体积最大但
 * 在待删目录里」的文件，与用户「别留待删目录里的」直觉相反。
 *
 * **绝不返回待删列表**：删除只由渲染层既有清理流程执行，本模块不碰文件系统。
 */

/** 一个候选（组内互相重复的一份文件）。 */
export interface AutoSelectCandidate {
  /** 绝对路径 */
  path: string
  size: number
  /** 命中某个「保存目录」 */
  saveMatched: boolean
  /** 在删除目录列表中的序号；不在列表 = 65535 */
  deletePriority: number
  /** 全部候选路径（跨组）去重排序后的名次，越小越前 */
  pathSortRank: number
}

export interface AutoSelectGroup {
  /** 组类型；`conflict` 表示两侧都改过 */
  type: string
  candidates: AutoSelectCandidate[]
}

export type SizePreference = 'none' | 'largest' | 'smallest'

export interface AutoSelectOptions {
  sizePreference: SizePreference
  /** 是否处理 `conflict` 组 */
  includeConflict: boolean
}

/** 不在任何删除目录里的候选的 `deletePriority`。 */
export const DELETE_PRIORITY_NONE = 65535

/** 上限（与原版同量级）：组数 10,000 / 总项数 100,000。 */
export const MAX_AUTO_SELECT_GROUPS = 10_000
export const MAX_AUTO_SELECT_ITEMS = 100_000

/**
 * 计算每组保留哪一份。
 *
 * 返回的路径**保证**都在该组输入里（越界的候选在入口被过滤掉，
 * 这是 `§4.3` 那条「返回前校验每个路径都在输入集合内」的实现）。
 */
export function rankAutoSelect(
  groups: readonly AutoSelectGroup[],
  options: AutoSelectOptions
): string[] {
  const out: string[] = []
  for (const group of groups.slice(0, MAX_AUTO_SELECT_GROUPS)) {
    if (group.type === 'conflict' && !options.includeConflict) continue
    const candidates = group.candidates.slice(0, MAX_AUTO_SELECT_ITEMS)
    if (candidates.length === 0) continue

    const trimmed = trimCandidates(candidates)
    const winner = pickByPreference(trimmed, options.sizePreference)
    if (winner) out.push(winner.path)
  }
  return out
}

/** 步骤 2：先按「保存目录 → 非待删目录」裁剪，裁剪为空则保留全组。 */
function trimCandidates(candidates: AutoSelectCandidate[]): AutoSelectCandidate[] {
  const saved = candidates.filter((candidate) => candidate.saveMatched)
  if (saved.length > 0) return saved
  const kept = candidates.filter((candidate) => candidate.deletePriority === DELETE_PRIORITY_NONE)
  return kept.length > 0 ? kept : candidates
}

/** 步骤 3–5：容量偏好 → pathSortRank 兜底。 */
function pickByPreference(
  candidates: AutoSelectCandidate[],
  preference: SizePreference
): AutoSelectCandidate | null {
  const byRank = (a: AutoSelectCandidate, b: AutoSelectCandidate): number =>
    a.pathSortRank - b.pathSortRank

  if (preference === 'largest') {
    return [...candidates].sort((a, b) => b.size - a.size || byRank(a, b))[0] ?? null
  }
  if (preference === 'smallest') {
    return [...candidates].sort((a, b) => a.size - b.size || byRank(a, b))[0] ?? null
  }
  return [...candidates].sort(byRank)[0] ?? null
}

/**
 * 给全部候选路径生成稳定的 `pathSortRank`（字典序名次，从 0 开始）。
 *
 * 调用方必须先跑这一遍再调 `rankAutoSelect`；否则 `pathSortRank` 缺失或
 * 重复时会让「兜底」退化成「按输入顺序」，同一批量两次结果可能不同。
 */
export function assignPathSortRanks(paths: readonly string[]): Map<string, number> {
  const unique = [...new Set(paths)]
  unique.sort((a, b) => a.localeCompare(b))
  const ranks = new Map<string, number>()
  unique.forEach((path, index) => ranks.set(path, index))
  return ranks
}
