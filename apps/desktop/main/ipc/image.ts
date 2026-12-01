import { readFile, stat } from 'node:fs/promises'
import { CHANNEL, AppError, ERROR_CODE, type ThumbnailResult } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'
import {
  compressThumbnail,
  DEFAULT_THUMBNAIL_MAX_BYTES,
  detectImageMime,
  MAX_THUMBNAIL_SOURCE_BYTES
} from '../services/thumbnails'

const log = createLogger('CommonHandler')

/**
 * 缩略图压缩（B3，用户选定 `pick-and-compress`）。
 *
 * 小于阈值直返原图；超过阈值走 `@jsquash/*`（WASM，无原生模块）缩到 256px
 * 长边 + WebP q72。解码失败或超过 32 MB 源图时回退原图，调用方永远拿到
 * 一张可显示的图，不会因压缩失败破坏列表。
 */
export function registerImageHandlers(): void {
  handle(
    CHANNEL.imageCompressThumbnail,
    async (
      _e,
      filePath: string,
      maxBytes = DEFAULT_THUMBNAIL_MAX_BYTES
    ): Promise<ThumbnailResult> => {
      const limit = Number.isFinite(maxBytes)
        ? Math.min(Math.max(Math.floor(maxBytes), 0), MAX_THUMBNAIL_SOURCE_BYTES)
        : DEFAULT_THUMBNAIL_MAX_BYTES
      const info = await stat(filePath)
      if (info.size > MAX_THUMBNAIL_SOURCE_BYTES) {
        throw new AppError(
          ERROR_CODE.badFormat,
          `图像过大（${Math.round(info.size / 1024 / 1024)} MB），不参与缩略图生成`,
          '请直接使用原图，或先离线压缩'
        )
      }
      const buffer = await readFile(filePath)
      const mime = detectImageMime(buffer)
      if (!mime) {
        throw new AppError(ERROR_CODE.badFormat, `不是可识别的图像：${filePath}`)
      }
      const original: ThumbnailResult = { base64: buffer.toString('base64'), mime }
      if (buffer.byteLength <= limit) return original

      const compressed = await compressThumbnail(buffer, mime === 'image/png' ? 'png' : 'jpeg')
      if (compressed) return compressed

      log.warn('缩略图压缩失败，回退原图', { filePath, size: info.size })
      return original
    }
  )

  log.info('image 通道已注册')
}
