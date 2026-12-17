/**
 * VAR 列表的「类型」分类。
 *
 * meta.json 的 `contentList` 只给顶层词（`Custom` / `Saves`），
 * 不能直接当类型用；这里按包内条目路径判定展示标签：
 * `外观 / 服饰 / 发型 / 场景 / 插件 / 姿势 / 资产 / 其他`。
 *
 * 判定优先级与 `library/classify.ts` 的移动分类**不同**：这里是展示标签，
 * 单类型与抽屉多标签规则不同（单类型带 exclusive）。
 * 因此单独成文件，避免与「按类型整理」的移动规则混用。
 */

export type VarCategory =
  'looks' | 'clothes' | 'hair' | 'scene' | 'plugin' | 'pose' | 'assets' | 'other'

/** 类型标签颜色。 */
export const VAR_CATEGORY_COLORS: Readonly<Record<VarCategory, string>> = {
  looks: '#E91E63',
  clothes: '#7D74FF',
  hair: '#006AFF',
  scene: '#FF5722',
  plugin: '#00922C',
  pose: '#3B84B1',
  assets: '#FF8F00',
  other: '#828282'
}

/** 分类的显示顺序（与高级筛选的类型下拉一致）。 */
export const VAR_CATEGORY_ORDER: readonly VarCategory[] = [
  'looks',
  'clothes',
  'hair',
  'scene',
  'plugin',
  'pose',
  'assets',
  'other'
]

/** 原版 meta.json `contentList` 的顶层词 → 分类；无法判定时 undefined。 */
export function categoryFromContentList(contentTypes: readonly string[]): VarCategory | undefined {
  const set = new Set(contentTypes.map((value) => value.trim().toLowerCase()))
  // 场景优先：含 Saves 的包多为场景/人物，原版列表里标「场景」
  if (set.has('saves')) return 'scene'
  if (set.has('custom')) {
    // 只有 Custom 无法再细分，交给条目路径（调用方传 categoryHint）或落「其他」
    return undefined
  }
  return undefined
}

/**
 * 由包内条目路径判定列表主类型。
 *
 * **逐条对齐 1.2.2 `PackageUtil2.parseCategory`**（main bundle 实测）：
 * 规则按顺序短路，`conditions` 全部命中且 `exclusive` 全部未命中才算命中：
 * - Looks：`Custom/Atom/Person/Morphs/female/` 且 `.../male/`，
 *   且无 `Custom/SubScene/`、`Custom/Sounds/`；
 * - Clothes：`Custom/Clothing/`，且无 `Saves/scene/`；
 * - Hair：`Custom/Hair/`，且无 `Saves/scene/`；
 * - Scene：`Saves/scene/`；
 * - Plugin：`Custom/Scripts/`，且无 `Custom/Assets/`；
 * - Pose：`Custom/Atom/Person/Pose/`；
 * - Assets：`Custom/Assets/`；
 * - 都没有 → 其他。
 *
 * 原版用 `entry.name.includes(...)`，大小写敏感；这里只把反斜杠归一为 `/`。
 * 注意 Looks 在单类型里要求**男女变形目录同时存在**，这是原版实测行为
 * （只有 female 的包会落到 Scene / Clothes / 其他）。
 */
export function categoryFromEntries(paths: readonly string[]): VarCategory {
  const flags = categoryFlagsFromEntries(paths)
  if (flags.looksFemale && flags.looksMale && !flags.subScene && !flags.sounds) return 'looks'
  if (flags.clothes && !flags.scene) return 'clothes'
  if (flags.hair && !flags.scene) return 'hair'
  if (flags.scene) return 'scene'
  if (flags.plugin && !flags.assets) return 'plugin'
  if (flags.pose) return 'pose'
  if (flags.assets) return 'assets'
  return 'other'
}

/**
 * 包内命中的**全部**类型（原版抽屉头部多标签 `categoryList`）。
 *
 * 逐条对齐 1.2.2 `PackageUtil2.parseCategoryList`：顺序固定
 * 外观 / 服饰 / 发型 / 场景 / 插件 / 姿势 / 资产；Looks 只要命中
 * female **或** male 变形目录（与单类型的 `every` 不同，原版即如此）；
 * 其余规则只看 `includes`，不带 exclusive。未命中返回空数组。
 */
export function categoriesFromEntries(paths: readonly string[]): VarCategory[] {
  const flags = categoryFlagsFromEntries(paths)
  const out: VarCategory[] = []
  if (flags.looksFemale || flags.looksMale) out.push('looks')
  if (flags.clothes) out.push('clothes')
  if (flags.hair) out.push('hair')
  if (flags.scene) out.push('scene')
  if (flags.plugin) out.push('plugin')
  if (flags.pose) out.push('pose')
  if (flags.assets) out.push('assets')
  return out
}

function categoryFlagsFromEntries(paths: readonly string[]) {
  const flags = {
    looksFemale: false,
    looksMale: false,
    clothes: false,
    hair: false,
    scene: false,
    plugin: false,
    pose: false,
    assets: false,
    subScene: false,
    sounds: false
  }
  for (const raw of paths) {
    // 原版 `includes` 大小写敏感；只处理 ZIP 里偶发的反斜杠。
    const path = raw.replace(/\\/g, '/')
    if (!flags.looksFemale && path.includes('Custom/Atom/Person/Morphs/female/')) {
      flags.looksFemale = true
    }
    if (!flags.looksMale && path.includes('Custom/Atom/Person/Morphs/male/')) {
      flags.looksMale = true
    }
    if (!flags.clothes && path.includes('Custom/Clothing/')) flags.clothes = true
    if (!flags.hair && path.includes('Custom/Hair/')) flags.hair = true
    if (!flags.scene && path.includes('Saves/scene/')) flags.scene = true
    if (!flags.plugin && path.includes('Custom/Scripts/')) flags.plugin = true
    if (!flags.pose && path.includes('Custom/Atom/Person/Pose/')) flags.pose = true
    if (!flags.assets && path.includes('Custom/Assets/')) flags.assets = true
    if (!flags.subScene && path.includes('Custom/SubScene/')) flags.subScene = true
    if (!flags.sounds && path.includes('Custom/Sounds/')) flags.sounds = true
  }
  return flags
}

/**
 * 展示类型：有中央目录时**只**按条目判定（原版 `parseCategory` 不读
 * `contentList`）；拿不到条目时才退回 `contentList` 顶层词，供旧索引兜底。
 */
export function resolveVarCategory(
  contentTypes: readonly string[],
  entryPaths?: readonly string[]
): VarCategory {
  if (entryPaths && entryPaths.length > 0) return categoryFromEntries(entryPaths)
  return categoryFromContentList(contentTypes) ?? 'other'
}

/** 全部类型（原版 `categoryList`）；有中央目录时只按条目判定。 */
export function resolveVarCategories(
  contentTypes: readonly string[],
  entryPaths?: readonly string[]
): VarCategory[] {
  if (entryPaths && entryPaths.length > 0) return categoriesFromEntries(entryPaths)
  const fromList = categoryFromContentList(contentTypes)
  return fromList ? [fromList] : []
}
