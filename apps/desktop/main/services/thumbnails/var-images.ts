import { nativeImage } from 'electron'
import type { VarImageEntry } from '@vamtidy/contracts'
import { readZipEntriesCached, zipPool } from '../vam-index'
import { shouldIncludeVarImage } from './var-image-filter'

/** 原版 `toJpegDataUrl` 的默认质量。 */
const JPEG_QUALITY = 80

/**
 * 包内图片列表（对齐 1.2.2 `var:get-all-images`）。
 *
 * 原版实现（main bundle 实测）：
 * - 只筛 `.jpg` 条目；
 * - 每张解码后按 `width*height <= 1280*720` 与 `width <= height*3` 过滤；
 * - 返回 `{ path, data }`，`data` 为 JPEG（q80）data URL。
 *
 * 单张图片读取/解码失败直接跳过，不影响整个列表。
 */
export async function readVarImages(filePath: string): Promise<VarImageEntry[]> {
  const entries = await readZipEntriesCached(filePath)
  const images: VarImageEntry[] = []
  // 一次 acquire 读完整个包，避免 46 张图反复 open/close zip
  const reader = await zipPool.acquire(filePath)
  try {
    for (const entry of entries) {
      if (!entry.name.toLowerCase().endsWith('.jpg')) continue
      try {
        const buffer = await reader.read(entry.name)
        const image = nativeImage.createFromBuffer(buffer)
        if (image.isEmpty()) continue
        const { width, height } = image.getSize()
        if (!shouldIncludeVarImage(width, height)) continue
        const jpeg = image.toJPEG(JPEG_QUALITY)
        if (jpeg.length === 0) continue
        images.push({
          path: entry.name,
          data: `data:image/jpeg;base64,${jpeg.toString('base64')}`
        })
      } catch {
        // 单张坏图不打断列表（原版同样 continue）
      }
    }
  } finally {
    zipPool.release(reader)
  }
  return images
}
