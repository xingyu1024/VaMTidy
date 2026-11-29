import { stat } from 'node:fs/promises'
import type { PresetEntry } from '@vamtidy/contracts'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('PresetPage')

/** 预设文件（.json / .vap / 场景内嵌），由 preset:* 通道服务。 */
export function registerPresetHandlers(): void {
  handle(CHANNEL.presetGetThumbnail, () => null)
  handle(CHANNEL.presetGetThumbnailBase64, () => null)
  handle(CHANNEL.presetGetBase64, () => null)

  handle(CHANNEL.presetGetBirthtime, async (_e, filePath: string): Promise<number | null> => {
    try {
      const s = await stat(filePath)
      return s.birthtimeMs
    } catch {
      return null
    }
  })

  handle(CHANNEL.presetGetModifiedtime, async (_e, filePath: string): Promise<number | null> => {
    try {
      const s = await stat(filePath)
      return s.mtimeMs
    } catch {
      return null
    }
  })

  handle(CHANNEL.presetDelete, () => false)
  handle(CHANNEL.presetCopy, () => false)
  handle(CHANNEL.presetCopyPackages, () => ({ copied: 0, failed: 0 }))
  handle(CHANNEL.presetCopyWithDialog, () => null)

  log.info('preset 通道已注册')
}

export type { PresetEntry }
