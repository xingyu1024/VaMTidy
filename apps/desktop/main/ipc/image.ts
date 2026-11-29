import { readFile, stat } from 'node:fs/promises'
import { CHANNEL, AppError, ERROR_CODE, type ThumbnailResult } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('CommonHandler')

/**
 * 缩略图压缩。
 *
 * 约束：本仓不引入原生图像库（sharp / canvas），避免破坏「无原生模块」的构建前提。
 * 因此策略是「按需降级」：文件已小于阈值直接返回；否则明确抛 notImplemented，
 * 由调用方退化到原图展示。这样不会静默产生错误尺寸的图。
 */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff])

/** 从文件头判断 mime，避免信任扩展名。 */
export function detectImageMime(buffer: Buffer): 'image/png' | 'image/jpeg' | null {
  if (buffer.subarray(0, 4).equals(PNG_SIG)) return 'image/png'
  if (buffer.subarray(0, 3).equals(JPEG_SIG)) return 'image/jpeg'
  return null
}

export function registerImageHandlers(): void {
  handle(
    CHANNEL.imageCompressThumbnail,
    async (_e, filePath: string, maxBytes = 512 * 1024): Promise<ThumbnailResult> => {
      const info = await stat(filePath)
      const buffer = await readFile(filePath)
      const mime = detectImageMime(buffer)
      if (!mime) {
        throw new AppError(ERROR_CODE.badFormat, `不是可识别的图像：${filePath}`)
      }
      if (info.size <= maxBytes) {
        return { base64: buffer.toString('base64'), mime }
      }
      log.warn('缩略图超过阈值但未压缩（无原生图像库）', { filePath, size: info.size })
      throw new AppError(
        ERROR_CODE.notImplemented,
        '缩略图压缩需要原生图像库，本构建未包含',
        '请直接使用原图，或等待后续版本提供压缩能力'
      )
    }
  )

  log.info('image 通道已注册')
}
