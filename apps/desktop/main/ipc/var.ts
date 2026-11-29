import { stat } from 'node:fs/promises'
import { join, basename } from 'node:path'
import type { VarMeta, VarPackageInfo, ThumbnailResult } from '@vamtidy/contracts'
import { CHANNEL } from '@vamtidy/contracts'
import { parseVarFileName } from '@vamtidy/vam-formats'
import { handle } from './router'
import { createLogger } from '../log'
import { getVamManifestCache, readZipEntries, zipPool } from '../services/vam-index'

export { readZipEntries } from '../services/vam-index'

const log = createLogger('PresetHandler')

/**
 * VAR 包读取。
 *
 * VAR 本质是 zip。1.2.2 用 node-stream-zip 读包内 meta.json / 缩略图。
 * 这里只做：包名解析 + 中央目录定位 + 单条目读取；完整解包留给后续轮次。
 */

async function readZipEntry(filePath: string, entryName: string): Promise<Buffer> {
  const reader = await zipPool.acquire(filePath)
  try {
    return await reader.read(entryName)
  } finally {
    zipPool.release(reader)
  }
}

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
  const metaEntry = manifest.entries.find((e) => e.path.toLowerCase().endsWith('meta.json'))
  if (!metaEntry) return null

  try {
    const data = await readZipEntry(filePath, metaEntry.path)
    return parseJsonText(data.toString('utf8')) as VarMeta
  } catch (err) {
    log.warn(`meta.json 解析失败：${filePath}`, err)
    return null
  }
}

export async function describeVar(filePath: string): Promise<VarPackageInfo | null> {
  const id = parseVarFileName(filePath)
  if (!id) return null
  const s = await stat(filePath)
  const meta = await readVarMeta(filePath)
  return {
    ...id,
    filePath,
    fileName: basename(filePath),
    size: s.size,
    mtime: s.mtimeMs,
    contentTypes: meta?.contentList ?? [],
    isSymlink: s.isSymbolicLink(),
    isAddon: filePath.toLowerCase().includes('addonpackages')
  }
}

/** 读取包内第一张缩略图，返回 base64。 */
export async function readVarThumbnail(filePath: string): Promise<ThumbnailResult | null> {
  const entries = await readZipEntries(filePath)
  const candidate = entries.find(
    (e) => /(^|\/)(screenshot|thumbnail)\.(png|jpe?g)$/i.test(e.name) || /\.(png|jpe?g)$/i.test(e.name)
  )
  if (!candidate) return null

  const data = await readZipEntry(filePath, candidate.name)
  const mime = /\.png$/i.test(candidate.name) ? 'image/png' : 'image/jpeg'
  return { base64: data.toString('base64'), mime }
}

export function registerVarHandlers(): void {
  handle(CHANNEL.varParse, async (_e, filePath: string) => describeVar(filePath))

  handle(CHANNEL.varGetContent, async (_e, filePath: string) => {
    const entries = await readZipEntries(filePath)
    return entries.map((e) => ({ path: e.name, size: e.size }))
  })

  handle(CHANNEL.varGetThumbnail, async (_e, filePath: string) => readVarThumbnail(filePath))

  handle(CHANNEL.varGetThumbnailWithPath, async (_e, filePath: string) => {
    const thumb = await readVarThumbnail(filePath)
    return thumb ? { ...thumb, source: filePath } : null
  })

  handle(CHANNEL.varGetThumbnailPathOnly, async (_e, filePath: string) => {
    const entries = await readZipEntries(filePath)
    const candidate = entries.find((e) => /\.(png|jpe?g)$/i.test(e.name))
    return candidate ? join(filePath, candidate.name) : null
  })

  handle(CHANNEL.varGetImageInternal, async (_e, filePath: string, internalPath: string) => {
    const data = await readZipEntry(filePath, internalPath)
    return { base64: data.toString('base64') }
  })

  handle(CHANNEL.varGetAllImages, async (_e, filePath: string) => {
    const entries = await readZipEntries(filePath)
    return entries.filter((e) => /\.(png|jpe?g)$/i.test(e.name)).map((e) => e.name)
  })

  handle(CHANNEL.varScanMorphFingerprints, () => [])
  handle(CHANNEL.varHashMorphVmb, () => null)

  log.info('var 通道已注册')
}
