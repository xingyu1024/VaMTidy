/**
 * VAR 列表的「类型」分类（对齐 vambox 1.2.2 的 `CATEGORY_COLOR_MAP`）。
 *
 * 原版 meta.json 的 `contentList` 只给顶层词（`Custom` / `Saves`），
 * 不能直接当类型用；实测列表里的类型标签是 `外观 / 服饰 / 发型 / 场景 /
 * 插件 / 姿势 / 资产 / 其他`，颜色取自原版 `categoryColor` 模块
 * （CDP 实测：场景 #FF5722、插件 #00922C、服饰 #7D74FF、姿势 #3B84B1、
 * 其他 #828282、外观 #E91E63、发型 #006AFF、资产 #FF8F00）。
 *
 * 判定优先级与 `library/classify.ts` 的移动分类**不同**：这里是展示标签，
 * 原版按包内条目路径的首个命中决定，场景优先于插件（含脚本的场景包仍标场景）。
 * 因此单独成文件，避免与「按类型整理」的移动规则混用。
 */

export type VarCategory =
  | 'looks'
  | 'clothes'
  | 'hair'
  | 'scene'
  | 'plugin'
  | 'pose'
  | 'assets'
  | 'other'

/** 原版实测色值（`CATEGORY_COLOR_MAP`）。 */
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
 * 由包内条目路径判定展示类型。
 *
 * 信号来自 ZIP 中央目录条目名（不解压），规则按原版标签语义：
 * - `Custom/Clothing/**` → 服饰（原版只按目录前缀，含纯贴图覆盖包）
 * - `Custom/Hair/**` → 发型
 * - `Custom/Atom/Person/{Appearance,Skin}/**` 的 `.vap` → 外观
 * - `Custom/Atom/Person/Pose/**` 或 `Saves/Presets/Pose/**` 的 `.vap` → 姿势
 * - `Custom/Assets/**` / `.assetbundle` → 资产
 * - `Custom/Scripts/**` 的 `.cs`/`.dll` 且无场景 → 插件
 * - `Saves/Scene/**` / `Saves/Person/**` / `Custom/SubScene/**` → 场景
 * - 都没有 → 其他
 */
export function categoryFromEntries(paths: readonly string[]): VarCategory {
  return pickPrimary(categoryFlagsFromEntries(paths))
}

/**
 * 包内条目命中的**全部**类型（原版抽屉头部多标签 `categoryList`：
 * 首个实色、其余描边）。顺序按原版展示：外观 / 服饰 / 发型 / 场景 / 姿势 / 插件 / 资产；
 * 首项即列表「类型」列的主标签（场景优先规则由 `pickPrimary` 保持）。
 */
export function categoriesFromEntries(paths: readonly string[]): VarCategory[] {
  const flags = categoryFlagsFromEntries(paths)
  const order: [VarCategory, keyof typeof flags][] = [
    ['looks', 'appearance'],
    ['clothes', 'clothing'],
    ['hair', 'hair'],
    ['scene', 'scene'],
    ['pose', 'pose'],
    ['plugin', 'script'],
    ['assets', 'assets']
  ]
  const hit = order.filter(([, flag]) => flags[flag]).map(([category]) => category)
  return hit.length > 0 ? hit : ['other']
}

/** 列表主标签：场景优先于其他（含脚本的场景包仍标场景，与原版一致）。 */
function pickPrimary(flags: ReturnType<typeof categoryFlagsFromEntries>): VarCategory {
  if (flags.scene) return 'scene'
  if (flags.clothing) return 'clothes'
  if (flags.hair) return 'hair'
  if (flags.appearance) return 'looks'
  if (flags.pose) return 'pose'
  if (flags.assets) return 'assets'
  if (flags.script) return 'plugin'
  return 'other'
}

function categoryFlagsFromEntries(paths: readonly string[]) {
  const flags = {
    clothing: false,
    hair: false,
    appearance: false,
    pose: false,
    assets: false,
    script: false,
    scene: false
  }
  for (const raw of paths) {
    const path = raw.replace(/\\/g, '/').toLowerCase()
    // 原版 1.2.2 的 parseCategory 只判断 `entries.some(includes('Custom/Clothing/'))`，
    // 不要求 `.vam`：纯贴图覆盖包也会被标成服饰（服饰页的 textureOnly 条目）。
    if (!flags.clothing && path.startsWith('custom/clothing/')) flags.clothing = true
    if (!flags.hair && path.startsWith('custom/hair/')) flags.hair = true
    if (
      !flags.appearance &&
      (path.startsWith('custom/atom/person/appearance/') ||
        path.startsWith('custom/atom/person/skin/')) &&
      path.endsWith('.vap')
    ) {
      flags.appearance = true
    }
    if (
      !flags.pose &&
      ((path.startsWith('custom/atom/person/pose/') && path.endsWith('.vap')) ||
        (path.startsWith('saves/presets/pose/') && path.endsWith('.vap')))
    ) {
      flags.pose = true
    }
    if (!flags.assets && (path.startsWith('custom/assets/') || path.endsWith('.assetbundle'))) {
      flags.assets = true
    }
    if (
      !flags.script &&
      path.startsWith('custom/scripts/') &&
      (path.endsWith('.cs') || path.endsWith('.dll'))
    ) {
      flags.script = true
    }
    if (
      !flags.scene &&
      (path.startsWith('saves/scene/') ||
        path.startsWith('saves/person/') ||
        path.startsWith('custom/subscene/'))
    ) {
      flags.scene = true
    }
  }
  return flags
}

/**
 * 展示类型：优先条目路径（最可靠），读不到条目时退回 `contentList` 顶层词。
 * `contentList` 含 `Custom` 又拿不到条目 → 「其他」而不是乱猜。
 */
export function resolveVarCategory(
  contentTypes: readonly string[],
  entryPaths?: readonly string[]
): VarCategory {
  if (entryPaths && entryPaths.length > 0) {
    const fromEntries = categoryFromEntries(entryPaths)
    // 条目里什么都没命中（例如纯 meta.json 包）时再退回 contentList
    if (fromEntries !== 'other') return fromEntries
  }
  return categoryFromContentList(contentTypes) ?? 'other'
}

/** 全部类型（原版 `categoryList`）；首项为主标签。 */
export function resolveVarCategories(
  contentTypes: readonly string[],
  entryPaths?: readonly string[]
): VarCategory[] {
  if (entryPaths && entryPaths.length > 0) {
    const fromEntries = categoriesFromEntries(entryPaths)
    // 条目里什么都没命中（例如纯 meta.json 包）时再退回 contentList
    if (!(fromEntries.length === 1 && fromEntries[0] === 'other')) return fromEntries
  }
  const fromList = categoryFromContentList(contentTypes)
  return fromList ? [fromList] : ['other']
}
