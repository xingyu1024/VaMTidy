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
