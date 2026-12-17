import { stat } from 'node:fs/promises'
import { join, basename } from 'node:path'
import type { VarMeta, VarPackageInfo } from '@vamtidy/contracts'
import { CHANNEL } from '@vamtidy/contracts'
import {
  parseVarFileName,
  pickMetaCreateTime,
  resolveVarCategories,
  resolveVarCategory
} from '@vamtidy/vam-formats'
import { handle } from './router'
import { createLogger } from '../log'
import {
  getVamManifestCache,
  readZipEntry,
  readZipEntriesCached,
  readZipEntryPathsCached
} from '../services/vam-index'
import { pickThumbnailEntry } from '../services/thumbnails'
import { readVarImages } from '../services/thumbnails/var-images'
import { readVarThumbnail } from '../services/thumbnails/var-thumbnail'
import { listMorphPackages } from '../services/morph/scan'
import { hashMorphVmb, scanMorphFingerprints } from '../services/morph/duplicates'

export { readZipEntries } from '../services/vam-index'

const log = createLogger('PresetHandler')

/** 单条目文本返回上限：`.vam` 实测 150–200 字节，1 MB 已覆盖所有正常元数据。 */
const MAX_TEXT_BYTES = 1024 * 1024

/**
 * VAR 包读取。
 *
 * VAR 本质是 zip。1.2.2 用 node-stream-zip 读包内 meta.json / 缩略图。
 * 这里只做：包名解析 + 中央目录定位 + 单条目读取；完整解包留给后续轮次。
 */

/**
 * 解析 JSON 文本，容忍 UTF-8 BOM。
 *
 * 实测：真实库里相当一部分包（社区工具导出）的 meta.json 以 BOM 开头，
 * 直接 `JSON.parse` 会抛 `Unexpected token '﻿'`，导致这些包的作者/类型/
 * 依赖全部丢失。Node 的 JSON.parse 不接受 BOM，必须先剥掉。
 */
export function parseJsonText(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, ''))
}

/** 命中包内 meta.json 并解析。 */
export async function readVarMeta(filePath: string): Promise<VarMeta | null> {
  const manifest = await getVamManifestCache().get(filePath)
  const metaEntry = findMetaEntry(manifest)
  if (!metaEntry) return null

  try {
    const data = await readZipEntry(filePath, metaEntry.path)
    return parseJsonText(data.toString('utf8')) as VarMeta
  } catch (err) {
    log.warn(`meta.json 解析失败：${filePath}`, err)
    return null
  }
}

/** 清单里的 meta.json 条目（原版「创建时间」= 该条目的 zip 修改时间）。 */
function findMetaEntry(manifest: {
  entries: { path: string; size: number; crc: number; time?: number }[]
}) {
  return manifest.entries.find((e) => e.path.toLowerCase().endsWith('meta.json'))
}

export async function describeVar(filePath: string): Promise<VarPackageInfo | null> {
  const id = parseVarFileName(filePath)
  if (!id) return null
  const s = await stat(filePath)
  const meta = await readVarMeta(filePath)
  // 没有 meta.json 的包不是可解析的 VaM 包：返回 null，让索引写 Failed 并保留文件名。
  if (!meta) return null
  const contentTypes = meta.contentList ?? []
  // 原版 `parseVar` 分别调用 `getCategory` 与 `getCategoryList`：
  // - `category` 是列表主标签（parseCategory：Looks 要求男女变形目录同时存在、Clothes/Hair 被场景排除…）；
  // - `categoryList` 是抽屉头部多标签（parseCategoryList：Looks 命中任一性别即可，无 exclusive）。
  // 两者不能共用一个数组，否则多标签包的主标签会错成列表首项。
  let entryNames: string[] | undefined
  try {
    // 含目录条目：原版类型判定会命中空的 Morphs/female/ 等目录
    entryNames = await readZipEntryPathsCached(filePath)
  } catch {
    entryNames = undefined
  }
  const categories = resolveVarCategories(contentTypes, entryNames)
  const category = resolveVarCategory(contentTypes, entryNames)
  const dependenciesCount =
    meta.dependencies && typeof meta.dependencies === 'object'
      ? Object.keys(meta.dependencies).length
      : 0
  return {
    ...id,
    filePath,
    fileName: basename(filePath),
    size: s.size,
    mtime: s.mtimeMs,
    contentTypes,
    isSymlink: s.isSymbolicLink(),
    isAddon: filePath.toLowerCase().includes('addonpackages'),
    category,
    categoryList: categories,
    dependenciesCount,
    // 原版「创建时间」列 = 包内 meta.json 条目的 zip 时间；拿不到时退回文件 mtime
    createTime: pickMetaCreateTime(await getVamManifestCache().get(filePath), s.mtimeMs)
  }
}

export function registerVarHandlers(): void {
  handle(CHANNEL.varParse, async (_e, filePath: string) => describeVar(filePath))

  handle(CHANNEL.varGetContent, async (_e, filePath: string) => {
    const entries = await readZipEntriesCached(filePath)
    return entries.map((e) => ({ path: e.name, size: e.size }))
  })

  /**
   * 读包内单个文本条目。
   *
   * 用途：服饰页「原文」抽屉展示 `.vam` 原始 JSON。**限制返回体积**
   * ——包内可能有几十 MB 的 JSON（场景包），全塞给渲染层会卡死页面。
   * 超限返回 `{ truncated: true, text }`，由 UI 提示只显示前 N 字节。
   */
  handle(
    CHANNEL.varReadText,
    async (_e, filePath: string, entryName: string, maxBytes?: number) => {
      const limit = Math.min(Math.max(maxBytes ?? MAX_TEXT_BYTES, 1), MAX_TEXT_BYTES)
      const buffer = await readZipEntry(filePath, entryName)
      const slice = buffer.subarray(0, limit)
      return {
        text: slice.toString('utf8'),
        truncated: buffer.length > limit,
        byteLength: buffer.length
      }
    }
  )

  handle(CHANNEL.varGetThumbnail, async (_e, filePath: string) => readVarThumbnail(filePath))

  handle(CHANNEL.varGetThumbnailWithPath, async (_e, filePath: string) => {
    const thumb = await readVarThumbnail(filePath)
    return thumb ? { ...thumb, source: filePath } : null
  })

  handle(CHANNEL.varGetThumbnailPathOnly, async (_e, filePath: string) => {
    const entries = await readZipEntriesCached(filePath)
    const picked = pickThumbnailEntry(
      entries.map((entry) => ({ path: entry.name, size: entry.size })),
      basename(filePath).replace(/\.var$/i, '')
    )
    return picked ? join(filePath, picked.path) : null
  })

  handle(CHANNEL.varGetImageInternal, async (_e, filePath: string, internalPath: string) => {
    const data = await readZipEntry(filePath, internalPath)
    return { base64: data.toString('base64') }
  })

  handle(CHANNEL.varGetAllImages, (_e, filePath: string) => readVarImages(filePath))

  /**
   * 变形重复检测（对齐原版 `MorphDuplicateService`）。
   *
   * - `var.scanMorphFingerprints(varPath)`：只读中央目录，返回 `.vmb` 的 key/crc/size；
   * - `var.hashMorphVmb(varPath,key)`：按需读取单条目并计算 SHA-1；
   * - `var.listMorphPackages(root)`：列出库根下含人物变形的 VAR（A6 扫描入口）。
   */
  handle(CHANNEL.varScanMorphFingerprints, (_e, filePath: string) =>
    scanMorphFingerprints(filePath)
  )
  handle(CHANNEL.varHashMorphVmb, (_e, filePath: string, key: string) =>
    hashMorphVmb(filePath, key)
  )
  handle(CHANNEL.varListMorphPackages, (_e, root: string) => listMorphPackages(root))

  log.info('var 通道已注册')
}
