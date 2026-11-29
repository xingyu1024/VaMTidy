/**
 * 服饰条目纯解析（零 electron 依赖）。
 *
 * VaM 服饰资产约定路径：`Custom/Clothing/<性别>/<作者>/<物品名>/<文件>`。
 * 索引以「物品目录」为一条服饰条目（一个目录 = 一件服饰），缩略图取目录内
 * 第一张图片。仅依赖中央目录路径列表，不需要解包读内容。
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
}

const CLOTHING_PREFIX = 'custom/clothing/'
const IMAGE_RE = /\.(png|jpe?g)$/i

/** 路径是否落在服饰目录内。 */
export function isClothingPath(path: string): boolean {
  return path.toLowerCase().startsWith(CLOTHING_PREFIX)
}

/** VAR 是否含服饰资产。 */
export function hasClothing(entries: ClothingPathEntry[]): boolean {
  return entries.some((entry) => isClothingPath(entry.path))
}

/**
 * 从中央目录路径列表提取服饰条目（按物品目录去重）。
 *
 * 目录层级不足 5 段（Custom/Clothing/性别/作者/物品）的散文件忽略。
 * 缩略图优先文件名含 thumb/preview 者，否则取目录内第一张图片。
 */
export function extractClothingItems(entries: ClothingPathEntry[]): ExtractedClothingItem[] {
  const byFolder = new Map<string, ExtractedClothingItem & { images: string[] }>()

  for (const entry of entries) {
    if (!isClothingPath(entry.path)) continue
    const parts = entry.path.split('/')
    if (parts.length < 6) continue // 目录(5 段) + 至少一个文件
    const folder = parts.slice(0, 5).join('/')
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