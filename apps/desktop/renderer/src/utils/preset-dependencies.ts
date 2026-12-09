import type { HubPackageInfo } from '@vamtidy/contracts'

function packageBaseName(value: string): string {
  const fileName = value.replace(/\\/g, '/').split('/').pop() ?? value
  return fileName
    .replace(/\.var$/i, '')
    .replace(/(?:\.(?:\d+|latest|min\d+))+$/i, '')
    .toLowerCase()
}

export function varPackageBaseName(filePath: string): string {
  return packageBaseName(filePath)
}

export function dependencyPackageBaseName(dependency: string): string {
  return packageBaseName(dependency)
}

export function findMissingDependencies(
  dependencies: readonly string[],
  installedVarFiles: readonly string[]
): string[] {
  const installed = new Set(installedVarFiles.map(varPackageBaseName))
  return dependencies.filter((dependency) => !installed.has(dependencyPackageBaseName(dependency)))
}

interface PackageStem {
  base: string
  version: bigint | null
  latest: boolean
  min: bigint | null
}

/** `Creator.Pkg.12` / `.latest` / `.min30` → 基名 + 版本语义；未知后缀按纯基名处理。 */
function parsePackageStem(value: string): PackageStem {
  const stem = value
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .replace(/\.var$/i, '')
    .toLowerCase()
  const parts = stem.split('.')
  const last = parts[parts.length - 1] ?? ''
  if (parts.length >= 2 && last === 'latest') {
    // `Pkg.12.latest` 仍带版本号；`Pkg.latest` 只看是否存在
    const before = parts.slice(0, -1)
    const maybeVersion = before[before.length - 1] ?? ''
    if (before.length >= 2 && /^\d+$/.test(maybeVersion)) {
      return {
        base: before.slice(0, -1).join('.'),
        version: BigInt(maybeVersion),
        latest: true,
        min: null
      }
    }
    return { base: before.join('.'), version: null, latest: true, min: null }
  }
  if (parts.length >= 2 && /^\d+$/.test(last)) {
    return { base: parts.slice(0, -1).join('.'), version: BigInt(last), latest: false, min: null }
  }
  const minMatch = parts.length >= 2 ? /^min(\d+)$/.exec(last) : null
  if (minMatch) {
    return {
      base: parts.slice(0, -1).join('.'),
      version: null,
      latest: false,
      min: BigInt(minMatch[1])
    }
  }
  return { base: stem, version: null, latest: false, min: null }
}

function installedMaxVersion(installed: ReadonlySet<string>, base: string): bigint | null {
  let max: bigint | null = null
  for (const entry of installed) {
    const parsed = parsePackageStem(entry)
    if (parsed.base !== base || parsed.version === null) continue
    if (max === null || parsed.version > max) max = parsed.version
  }
  return max
}

/**
 * 依赖是否被库内已安装包满足（抽屉「补全依赖」判定）。
 *
 * 版本语义：显式版本要求同包已安装版本 ≥ 要求版本；`.minN` 同理；`.latest`
 * 或只有基名时只要同包存在即算满足。只看包基名会把 `Pkg.5` 判成已拥有，
 * 让补全清单漏掉真正缺失的旧版本。
 */
export function isDependencySatisfied(
  dependency: string,
  installed: ReadonlySet<string>
): boolean {
  if (installed.size === 0) return false
  const required = parsePackageStem(dependency)
  const max = installedMaxVersion(installed, required.base)
  if (required.version !== null) return max !== null && max >= required.version
  if (required.min !== null) {
    return max === null ? hasInstalledBase(installed, required.base) : max >= required.min
  }
  return hasInstalledBase(installed, required.base)
}

function hasInstalledBase(installed: ReadonlySet<string>, base: string): boolean {
  for (const entry of installed) if (parsePackageStem(entry).base === base) return true
  return false
}

/**
 * `.latest` 依赖是否需要升级：Hub 上的版本高于库内最高版本。
 *
 * 原版补全会把「已安装但不是最新」的 `.latest` 依赖也放进下载清单；显式版本
 * 依赖不参与升级判断（已满足就不动）。
 */
export function isOutdatedLatestDependency(
  dependency: string,
  installed: ReadonlySet<string>,
  hubFilename: string
): boolean {
  const required = parsePackageStem(dependency)
  if (!required.latest) return false
  const hub = parsePackageStem(hubFilename)
  if (hub.version === null) return false
  const local = installedMaxVersion(installed, required.base)
  return local === null || hub.version > local
}

export interface MissingDownloadDependency {
  name: string
  info: HubPackageInfo | null
}

/**
 * 「补全依赖」下载清单 —— 对齐 1.2.2 `DownloadUtil.getFilenamesLake`。
 *
 * 与原版一致，判定口径和 `isDependencySatisfied` 不同：
 * - 显式版本（`Pkg.5`）要求库里存在**同名**文件；已装 `Pkg.6` 不会顶替 `Pkg.5`。
 * - `.latest` / `.minN` 按「库内最高版本 < Hub 版本」判为缺失；Hub 未收录
 *   （`filename === 'null'`）且本地已装时直接视为满足。
 * - Hub 查不到（`info` 为 null）的缺失项仍计入「共缺少」，只是不可下载。
 */
export function missingDownloadDependencies(
  dependencies: readonly string[],
  installed: ReadonlySet<string>,
  infos: readonly (HubPackageInfo | null)[]
): MissingDownloadDependency[] {
  const missing: MissingDownloadDependency[] = []
  for (let index = 0; index < dependencies.length; index++) {
    const name = dependencies[index]
    const info = infos[index] ?? null
    const required = parsePackageStem(name)
    if (required.latest || required.min !== null) {
      const local = installedMaxVersion(installed, required.base)
      if (local === null) {
        missing.push({ name, info })
        continue
      }
      if (!info || info.filename === 'null') continue
      const hub = parsePackageStem(info.filename)
      if (hub.version !== null && local < hub.version) missing.push({ name, info })
      continue
    }
    const exact = name.replace(/\.var$/i, '').toLowerCase()
    if (!installed.has(exact)) missing.push({ name, info })
  }
  return missing
}

/**
 * 从扫描目录的文件里为依赖清单挑出要复制的 `.var`（原版 `getDependencyMatchFromIndex`）。
 *
 * 版本语义：显式版本取「同包最高且 ≥ 要求版本」；`.latest`、`.minN` 与仅有
 * 包基名时取同包最高版本。每个依赖最多命中一个文件，结果按路径去重。
 */
export function matchDependencyFiles(
  dependencies: readonly string[],
  varFiles: readonly string[]
): string[] {
  const byBase = new Map<string, { path: string; version: bigint | null }[]>()
  for (const filePath of varFiles) {
    const parsed = parsePackageStem(filePath)
    const bucket = byBase.get(parsed.base) ?? []
    bucket.push({ path: filePath, version: parsed.version })
    byBase.set(parsed.base, bucket)
  }

  const matched = new Set<string>()
  for (const dependency of dependencies) {
    const parsed = parsePackageStem(dependency)
    const bucket = byBase.get(parsed.base)
    if (!bucket || bucket.length === 0) continue
    const requiredVersion = parsed.version ?? parsed.min
    let best: { path: string; version: bigint | null } | null = null
    for (const candidate of bucket) {
      if (requiredVersion !== null) {
        if (candidate.version === null || candidate.version < requiredVersion) continue
      }
      if (
        !best ||
        (candidate.version !== null &&
          (best.version === null || candidate.version > best.version))
      ) {
        best = candidate
      }
    }
    if (best) matched.add(best.path)
  }
  return [...matched].sort((a, b) => a.localeCompare(b))
}

/**
 * 预设分类（对齐 1.2.2 `presetScanList` 的扫描目录）。
 *
 * 原版按目录名把预设归入 9 类（外观 / 服装 / 发型 / 姿势 / 变形 / 皮肤 /
 * 通用 / 人物插件 / 场景插件 / 场景），侧栏再加「全部」共 11 项。
 * 这里只做目录前缀匹配，判定顺序由「更具体」到「更宽泛」。
 */
export type PresetCategory =
  | 'appearance'
  | 'clothing'
  | 'hair'
  | 'pose'
  | 'morphs'
  | 'skin'
  | 'general'
  | 'plugin'
  | 'scenePlugin'
  | 'scene'

export const PRESET_CATEGORIES: readonly PresetCategory[] = [
  'appearance',
  'clothing',
  'hair',
  'pose',
  'morphs',
  'skin',
  'general',
  'plugin',
  'scenePlugin',
  'scene'
]

/**
 * 把扫描目录收敛成最少的根集合。
 *
 * 背景（性能计划 S6）：13 个扫描目录里有 8 个同在 `Custom/Atom/Person` 下
 * （Appearance / Clothing / Hair / Pose / Morphs / Skin / General / Plugins）。
 * 逐个 `getAllFiles` 等于把同一棵大树递归走 8 遍。
 *
 * 做法：先找**祖先候选**——深度 ≥3 且覆盖 ≥2 个扫描目录的路径
 * （`Custom/Atom/Person` 命中，`Custom`、`Saves` 因深度不足被排除，
 * 避免把整个 `Custom` 树扫进来）；再把被祖先覆盖的子目录与互为子目录的项去掉。
 *
 * 语义不变的两条保证：
 * 1. 扩展名过滤仍只取 `.vap` / `.json`，祖先目录里这些文件的归属仍由
 *    `presetCategoryFromPath` 按**完整路径**判定，分类结果与逐目录扫描一致；
 * 2. 判断子目录用 `startsWith(root + '/')` 而不是裸前缀——否则
 *    `Saves/PresetsX` 会被误判成 `Saves/Presets` 的子目录。
 */
export function minimalScanRoots(dirs: readonly string[]): string[] {
  const normalized = [...new Set(dirs.map((d) => d.replace(/\\/g, '/').replace(/\/+$/, '')))]

  // 祖先候选：深度 ≥2（`Custom`、`Saves` 这类一级目录天然被排除，
  // 否则会把整棵 `Custom` 树扫进来），且至少覆盖 2 个扫描目录。
  const candidates = new Set<string>()
  for (const dir of normalized) {
    const segments = dir.split('/')
    for (let depth = 2; depth < segments.length; depth += 1) {
      candidates.add(segments.slice(0, depth).join('/'))
    }
  }
  const umbrellas = [...candidates]
    .filter((ancestor) => normalized.filter((d) => d.startsWith(`${ancestor}/`)).length >= 2)
    .sort((a, b) => b.split('/').length - a.split('/').length)

  // 深度降序处理：已选中的更深祖先会吞掉更浅的候选（`Custom/Atom/Person`
  // 优先于 `Custom/Atom`）。方向是「已选的根在我下面」，不是反过来。
  const chosen: string[] = []
  for (const umbrella of umbrellas) {
    if (chosen.some((kept) => kept.startsWith(`${umbrella}/`))) continue
    chosen.push(umbrella)
  }

  const covered = (dir: string): boolean =>
    chosen.some((umbrella) => dir === umbrella || dir.startsWith(`${umbrella}/`))

  return [...chosen, ...normalized.filter((dir) => !covered(dir))].sort()
}

export const PRESET_SCAN_DIRS: Readonly<Record<PresetCategory, readonly string[]>> = {
  appearance: ['Saves/Presets/appearance', 'Custom/Atom/Person/Appearance'],
  clothing: ['Custom/Atom/Person/Clothing'],
  hair: ['Custom/Atom/Person/Hair'],
  pose: ['Saves/Presets/Pose', 'Custom/Atom/Person/Pose'],
  morphs: ['Custom/Atom/Person/Morphs'],
  skin: ['Custom/Atom/Person/Skin'],
  general: ['Custom/Atom/Person/General'],
  plugin: ['Custom/Atom/Person/Plugins'],
  scenePlugin: ['Saves/PluginPresets', 'Custom/PluginPresets'],
  scene: ['Saves/scene', 'Saves/Scenes']
}

/**
 * 兼容旧版布局的补充扫描目录：老版本把预设直接放在 `Saves/Presets` 与
 * `Saves/Scenes` 根下（不进 `appearance` 子目录）。分类仍由路径判定，
 * 因此 `Saves/Presets/*.vap` 会落到「通用预设」。
 */
export const EXTRA_PRESET_DIRS: readonly string[] = ['Saves/Presets', 'Saves/Scenes']

const DIR_RULES: readonly { category: PresetCategory; test: RegExp }[] = [
  { category: 'appearance', test: /\/(saves\/presets\/appearance|atom\/person\/appearance)(\/|$)/ },
  { category: 'clothing', test: /\/atom\/person\/clothing(\/|$)/ },
  { category: 'hair', test: /\/atom\/person\/hair(\/|$)/ },
  { category: 'pose', test: /\/(saves\/presets\/pose|atom\/person\/pose)(\/|$)/ },
  { category: 'morphs', test: /\/atom\/person\/morphs(\/|$)/ },
  { category: 'skin', test: /\/atom\/person\/skin(\/|$)/ },
  { category: 'general', test: /\/atom\/person\/general(\/|$)/ },
  { category: 'plugin', test: /\/atom\/person\/plugins(\/|$)/ },
  { category: 'scenePlugin', test: /\/(saves\/|custom\/)?pluginpresets(\/|$)/ },
  { category: 'scene', test: /\/saves\/(scene|scenes)(\/|$)/ }
]

/** 由文件路径判定预设分类；目录都不匹配时按扩展名兜底（.json → 场景）。 */
export function presetCategoryFromPath(filePath: string): PresetCategory {
  const normalized = `/${filePath.replace(/\\/g, '/').toLowerCase()}`
  for (const rule of DIR_RULES) {
    if (rule.test.test(normalized)) return rule.category
  }
  return normalized.endsWith('.json') ? 'scene' : 'general'
}
