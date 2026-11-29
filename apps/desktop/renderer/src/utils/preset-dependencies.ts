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

/** 各分类的扫描目录（相对库根），顺序与原版 presetScanList 一致。 */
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
