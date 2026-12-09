/**
 * 变形分析（alignment-plan A6 / capability-design §5）。
 *
 * 纯函数：输入是 ZIP 条目名 + `meta.json` 文本，输出分类与统计。不读 `.vmi`/`.vmb`
 * 内容（两者合计 34 MB 级文本，且判定不需要）。
 *
 * ## 实测推翻了设计稿的三条假设（`F:/VAM` 4,137 个 VAR，2026-11-30）
 *
 * | 设计稿写法 | 实测 |
 * | --- | --- |
 * | 路径含 `/morphs/` 即算变形 | **误判 184 个文件**：`Custom/Scripts/CheesyFX/ShakeIt/src/morphs/pp/`（180 个）与 `Saves/.../Import/morphs/female/`（4 个）都不是人物变形 |
 * | 性别只有 female / male | 还有 `female_genitalia`（1,312）与 `male_genitalia`（448），另有 83 个作者自定义子目录 |
 * | `meta.json` 有 `preloadMorphs` | **1,206 个 meta.json 里 0 个有该字段**，无一个真值 |
 *
 * 于是判定改成三条硬规则：**只看 `Custom/Atom/Person/Morphs/` 前缀**、
 * 性别按子目录名映射（含 genitalia）、**不猜 `preloadMorphs`**。
 */

export interface MorphPathEntry {
  path: string
  /** 条目字节数；缺省按 0 记录 */
  size?: number
}

/** 变形文件的归属性别。`other` 覆盖 `female_genitalia` 之外的作者自定义子目录。 */
export type MorphGender = 'female' | 'male' | 'other'

/** VaM 人物变形的唯一根前缀（小写）。 */
export const MORPH_ROOT = 'custom/atom/person/morphs/'

/** `meta.json` 里**实测不存在**的字段，保留常量以记录取证结论。 */
export const META_PRELOAD_KEY = 'preloadMorphs'

export interface MorphItem {
  /** 变形名（`.vmi`/`.vmb` 去扩展名） */
  name: string
  /** 包内相对路径（原样大小写） */
  relPath: string
  gender: MorphGender
  /** 该条目在包内的字节数（单边时取 `.vmb`，成对时取 `.vmi`） */
  size: number
}

export interface MorphSummary {
  morphCount: number
  /** 恒为 null：实测 `meta.json` 没有该字段，不伪造结论 */
  preloadMorphs: boolean | null
  isMorphOnly: boolean
  /** 每个性别的变形数，便于 UI 显示构成 */
  byGender: Record<MorphGender, number>
}

/**
 * 变形路径 → 性别；不是人物变形返回 `null`。
 *
 * 只认 `Custom/Atom/Person/Morphs/<子目录>/...`。子目录映射：
 * `female` → female，`male` → male，`female_genitalia` → female，
 * `male_genitalia` → male，其余（作者自定义如 `Ashauryn expression presets`）→ other。
 */
export function classifyMorphPath(path: string): MorphGender | null {
  const lower = path.toLowerCase()
  if (!lower.startsWith(MORPH_ROOT)) return null
  if (lower.endsWith('/')) return null
  const rest = lower.slice(MORPH_ROOT.length)
  const slash = rest.indexOf('/')
  // 直接放在 Morphs 根下（实测 51 个）：仍是人物变形，归 other
  if (slash < 0) return 'other'
  const sub = rest.slice(0, slash)
  if (sub === 'female' || sub === 'female_genitalia') return 'female'
  if (sub === 'male' || sub === 'male_genitalia') return 'male'
  return 'other'
}

/** 去掉 `.vmi` / `.vmb` 扩展名（保留原大小写）。 */
function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return stem
}

/**
 * 列出变形条目（一对 `.vmi` + `.vmb` 记作一条）。
 *
 * 配对规则按实测（28,278 个 `.vmi` / 28,280 个 `.vmb`，单边仅 2 例）：
 * 同目录同主干的 `.vmi` 与 `.vmb` 合并为一条，`size` 取 `.vmi`
 * （`.vmb` 是二进制增量数据，体积大但用户看的是变形条目）。
 * 只有 `.vmb` 没有 `.vmi` 时也列一条，不让它消失。
 *
 * 名次按 `relPath` 字典序，保证两次分析结果一致。
 */
export function listMorphItems(entries: readonly MorphPathEntry[]): MorphItem[] {
  const byStem = new Map<
    string,
    { gender: MorphGender; relPath: string; size: number; hasVmi: boolean }
  >()

  for (const entry of entries) {
    const gender = classifyMorphPath(entry.path)
    if (!gender) continue
    const lower = entry.path.toLowerCase()
    const isVmi = lower.endsWith('.vmi')
    const isVmb = lower.endsWith('.vmb')
    if (!isVmi && !isVmb) continue
    const stem = stemOf(entry.path)
    const key = `${entry.path.slice(0, entry.path.lastIndexOf('/')).toLowerCase()}|${stem.toLowerCase()}`
    const existing = byStem.get(key)
    if (!existing) {
      byStem.set(key, { gender, relPath: entry.path, size: entry.size ?? 0, hasVmi: isVmi })
      continue
    }
    // 已有 `.vmb`，来了 `.vmi`：换成 `.vmi`（体积与路径都更代表这条变形）
    if (isVmi && !existing.hasVmi) {
      existing.hasVmi = true
      existing.relPath = entry.path
      existing.size = entry.size ?? 0
    } else if (!existing.hasVmi && isVmb && entry.size !== undefined) {
      existing.size = existing.size || entry.size
    }
  }

  return [...byStem.values()]
    .map((record) => ({
      name: stemOf(record.relPath),
      relPath: record.relPath,
      gender: record.gender,
      size: record.size
    }))
    .sort((a, b) => a.relPath.localeCompare(b.relPath))
}

/** 不是资源的条目：`meta.json` 与目录条目本身。 */
function isNonResource(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith('/') || lower === 'meta.json'
}

/**
 * 汇总一个包的变形情况。
 *
 * `isMorphOnly` = 去掉 `meta.json` 与目录条目后，**每一条**都在
 * `Custom/Atom/Person/Morphs/` 下。实测全库 82 个包满足（全是纯变形包）。
 *
 * `preloadMorphs` 恒为 `null`：1,206 个 `meta.json` 里**没有任何一个**带该字段，
 * 设计稿里「仅当明确为 true 才 true」的规则在真实数据上永远落到 false，
 * 那等于用一个字段的默认值冒充结论。返回 `null` 表示「无法从包元数据判断」，
 * UI 显示为「—」。
 */
export function summarizeMorphs(
  entries: readonly MorphPathEntry[],
  _metaText?: string | null
): MorphSummary {
  const items = listMorphItems(entries)
  const byGender: Record<MorphGender, number> = { female: 0, male: 0, other: 0 }
  for (const item of items) byGender[item.gender] += 1

  const resources = entries.filter((entry) => !isNonResource(entry.path))
  const isMorphOnly =
    resources.length > 0 && resources.every((entry) => classifyMorphPath(entry.path) !== null)

  return {
    morphCount: items.length,
    preloadMorphs: null,
    isMorphOnly,
    byGender
  }
}
