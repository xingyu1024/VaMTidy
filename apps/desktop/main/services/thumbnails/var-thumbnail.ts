import { basename } from 'node:path'
import type { ThumbnailResult } from '@vamtidy/contracts'
import { readZipEntry, readZipEntriesCached } from '../vam-index'
import {
  compressThumbnail,
  DEFAULT_THUMBNAIL_MAX_BYTES,
  detectImageMime,
  pickThumbnailEntry
} from '.'

/**
 * VAR 包内缩略图（B3）：选图 + 按需压缩。
 *
 * 原版 `var.getThumbnail` 返回包内第一张 PNG/JPEG 的原始字节。实测真实库中
 * 首图常常是贴图（`Eyes_LightBrown.png` 之类），且 p90 942 KB、最大 75.7 MB。
 * 本仓按用户选定的 `pick-and-compress`：
 * 1. 用 `pickThumbnailEntry` 优先挑封面而不是贴图；
 * 2. 超过 512 KB 的解码后缩到 256px 长边、转 WebP q72；
 * 3. 解码失败/超大/非 PNG/JPEG 时**回退原图**，绝不因一张坏图让列表报错。
 */
export async function readVarThumbnail(
  filePath: string,
  maxBytes = DEFAULT_THUMBNAIL_MAX_BYTES
): Promise<ThumbnailResult | null> {
  const entries = await readZipEntriesCached(filePath)
  const packageStem = basename(filePath).replace(/\.var$/i, '')
  const picked = pickThumbnailEntry(
    entries.map((entry) => ({ path: entry.name, size: entry.size })),
    packageStem
  )
  if (!picked) return null

  const data = await readZipEntry(filePath, picked.path)
  // 文件头优先；识别不了时按扩展名保持原版行为（坏图也返回字节，压缩再失败会回退）。
  const mime =
    detectImageMime(data) ?? (/\.png$/i.test(picked.path) ? 'image/png' : 'image/jpeg')

  const original: ThumbnailResult = { base64: data.toString('base64'), mime }
  if (data.byteLength <= maxBytes) return original

  const compressed = await compressThumbnail(data, mime === 'image/png' ? 'png' : 'jpeg')
  return compressed ?? original
}
