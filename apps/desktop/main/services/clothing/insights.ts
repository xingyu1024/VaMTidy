import type {
  ClothingDuplicateEntry,
  ClothingDuplicateGroup,
  ClothingDuplicateSummary,
  ClothingInsights,
  ClothingItem,
  ClothingPresetGraph,
  ClothingSizeBucket,
  ClothingSizeFile,
  ClothingSizeKind,
  ClothingSizePackage,
  ClothingTextureEntry,
  ClothingUsageSummary,
  SceneClothingRef
} from '@vamtidy/contracts'

/**
 * C-3…C-7 的纯聚合函数（零 electron / 零 I/O）。
 *
 * 输入是已完成 `.vam` 解析的索引条目 + 本地服装预设引用 + 中央目录；
 * 输出是页面直接可渲染的 insights。这样主进程只负责扫文件，规则可单测。
 */

export interface PresetScanResult {
  presetPath: string
  presetName: string
  refs: SceneClothingRef[]
}

export interface SizeInput {
  varPath: string
  fileName: string
  entries: { path: string; size: number }[]
}

function fileNameOf(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? path
}

function dirNameOf(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? path
}

/** `Custom/Clothing/<性别>/<作者>/<目录>` → 作者；不读 `.vam` 的 creatorName。 */
function authorFromPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/')
  return parts.length >= 5 ? (parts[3] ?? '') : ''
}

function usageMap(presets: readonly PresetScanResult[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const preset of presets) {
    for (const ref of preset.refs) {
      // 场景/预设里 enabled=false 的服饰没有被使用；仍保留在 C-7 图里。
      if (!ref.enabled) continue
      const key = ref.internalId.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return counts
}

/** C-3：uid 跨包重复；同包多性别只计入 summary，不进入可处理列表。 */
export function buildDuplicates(
  items: readonly ClothingItem[],
  presets: readonly PresetScanResult[]
): { groups: ClothingDuplicateGroup[]; summary: ClothingDuplicateSummary } {
  const usage = usageMap(presets)
  const byKey = new Map<string, ClothingItem[]>()
  for (const item of items) {
    if (!item.uidKey || item.textureOnly) continue
    const bucket = byKey.get(item.uidKey)
    if (bucket) bucket.push(item)
    else byKey.set(item.uidKey, [item])
  }

  const groups: ClothingDuplicateGroup[] = []
  let samePackageGroups = 0
  let crossExtra = 0
  for (const [uidKey, entries] of byKey) {
    if (entries.length < 2) continue
    const packages = new Set(entries.map((entry) => entry.varPath.toLowerCase()))
    if (packages.size < 2) {
      samePackageGroups += 1
      continue
    }
    const mapped: ClothingDuplicateEntry[] = entries.map((entry) => ({
      varPath: entry.varPath,
      fileName: fileNameOf(entry.varPath),
      internalPath: entry.internalPath,
      ...(entry.vamPath ? { vamPath: entry.vamPath } : {}),
      uid: entry.uid ?? uidKey,
      gender: entry.gender,
      sizeBytes: entry.sizeBytes ?? 0,
      // C-3 页面始终展示使用状态；没有预设引用就是明确的 0（未使用）。
      usageCount: usage.get(uidKey) ?? 0
    }))
    // 索引扫描按目录枚举顺序产出，Windows 下不保证稳定；按包名排序让
    // 「跨包重复」列表与 E2E 断言每次一致（原版也以文件名展示为主）。
    mapped.sort((a, b) => a.fileName.localeCompare(b.fileName))
    const extraEntries = mapped.length - 1
    crossExtra += extraEntries
    const uidVariants = [
      ...new Set(entries.map((entry) => entry.uid).filter((uid): uid is string => Boolean(uid)))
    ]
    groups.push({
      uidKey,
      uid: uidVariants[0] ?? uidKey,
      uidVariants,
      entries: mapped,
      packageCount: packages.size,
      extraEntries,
      totalSizeBytes: mapped.reduce((sum, entry) => sum + entry.sizeBytes, 0)
    })
  }

  groups.sort((a, b) => b.extraEntries - a.extraEntries || b.totalSizeBytes - a.totalSizeBytes)
  return {
    groups,
    summary: {
      groups: groups.length,
      extraEntries: crossExtra,
      crossPackageGroups: groups.length,
      samePackageGroups
    }
  }
}

function knownUidMap(items: readonly ClothingItem[]): Map<string, ClothingItem[]> {
  const known = new Map<string, ClothingItem[]>()
  for (const item of items) {
    if (!item.uidKey || item.textureOnly) continue
    const bucket = known.get(item.uidKey)
    if (bucket) bucket.push(item)
    else known.set(item.uidKey, [item])
  }
  return known
}

/** C-4 + C-7：预设使用率与预设→服饰引用图。 */
export function buildPresetUsage(
  items: readonly ClothingItem[],
  presets: readonly PresetScanResult[]
): {
  summary: ClothingUsageSummary
  graphs: ClothingPresetGraph[]
  usageByKey: Map<string, number>
} {
  const known = knownUidMap(items)
  const usageByKey = usageMap(presets)
  const graphs: ClothingPresetGraph[] = presets.map((preset) => {
    const refs = preset.refs.map((ref) => ({
      internalId: ref.internalId,
      enabled: ref.enabled,
      // 与场景匹配口径一致：预设里关闭的项不计入缺失。
      missing: ref.enabled && !known.has(ref.internalId.toLowerCase())
    }))
    return {
      presetPath: preset.presetPath,
      presetName: preset.presetName,
      refs,
      refCount: refs.length,
      missingCount: refs.filter((ref) => ref.missing).length
    }
  })

  let usedUids = 0
  for (const key of known.keys()) {
    if ((usageByKey.get(key) ?? 0) > 0) usedUids += 1
  }
  let missingRefs = 0
  const seenMissing = new Set<string>()
  for (const preset of presets) {
    for (const ref of preset.refs) {
      // 缺失汇总只统计启用项；关闭项在预设图里仍标 missing。
      if (!ref.enabled) continue
      const key = ref.internalId.toLowerCase()
      if (known.has(key) || seenMissing.has(key)) continue
      seenMissing.add(key)
      missingRefs += 1
    }
  }

  return {
    summary: {
      presetCount: presets.length,
      refCount: presets.reduce((sum, preset) => sum + preset.refs.length, 0),
      usedUids,
      knownUids: known.size,
      unusedUids: known.size - usedUids,
      missingRefs
    },
    graphs: graphs.sort((a, b) => b.missingCount - a.missingCount || b.refCount - a.refCount),
    usageByKey
  }
}

/** C-6：纯贴图目录 + 按 `<作者>/<目录名>` 找跨包同名物品。 */
export function buildTextures(items: readonly ClothingItem[]): ClothingTextureEntry[] {
  const real = items.filter((item) => !item.textureOnly)
  const byKey = new Map<string, ClothingItem[]>()
  for (const item of real) {
    const key = `${authorFromPath(item.internalPath).toLowerCase()}/${dirNameOf(item.internalPath).toLowerCase()}`
    const bucket = byKey.get(key)
    if (bucket) bucket.push(item)
    else byKey.set(key, [item])
  }

  return items
    .filter((item) => item.textureOnly)
    .map((item) => {
      const key = `${authorFromPath(item.internalPath).toLowerCase()}/${dirNameOf(item.internalPath).toLowerCase()}`
      return {
        varPath: item.varPath,
        fileName: fileNameOf(item.varPath),
        internalPath: item.internalPath,
        name: item.name,
        creator: item.creator,
        sizeBytes: item.sizeBytes ?? 0,
        matches: (byKey.get(key) ?? []).map((match) => ({
          varPath: match.varPath,
          fileName: fileNameOf(match.varPath),
          internalPath: match.internalPath,
          name: match.name,
          ...(match.uid ? { uid: match.uid } : {})
        }))
      }
    })
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
}

function kindOf(path: string): ClothingSizeKind {
  const lower = path.toLowerCase()
  if (/\.(png|jpe?g|webp)$/.test(lower)) return 'texture'
  if (lower.endsWith('.vab')) return 'mesh'
  if (lower.endsWith('.vaj')) return 'manifest'
  if (lower.endsWith('.vap')) return 'variants'
  return 'other'
}

const KIND_ORDER: ClothingSizeKind[] = ['texture', 'mesh', 'manifest', 'variants', 'other']

/** C-5：按文件类型、最大文件、最大包归因（只统计 Custom/Clothing）。 */
export function buildSizeInsights(inputs: readonly SizeInput[]): ClothingInsights['size'] {
  const byKind = new Map<ClothingSizeKind, { count: number; sizeBytes: number }>()
  const files: ClothingSizeFile[] = []
  let totalBytes = 0
  const packages: ClothingSizePackage[] = []

  for (const input of inputs) {
    let packageBytes = 0
    for (const entry of input.entries) {
      if (!entry.path.toLowerCase().startsWith('custom/clothing/')) continue
      const kind = kindOf(entry.path)
      const bucket = byKind.get(kind) ?? { count: 0, sizeBytes: 0 }
      bucket.count += 1
      bucket.sizeBytes += entry.size
      byKind.set(kind, bucket)
      totalBytes += entry.size
      packageBytes += entry.size
      files.push({
        varPath: input.varPath,
        fileName: input.fileName,
        internalPath: entry.path,
        sizeBytes: entry.size,
        kind
      })
    }
    if (packageBytes > 0) {
      packages.push({ varPath: input.varPath, fileName: input.fileName, totalBytes: packageBytes })
    }
  }

  const byType: ClothingSizeBucket[] = KIND_ORDER.map((kind) => ({
    kind,
    count: byKind.get(kind)?.count ?? 0,
    sizeBytes: byKind.get(kind)?.sizeBytes ?? 0
  })).filter((bucket) => bucket.count > 0)
  files.sort((a, b) => b.sizeBytes - a.sizeBytes)
  packages.sort((a, b) => b.totalBytes - a.totalBytes)
  return {
    totalBytes,
    byType,
    topFiles: files.slice(0, 20),
    topPackages: packages.slice(0, 20)
  }
}

export function buildInsights(
  items: readonly ClothingItem[],
  presets: readonly PresetScanResult[],
  sizeInputs: readonly SizeInput[]
): ClothingInsights {
  const { groups, summary } = buildDuplicates(items, presets)
  const { summary: usage, graphs } = buildPresetUsage(items, presets)
  return {
    duplicates: groups,
    duplicateSummary: summary,
    usage,
    presets: graphs,
    textures: buildTextures(items),
    size: buildSizeInsights(sizeInputs)
  }
}

/**
 * 跨包 uid 聚合（D-25 遗留项，对齐原版按 uid 合并）。
 *
 * 原版把同一 uid 在多个包里的定义合并为**一项**，变体合在一起；本仓此前按
 * 「包 + `.vam`」逐条列，重复 uid 在列表里出现多次。这里在 `getPage` 的结果上
 * 做一次聚合，规则：
 *
 * - 只有**跨包**重复才合并（同包双性别属正常，仍各列一条，与 C-3 口径一致）；
 * - 保留「主条」的取法：版本最新（`varPath` 字典序最后，等价于 `...v9 > ...v10`？
 *   不保证——改为按 `mtime`？索引没有 mtime，故按「包文件名排序后的第一条」）；
 * - 变体取并集（去重按 `internalPath`）；
 * - `packageCount` / `otherPackages` 记录副本，供 UI 提示「另有 N 个包」。
 *
 * 纯函数，零 I/O，便于单测。
 */
export function aggregateByUid(items: readonly ClothingItem[]): ClothingItem[] {
  const out: ClothingItem[] = []
  // 只有跨包重复才需要聚合，先按 uidKey 分组并判断包数
  const groups = new Map<string, ClothingItem[]>()
  const passthrough: ClothingItem[] = []
  for (const item of items) {
    if (!item.uidKey || item.textureOnly) {
      passthrough.push(item)
      continue
    }
    const bucket = groups.get(item.uidKey)
    if (bucket) bucket.push(item)
    else groups.set(item.uidKey, [item])
  }

  for (const entries of groups.values()) {
    const packages = new Set(entries.map((entry) => entry.varPath.toLowerCase()))
    if (packages.size < 2) {
      // 同包（含同包双性别）：不合并，原样输出
      passthrough.push(...entries)
      continue
    }
    // 主条：包文件名排序后的第一条，保证结果稳定（Windows 目录枚举不保证顺序）
    const sorted = [...entries].sort((a, b) =>
      fileNameOf(a.varPath).localeCompare(fileNameOf(b.varPath))
    )
    const primary = sorted[0]!
    const variantByPath = new Map<
      string,
      { internalPath: string; name: string; thumbnailPath?: string }
    >()
    let sizeBytes = 0
    for (const entry of entries) {
      sizeBytes += entry.sizeBytes ?? 0
      for (const variant of entry.variants ?? []) {
        if (!variantByPath.has(variant.internalPath))
          variantByPath.set(variant.internalPath, variant)
      }
    }
    out.push({
      ...primary,
      sizeBytes,
      ...(variantByPath.size > 0 ? { variants: [...variantByPath.values()] } : {}),
      packageCount: packages.size,
      otherPackages: sorted.slice(1).map((entry) => fileNameOf(entry.varPath))
    })
  }

  return [...out, ...passthrough]
}
