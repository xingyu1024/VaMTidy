import type { VarPackageId } from '@vamtidy/contracts'
import { parseVarFileName } from '../var-name'

/**
 * AddonPackages 自动分类（alignment-plan 之外的 K-1/K-2，设计见
 * docs/parity/addonpackages-auto-classify.md）。
 *
 * 纯函数、零 I/O：
 * 1. `collectSignals` 从包内条目路径计数（meta.json 的 type 实测 0 命中，
 *    contentList 只有顶层词，条目路径是唯一可靠信号）；
 * 2. `classifySignals` 按实测优先级给分类与置信度，拿不准就返回低置信度，
 *    由默认阈值 0.8 拦下；
 * 3. `planClassification` 只生成移动方案，不落盘、不改文件。
 *
 * 之所以放在 vam-formats：渲染层（K-4）与未来主进程执行（K-5）共用同一套
 * 判定，避免两处规则漂移。
 */

export type ClassifyCategory =
  | 'clothing'
  | 'hair'
  | 'assets'
  | 'plugins'
  | 'appearance'
  | 'sounds'
  | 'morphs'
  | 'scenes'

export type ClassifyLayout = 'categoryFirst' | 'authorFirst'

export type ClassifySkipReason =
  | 'scene'
  | 'unsorted'
  | 'low-confidence'
  | 'unparsable'
  | 'already-sorted'
  | 'unreadable'

export interface ClassifySignals {
  /** `Custom/Clothing/**` 下的 `.vam` */
  clothItem: number
  /** `Custom/Hair/**` 下的 `.vam` */
  hairItem: number
  /** 任意位置 `.vmi` / `.vmb` */
  morphFile: number
  /** `Custom/Atom/Person/Morphs/**` */
  morphUnderMorphs: number
  /** `Custom/Atom/Person/{Appearance,Skin}/**` 下的 `.vap` */
  appearPreset: number
  /** `Saves/Scene/**` + `Saves/Person/**` + `Custom/SubScene/**` */
  scene: number
  /** `Custom/Assets/**` + 任意 `.assetbundle` */
  asset: number
  /** `Custom/{Sounds,Audio}/**` */
  sound: number
  /** `Custom/Scripts/**` 下的 `.cs` / `.dll` */
  script: number
}

export interface ClassifyVerdict {
  category: ClassifyCategory | null
  /** 0–1；低于调用方阈值时留在原地 */
  confidence: number
}

export interface ClassifyInput {
  filePath: string
  sizeBytes: number
  signals: ClassifySignals
  /** 中央目录读取失败：直接进不移动区，不猜 */
  unreadable?: boolean
}

export interface ClassifyPlanOptions {
  /** AddonPackages 根绝对路径 */
  addonRoot: string
  layout: ClassifyLayout
  /** 默认 0.8；低于阈值的包留在原地 */
  minConfidence?: number
}

export interface ClassifyPlanMove {
  filePath: string
  from: string
  to: string
  category: ClassifyCategory
  confidence: number
  sizeBytes: number
  /** `author` = 分类不变，只修正作者目录名（Q6） */
  reason: 'category' | 'author'
}

export interface ClassifyPlanSkip {
  filePath: string
  sizeBytes: number
  reason: ClassifySkipReason
  category: ClassifyCategory | null
  confidence: number
}

export interface ClassifyCategorySummary {
  category: ClassifyCategory
  count: number
  sizeBytes: number
  /** 实测精确率（§2.4，用于页面提示；不是单个包的置信度） */
  precision: number
}

export interface ClassifyPlan {
  layout: ClassifyLayout
  addonRoot: string
  minConfidence: number
  moves: ClassifyPlanMove[]
  skipped: ClassifyPlanSkip[]
  categories: ClassifyCategorySummary[]
  totalMoveBytes: number
  totalKeepBytes: number
}

/** 目录名与设计 §1 一致（大小写固定，Windows 下不敏感但显示统一）。 */
export const CLASSIFY_CATEGORY_DIRS: Readonly<Record<ClassifyCategory, string>> = {
  clothing: 'Clothing',
  hair: 'Hair',
  assets: 'Assets',
  plugins: 'Plugins',
  appearance: 'Appearance',
  sounds: 'Sounds',
  morphs: 'Morphs',
  scenes: 'Scenes'
}

/** §2.4 对拍人工标注的实测精确率，仅供 UI 展示。 */
export const CLASSIFY_CATEGORY_PRECISION: Readonly<Record<ClassifyCategory, number>> = {
  clothing: 0.948,
  assets: 0.899,
  plugins: 0.898,
  hair: 0.829,
  appearance: 0.78,
  morphs: 1,
  sounds: 1,
  scenes: 0
}

const ZERO_SIGNALS: ClassifySignals = {
  clothItem: 0,
  hairItem: 0,
  morphFile: 0,
  morphUnderMorphs: 0,
  appearPreset: 0,
  scene: 0,
  asset: 0,
  sound: 0,
  script: 0
}

function normalizedPath(input: string): string {
  return input.replace(/\\/g, '/').toLowerCase()
}

function under(path: string, prefix: string): boolean {
  return path.startsWith(prefix)
}

/**
 * 从中央目录条目路径计数信号。输入顺序无关，路径大小写/分隔符都归一。
 */
export function collectSignals(paths: readonly string[]): ClassifySignals {
  const signals: ClassifySignals = { ...ZERO_SIGNALS }
  for (const raw of paths) {
    const path = normalizedPath(raw)
    if (under(path, 'custom/clothing/') && path.endsWith('.vam')) signals.clothItem++
    if (under(path, 'custom/hair/') && path.endsWith('.vam')) signals.hairItem++
    if (path.endsWith('.vmi') || path.endsWith('.vmb')) signals.morphFile++
    if (path.includes('custom/atom/person/morphs/')) signals.morphUnderMorphs++
    if (
      (under(path, 'custom/atom/person/appearance/') ||
        under(path, 'custom/atom/person/skin/')) &&
      path.endsWith('.vap')
    ) {
      signals.appearPreset++
    }
    if (
      (under(path, 'saves/scene/') && path.endsWith('.json')) ||
      under(path, 'saves/person/') ||
      under(path, 'custom/subscene/')
    ) {
      signals.scene++
    }
    if (under(path, 'custom/assets/') || path.endsWith('.assetbundle')) signals.asset++
    if (under(path, 'custom/sounds/') || under(path, 'custom/audio/')) signals.sound++
    if (
      under(path, 'custom/scripts/') &&
      (path.endsWith('.cs') || path.endsWith('.dll'))
    ) {
      signals.script++
    }
  }
  return signals
}

/**
 * 实测优先级（§2.3）：命中即停。场景包常同时含变形/脚本/音效，
 * 所以它排最后且只有 0.70，默认阈值下不会移动。
 */
export function classifySignals(signals: ClassifySignals): ClassifyVerdict {
  const morph = signals.morphFile + signals.morphUnderMorphs
  if (signals.clothItem > 0) {
    return { category: 'clothing', confidence: signals.clothItem >= 2 ? 1 : 0.85 }
  }
  if (signals.hairItem > 0) {
    return { category: 'hair', confidence: signals.hairItem >= 2 ? 1 : 0.85 }
  }
  if (signals.asset > signals.scene * 2) {
    return { category: 'assets', confidence: signals.asset >= 3 ? 1 : 0.9 }
  }
  if (
    signals.script > 0 &&
    signals.scene === 0 &&
    signals.sound === 0 &&
    signals.asset === 0
  ) {
    return { category: 'plugins', confidence: 0.9 }
  }
  if (signals.appearPreset > 0 && signals.scene === 0) {
    return { category: 'appearance', confidence: 0.9 }
  }
  if (signals.sound > 0 && signals.scene === 0 && morph === 0) {
    return { category: 'sounds', confidence: 0.9 }
  }
  if (morph > 0 && signals.scene === 0 && signals.sound === 0) {
    return { category: 'morphs', confidence: 0.85 }
  }
  if (signals.scene > 0) {
    return { category: 'scenes', confidence: 0.7 }
  }
  // 剩余组合（例如同时有场景的低置信残留）：给对应类但压在阈值之下。
  if (signals.script > 0) return { category: 'plugins', confidence: 0.8 }
  if (signals.appearPreset > 0) return { category: 'appearance', confidence: 0.8 }
  if (signals.sound > 0) return { category: 'sounds', confidence: 0.7 }
  if (morph > 0) return { category: 'morphs', confidence: 0.6 }
  return { category: null, confidence: 0 }
}

/** Windows 目录名净化：非法字符/控制字符 → `_`，去尾部点与空格，空回退 `_`。 */
export function sanitizePathSegment(input: string): string {
  const cleaned = [...input]
    .map((char) => (char.charCodeAt(0) < 0x20 || '<>:"/\\|?*'.includes(char) ? '_' : char))
    .join('')
    .replace(/[. ]+$/g, '')
    .trim()
  return cleaned || '_'
}

function canonical(input: string): string {
  return input.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
}

function fileNameOf(input: string): string {
  return input.replace(/\\/g, '/').split('/').pop() ?? input
}

function joinPath(root: string, ...parts: string[]): string {
  return [root.replace(/\\/g, '/').replace(/\/+$/, ''), ...parts].join('/')
}

function sortedRelativeSegments(
  filePath: string,
  addonRoot: string,
  layout: ClassifyLayout,
  categoryDir: string
): boolean {
  const root = canonical(addonRoot)
  const path = canonical(filePath)
  if (!path.startsWith(`${root}/`)) return false
  const segments = path.slice(root.length + 1).split('/')
  if (segments.length < 3) return false
  // categoryFirst: <Category>/<Author>/<file>
  // authorFirst:   <Author>/<Category>/<file>
  return layout === 'categoryFirst'
    ? segments[segments.length - 3] === categoryDir.toLowerCase()
    : segments[segments.length - 2] === categoryDir.toLowerCase()
}

/**
 * 生成只读移动方案（K-2）。作者取自文件名（parseVarFileName），
 * 不信任现有目录名——实测 157 个目录与 creator 不一致。
 */
export function planClassification(
  inputs: readonly ClassifyInput[],
  options: ClassifyPlanOptions
): ClassifyPlan {
  const minConfidence = Math.min(1, Math.max(0, options.minConfidence ?? 0.8))
  const moves: ClassifyPlanMove[] = []
  const skipped: ClassifyPlanSkip[] = []

  for (const input of inputs) {
    const filePath = input.filePath.replace(/\\/g, '/')
    const skip = (reason: ClassifySkipReason, verdict: ClassifyVerdict): void => {
      skipped.push({
        filePath,
        sizeBytes: input.sizeBytes,
        reason,
        category: verdict.category,
        confidence: verdict.confidence
      })
    }

    if (input.unreadable) {
      skip('unreadable', { category: null, confidence: 0 })
      continue
    }
    const verdict = classifySignals(input.signals)
    if (!verdict.category) {
      skip('unsorted', verdict)
      continue
    }
    if (verdict.confidence < minConfidence) {
      skip(verdict.category === 'scenes' ? 'scene' : 'low-confidence', verdict)
      continue
    }

    const id: VarPackageId | null = parseVarFileName(filePath)
    if (!id) {
      skip('unparsable', verdict)
      continue
    }

    const categoryDir = CLASSIFY_CATEGORY_DIRS[verdict.category]
    const author = sanitizePathSegment(id.creator)
    const fileName = fileNameOf(filePath)
    const to =
      options.layout === 'categoryFirst'
        ? joinPath(options.addonRoot, categoryDir, author, fileName)
        : joinPath(options.addonRoot, author, categoryDir, fileName)

    if (canonical(to) === canonical(filePath)) {
      skip('already-sorted', verdict)
      continue
    }

    moves.push({
      filePath,
      from: filePath,
      to,
      category: verdict.category,
      confidence: verdict.confidence,
      sizeBytes: input.sizeBytes,
      reason: sortedRelativeSegments(
        filePath,
        options.addonRoot,
        options.layout,
        categoryDir
      )
        ? 'author'
        : 'category'
    })
  }

  const byCategory = new Map<ClassifyCategory, { count: number; sizeBytes: number }>()
  for (const move of moves) {
    const entry = byCategory.get(move.category) ?? { count: 0, sizeBytes: 0 }
    entry.count++
    entry.sizeBytes += move.sizeBytes
    byCategory.set(move.category, entry)
  }
  const categories = [...byCategory.entries()]
    .map(([category, entry]) => ({
      category,
      count: entry.count,
      sizeBytes: entry.sizeBytes,
      precision: CLASSIFY_CATEGORY_PRECISION[category]
    }))
    .sort((a, b) => b.sizeBytes - a.sizeBytes || a.category.localeCompare(b.category))

  const totalMoveBytes = moves.reduce((sum, move) => sum + move.sizeBytes, 0)
  const totalKeepBytes = skipped.reduce((sum, entry) => sum + entry.sizeBytes, 0)
  return {
    layout: options.layout,
    addonRoot: options.addonRoot,
    minConfidence,
    moves,
    skipped,
    categories,
    totalMoveBytes,
    totalKeepBytes
  }
}
