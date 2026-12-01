/**
 * 服饰条目纯解析（零 electron 依赖）。
 *
 * VaM 服饰资产约定路径：`Custom/Clothing/<性别>/<作者>/<物品目录>/<文件>`。
 *
 * **索引粒度是 `.vam`，不是目录** —— 这一点是实测推翻先前假设的结论：
 * 全库 3,890 个物品目录里，**749 个目录含多份 `.vam`**（最多 69 份，
 * `VL_13.Shoe_KIT2.1.var` 的 `Sh_KIT` 装了 69 个鞋部件）。每份 `.vam` 都是
 * 一个独立身份（独立 `uid` + 独立同名 `.vab/.vaj/.jpg`），按目录合并会把
 * 69 件鞋底/鞋跟压成 1 条，用户就看不到其余 68 件。
 *
 * 只有不读内容时（旧路径、纯贴图目录）才回落到目录粒度。
 */

export interface ClothingPathEntry {
  path: string
}

export interface ExtractedClothingItem {
  /** 物品目录相对路径，如 Custom/Clothing/Female/Creator/Item */
  internalPath: string
  name: string
  creator: string
  gender: string
  category: 'Clothing'
  thumbnailPath?: string
  /** 该条目的 `.vam` 在包内路径（按 `.vam` 粒度时有值） */
  vamPath?: string
  /** 该 `.vam` 的同名缩略图（`.jpg`/`.png` 主干相同），实测 54/54 命中 */
  vamThumbnailPath?: string
}

const CLOTHING_PREFIX = 'custom/clothing/'
const IMAGE_RE = /\.(png|jpe?g)$/i
const VAM_RE = /\.vam$/i
const VAP_RE = /\.vap$/i
/** 服饰目录最少段数：Custom/Clothing/性别/作者/物品 */
const MIN_DIR_SEGMENTS = 5

/** 路径是否落在服饰目录内。 */
export function isClothingPath(path: string): boolean {
  return path.toLowerCase().startsWith(CLOTHING_PREFIX)
}

/** VAR 是否含服饰资产。 */
export function hasClothing(entries: ClothingPathEntry[]): boolean {
  return entries.some((entry) => isClothingPath(entry.path))
}

/** 去掉扩展名与路径，只留文件名主干（保留原始大小写）。 */
function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/**
 * 从中央目录路径列表提取服饰条目（按物品目录去重）。
 *
 * 目录层级不足 5 段（Custom/Clothing/性别/作者/物品）的散文件忽略。
 * 缩略图优先文件名含 thumb/preview 者，否则取目录内第一张图片。
 *
 * 这是**不读内容时的兜底**：能读 `.vam` 就走 `extractVamItems`。
 */
export function extractClothingItems(entries: ClothingPathEntry[]): ExtractedClothingItem[] {
  const byFolder = new Map<string, ExtractedClothingItem & { images: string[] }>()

  for (const entry of entries) {
    if (!isClothingPath(entry.path)) continue
    const parts = entry.path.split('/')
    if (parts.length < MIN_DIR_SEGMENTS + 1) continue // 目录(5 段) + 至少一个文件
    const folder = parts.slice(0, MIN_DIR_SEGMENTS).join('/')
    const key = folder.toLowerCase()
    let item = byFolder.get(key)
    if (!item) {
      item = {
        internalPath: folder,
        name: parts[4],
        creator: parts[3],
        gender: parts[2],
        category: 'Clothing',
        images: []
      }
      byFolder.set(key, item)
    }
    if (IMAGE_RE.test(entry.path)) item.images.push(entry.path)
  }

  const items: ExtractedClothingItem[] = []
  for (const item of byFolder.values()) {
    const preferred = item.images.find((p) => /(thumb|preview)/i.test(p))
    const thumbnailPath = preferred ?? item.images[0]
    const { images: _images, ...rest } = item
    items.push(thumbnailPath ? { ...rest, thumbnailPath } : rest)
  }
  return items.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * 按 `.vam` 粒度提取条目 —— 一份 `.vam` 一条。
 *
 * 缩略图配对规则（实测 `VL_13.Shoe_KIT2.1.var` 54 份 `.vam` 全部命中）：
 * 同一目录下**文件名主干与 `.vam` 相同**的图片优先级最高；否则回落
 * 目录内 `thumb`/`preview` 图；再否则目录内第一张图。
 * 这一条很重要：Shoe_KIT 那样的目录里有 66 张图对应 54 件，随便取一张
 * 会让 54 件鞋部件共用同一个缩略图。
 *
 * `internalPath` 保持**物品目录**（同目录多个 `.vam` 共享它），条目唯一性
 * 由 `uid`（读得到时）或 `vamPath` 承担。
 */
export function extractVamItems(entries: ClothingPathEntry[]): ExtractedClothingItem[] {
  const imagesByFolder = new Map<string, string[]>()
  const vamsPerFolder = new Map<string, number>()
  for (const entry of entries) {
    if (!isClothingPath(entry.path) || !VAM_RE.test(entry.path)) continue
    const parts = entry.path.split('/')
    if (parts.length < MIN_DIR_SEGMENTS + 1) continue
    const key = parts.slice(0, MIN_DIR_SEGMENTS).join('/').toLowerCase()
    vamsPerFolder.set(key, (vamsPerFolder.get(key) ?? 0) + 1)
  }
  for (const entry of entries) {
    if (!isClothingPath(entry.path) || !IMAGE_RE.test(entry.path)) continue
    const parts = entry.path.split('/')
    if (parts.length < MIN_DIR_SEGMENTS + 1) continue
    const folder = parts.slice(0, MIN_DIR_SEGMENTS).join('/').toLowerCase()
    const bucket = imagesByFolder.get(folder)
    if (bucket) bucket.push(entry.path)
    else imagesByFolder.set(folder, [entry.path])
  }

  const items: ExtractedClothingItem[] = []
  for (const entry of entries) {
    if (!isClothingPath(entry.path) || !VAM_RE.test(entry.path)) continue
    const parts = entry.path.split('/')
    if (parts.length < MIN_DIR_SEGMENTS + 1) continue
    const folder = parts.slice(0, MIN_DIR_SEGMENTS).join('/')
    const fileStem = stemOf(entry.path)
    const images = imagesByFolder.get(folder.toLowerCase()) ?? []
    const sameStem = images.find((image) => stemOf(image).toLowerCase() === fileStem.toLowerCase())
    const preferred = sameStem ?? images.find((image) => /(thumb|preview)/i.test(image))
    const thumbnail = preferred ?? images[0]
    // 实测 7,317 个 `.vam` 里 3,699 个文件名与目录名不同（`女祭司/发簪.vam`）。
    // 目录里只有一件时目录名更有信息量（那是作者给整件的命名）；
    // 有多件时文件名才区分得开（`Sh_KIT_Heel_block_25_100` 等）。
    const single = (vamsPerFolder.get(folder.toLowerCase()) ?? 1) === 1
    items.push({
      internalPath: folder,
      name: single ? parts[4] : fileStem,
      creator: parts[3],
      gender: parts[2],
      category: 'Clothing',
      vamPath: entry.path,
      ...(thumbnail ? { vamThumbnailPath: thumbnail } : {}),
      ...(thumbnail ? { thumbnailPath: thumbnail } : {})
    })
  }
  return items.sort((a, b) =>
    (a.vamPath ?? a.internalPath).localeCompare(b.vamPath ?? b.internalPath)
  )
}

// ── .vam 元数据解析（alignment-plan A7 / C-1） ──────────────────────

/**
 * `.vam` 文件的真实结构（实测 `F:/VAM` 全库 7,341 个条目）：
 *
 * ```json
 * { "itemType":"ClothingFemale", "uid":"AWG:valent_crystal_xiehougen",
 *   "displayName":"", "creatorName":"AWG", "tags":"", "isRealItem":"true" }
 * ```
 *
 * 三个必须按实测处理的坑：
 * 1. `displayName` 经常是空串 → UI 必须回退目录名；
 * 2. `tags` 是**字符串**（`""`）而不是数组，74% 为空 → 不能当筛选主依据；
 * 3. **性别只存在于 `itemType`**，`.vam` 里没有独立字段；且有 105/7,341 个条目
 *    `itemType` 与所在路径矛盾（如 `Male/` 目录下放 `ClothingFemale`），
 *    所以路径只能作回退。
 */
export interface VamMetadata {
  uid: string
  /** `ClothingFemale` / `ClothingMale`；缺失时为 null */
  itemType: string | null
  /** 原始 `displayName`，可能是空串 */
  displayName: string
  /** 原始 `creatorName`，可能是空串 */
  creatorName: string
  /** 原始 `tags` 字符串（不是数组），可能是空串 */
  tags: string
  /** `uid.toLowerCase()`，去重主键（实测 7 例仅大小写不同的身份分歧） */
  uidKey: string
  /** 从 `itemType` 推出的性别；无法判断时为 null */
  gender: 'Female' | 'Male' | null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 解析 `.vam` 文本。
 *
 * 返回 `null` 表示这不是一个可用的 `.vam`（非法 JSON / 缺 uid）。
 * **不抛错**：真实库里存在畸形条目，一个坏条目不该中断整包索引。
 */
export function parseVamMetadata(text: string): VamMetadata | null {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const uid = asString(record.uid).trim()
  if (!uid) return null

  const itemType = asString(record.itemType).trim() || null
  const gender: VamMetadata['gender'] =
    itemType === 'ClothingFemale'
      ? 'Female'
      : itemType === 'ClothingMale'
        ? 'Male'
        : null

  return {
    uid,
    itemType,
    displayName: asString(record.displayName),
    creatorName: asString(record.creatorName),
    tags: asString(record.tags),
    uidKey: uid.toLowerCase(),
    gender
  }
}

/**
 * 从一个 VAR 的中央目录条目里挑出需要读内容的 `.vam`。
 *
 * 返回 `{ internalPath, folder }`：`folder` 是物品目录（用来回退显示名），
 * 因为 `.vam` 常常 `displayName` 为空。
 */
export function listVamEntries(
  entries: ClothingPathEntry[]
): { internalPath: string; folder: string }[] {
  const out: { internalPath: string; folder: string }[] = []
  for (const entry of entries) {
    const lower = entry.path.toLowerCase()
    if (!lower.startsWith(CLOTHING_PREFIX) || !lower.endsWith('.vam')) continue
    const parts = entry.path.split('/')
    if (parts.length < 5) continue
    out.push({ internalPath: entry.path, folder: parts.slice(0, parts.length - 1).join('/') })
  }
  return out
}

/**
 * 找出某一份 `.vam` 的 `.vap` 变体（C-2）。
 *
 * 归属规则按实测命名约定（`Amine 80s Sporty Shorts.vam` →
 * `Amine 80s Sporty Shorts_Black.vap`）：**变体主干 = `<vam 主干>_<变体名>`**，
 * 或与 `.vam` 主干完全相同（`.vap` 与 `.vam` 同名意味着无变体名）。
 *
 * 只按目录归属是不行的 —— 一个目录里可有 69 份 `.vam`，
 * 按目录会把整包 452 个 `.vap` 全挂到每一件上。
 */
export function listVariantEntries(
  entries: ClothingPathEntry[],
  vamPath: string
): { internalPath: string; name: string; thumbnailPath?: string }[] {
  const slash = vamPath.lastIndexOf('/')
  if (slash < 0) return []
  const folderPrefix = vamPath.slice(0, slash + 1).toLowerCase()
  const vamStem = stemOf(vamPath)
  const vamStemKey = vamStem.toLowerCase()
  // 实测变体图与 .vap 同主干：`..._Black.vap` ↔ `..._Black.jpg`。
  // 按目录共享一张图会让 452 个变体看起来一模一样，必须逐变体配对。
  const imageByStem = new Map<string, string>()
  for (const entry of entries) {
    const lower = entry.path.toLowerCase()
    if (!lower.startsWith(folderPrefix) || !IMAGE_RE.test(lower)) continue
    imageByStem.set(stemOf(entry.path).toLowerCase(), entry.path)
  }
  const out: { internalPath: string; name: string; thumbnailPath?: string }[] = []
  for (const entry of entries) {
    const lower = entry.path.toLowerCase()
    if (!lower.startsWith(folderPrefix) || !VAP_RE.test(lower)) continue
    const vapStem = stemOf(entry.path)
    const vapStemKey = vapStem.toLowerCase()
    if (vapStemKey !== vamStemKey && !vapStemKey.startsWith(`${vamStemKey}_`)) continue
    // 变体名保留原始大小写（`_Blue.vap` → `Blue`）
    const suffix = vapStemKey === vamStemKey ? vamStem : vapStem.slice(vamStem.length + 1)
    const thumbnailPath = imageByStem.get(vapStemKey)
    out.push({
      internalPath: entry.path,
      name: suffix,
      ...(thumbnailPath ? { thumbnailPath } : {})
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}
