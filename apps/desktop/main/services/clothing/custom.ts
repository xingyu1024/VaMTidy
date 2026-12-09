import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import {
  isRecord,
  type ClothingItem,
  type ClothingLooseResult,
  type SceneClothingRef
} from '@vamtidy/contracts'
import { parseVamMetadata } from '@vamtidy/vam-formats'
import { readClothingPrefs } from './prefs'

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/**
 * 散装服饰与场景引用（alignment-plan A7 第 4 项）。
 *
 * 「散装」= 游戏目录 `Custom/Clothing/<性别>/<作者>/<物品>/` 下的 `.vam`，
 * 不装在 VAR 里。实测本机 `F:/VAM/Custom/Clothing` 只有 **16 个 `.vam`、0 个 `.vap`**，
 * 所以这条路径是**补充**：索引主体永远是 VAR。
 *
 * 「场景引用」= 场景 JSON 里 Person atom 的 `geometry` storable：
 *
 * ```json
 * { "id":"geometry", "clothing":[
 *     { "id":"Skippy.Skippy_Cum.2:/Custom/Clothing/Male/Skippy/Cum/Gens.vam",
 *       "internalId":"Skippy:Gens_M1", "enabled":"true" } ] }
 * ```
 *
 * `id` 是**引用时的包路径**（包可能已经升级/改名），`internalId` 才是身份。
 * 所以匹配一律按 `internalId` 的小写形式（与 `.vam` 的 `uid` 同空间），
 * 不看 `id` —— 原版按路径匹配会漏掉所有升级过包名的引用。
 */

/** 与服务层返回形状一致；契约类型是渲染层的唯一事实源。 */
export type LooseClothingResult = ClothingLooseResult

/**
 * 从场景 JSON 文本里抽出全部服饰引用（去重，按 internalId）。
 *
 * 只认 `id === 'geometry'` 的 storable —— 实测场景里服饰只出现在这里，
 * `Skynet:*:plugin#…` 那类 storables 是插件配置，不是引用。
 */
function collectRefs(storables: unknown, out: Map<string, SceneClothingRef>): void {
  if (!Array.isArray(storables)) return
  for (const storable of storables) {
    if (!isRecord(storable) || storable.id !== 'geometry') continue
    const list = storable.clothing
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (!isRecord(entry)) continue
      const internalId = typeof entry.internalId === 'string' ? entry.internalId.trim() : ''
      // 原版内置服饰（Tank Top / Shorts）没有 internalId，只有一个显示名，
      // 不是库内资产，跳过。
      if (!internalId) continue
      const key = internalId.toLowerCase()
      if (out.has(key)) continue
      out.set(key, {
        packagePath: typeof entry.id === 'string' ? entry.id : '',
        internalId,
        enabled: entry.enabled === 'true' || entry.enabled === true
      })
    }
  }
}

function parseRefs(text: string, rootStorables: boolean): SceneClothingRef[] {
  let doc: unknown
  try {
    doc = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return []
  }
  if (!isRecord(doc)) return []
  const out = new Map<string, SceneClothingRef>()
  if (rootStorables) collectRefs(doc.storables, out)
  if (Array.isArray(doc.atoms)) {
    for (const atom of doc.atoms) {
      if (isRecord(atom)) collectRefs(atom.storables, out)
    }
  }
  return [...out.values()]
}

export function parseSceneClothingRefs(text: string): SceneClothingRef[] {
  return parseRefs(text, false)
}

/**
 * 本地服装预设（`Custom/Atom/Person/Clothing/*.vap`）的根对象没有 `atoms`，
 * 服饰直接挂在 `storables` 下；与场景共用同一套 geometry 解析。
 */
export function parsePresetClothingRefs(text: string): SceneClothingRef[] {
  return parseRefs(text, true)
}

/**
 * 用已知身份集合匹配场景引用。
 *
 * 返回三组：`matched`（库内存在）、`missing`（库内没有）、`disabled`（场景里关掉了，
 * 仍然列出但不计入缺失 —— 用户看到的是「这条引用存在」而不是「你缺一个包」）。
 */
export function matchSceneClothing(
  refs: SceneClothingRef[],
  knownUidKeys: ReadonlySet<string>
): {
  matched: SceneClothingRef[]
  missing: SceneClothingRef[]
  disabled: SceneClothingRef[]
} {
  const matched: SceneClothingRef[] = []
  const missing: SceneClothingRef[] = []
  const disabled: SceneClothingRef[] = []
  for (const ref of refs) {
    if (!ref.enabled) disabled.push(ref)
    else if (knownUidKeys.has(ref.internalId.toLowerCase())) matched.push(ref)
    else missing.push(ref)
  }
  return { matched, missing, disabled }
}

/** 递归统计目录字节数（散装服饰的体积归因用，读盘但不解包）。 */
async function folderBytes(dir: string): Promise<number> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    const child = join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await folderBytes(child)
    } else if (entry.isFile()) {
      const info = await stat(child).catch(() => null)
      if (info) total += info.size
    }
  }
  return total
}

export async function parseLooseClothing(gameRoot: string): Promise<LooseClothingResult> {
  const clothingRoot = join(gameRoot, 'Custom', 'Clothing')
  const items: ClothingItem[] = []
  let invalid = 0

  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const vams = entries.filter(
      (entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.vam')
    )
    if (vams.length > 0) {
      const relDir = relative(gameRoot, dir).split(sep).join('/')
      const parts = relDir.split('/')
      // Custom/Clothing/<性别>/<作者>/<物品>
      if (parts.length >= 5) {
        const target = vams[0]
        let meta
        try {
          const text = await readFile(join(dir, target.name), 'utf8')
          meta = parseVamMetadata(text)
        } catch {
          meta = null
        }
        if (!meta) {
          invalid += 1
        } else {
          const imageByStem = new Map<string, string>()
          for (const entry of entries) {
            if (!entry.isFile() || !/\.(png|jpe?g)$/i.test(entry.name)) continue
            imageByStem.set(stemOf(entry.name).toLowerCase(), entry.name)
          }
          const variants = entries
            .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.vap'))
            .map((entry) => {
              const image = imageByStem.get(stemOf(entry.name).toLowerCase())
              return {
                internalPath: `${relDir}/${entry.name}`,
                name: entry.name.replace(/\.vap$/i, ''),
                ...(image ? { thumbnailPath: `${relDir}/${image}` } : {})
              }
            })
            .sort((a, b) => a.name.localeCompare(b.name))
          const vamPath = `${relDir}/${target.name}`
          const prefs = await readClothingPrefs(gameRoot, vamPath)
          // 散装目录没有 ZIP 中央目录可查体积，只能逐目录 stat；缩略图按 `.vam`
          // 同名主干配对（与包内 extractVamItems 同一规则）。
          const stem = stemOf(target.name).toLowerCase()
          const sameStemImage = imageByStem.get(stem)
          const thumbName =
            sameStemImage ??
            [...imageByStem.entries()].find(([key]) => /thumb|preview/.test(key))?.[1] ??
            imageByStem.values().next().value
          items.push({
            varPath: dir,
            internalPath: relDir,
            category: 'Clothing',
            name: meta.displayName.trim() || parts[4],
            creator: meta.creatorName.trim() || parts[3],
            gender: meta.gender ?? parts[2],
            builtinTags: [meta.gender ?? parts[2]],
            userTags: prefs.found ? prefs.userTags : [],
            ...(prefs.found && prefs.replaceBuiltInTags ? { replaceBuiltInTags: true } : {}),
            uid: meta.uid,
            uidKey: meta.uidKey,
            rawTags: meta.tags,
            ...(meta.itemType ? { itemType: meta.itemType } : {}),
            vamPath,
            source: 'custom',
            sizeBytes: await folderBytes(dir),
            ...(thumbName ? { thumbnailPath: `${relDir}/${thumbName}` } : {}),
            ...(variants.length > 0 ? { variants } : {})
          })
        }
      }
    }

    for (const entry of entries) {
      if (entry.isDirectory()) await walk(join(dir, entry.name))
    }
  }

  const exists = await stat(clothingRoot).then(
    (value) => value.isDirectory(),
    () => false
  )
  if (exists) await walk(clothingRoot)
  return { items, invalid }
}

/** 从磁盘读一个场景/预设 JSON 并抽出服饰引用。 */
export async function readSceneClothingRefs(
  filePath: string,
  maxBytes = 32 * 1024 * 1024
): Promise<SceneClothingRef[]> {
  const info = await stat(filePath)
  if (!info.isFile() || info.size > maxBytes) return []
  const text = await readFile(filePath, 'utf8')
  return parseSceneClothingRefs(text)
}
