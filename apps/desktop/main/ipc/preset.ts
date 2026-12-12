import { copyFile, mkdir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { nativeImage, shell } from 'electron'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { assertInsideAny } from '../util/path-guard'
import { getGameRoots } from '../store'
import { copyFileAbortable, trashPresetFiles, type TrashDeps } from '../services/fs-transfer'
import { resolvePresetThumbnail } from '../services/preset/thumbnail'
import {
  presetDependencyExportDir,
  presetDependencyTarget,
  presetExportDir
} from '../services/preset/export-paths'
import { createLogger } from '../log'

const log = createLogger('PresetPage')

/** 原版 `getBase64` 接受的扩展；其它文件一律返回空串。 */
const IMAGE_EXTENSIONS: Record<string, true> = {
  jpg: true,
  jpeg: true,
  png: true
}

/** 原版语义：按质量 80 转成 JPEG data URL；读不到或解码失败返回空串。 */
async function imageDataUrl(filePath: string): Promise<string> {
  const extension = extname(filePath).slice(1).toLowerCase()
  if (!IMAGE_EXTENSIONS[extension]) return ''
  try {
    const image = nativeImage.createFromPath(filePath)
    if (image.isEmpty()) return ''
    const jpeg = image.toJPEG(80)
    return jpeg.length > 0 ? `data:image/jpeg;base64,${jpeg.toString('base64')}` : ''
  } catch {
    return ''
  }
}

/** 预设文件（.json / .vap / 场景内嵌），由 preset:* 通道服务。 */
export function registerPresetHandlers(): void {
  handle(CHANNEL.presetGetThumbnail, async (_e, filePath: string) =>
    resolvePresetThumbnail(filePath)
  )
  handle(CHANNEL.presetGetThumbnailBase64, async (_e, filePath: string) => {
    const thumbnail = await resolvePresetThumbnail(filePath)
    return thumbnail ? imageDataUrl(thumbnail) : null
  })
  handle(CHANNEL.presetGetBase64, async (_e, filePath: string) => imageDataUrl(filePath))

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

  /**
   * 删除预设（alignment-plan A2）。
   *
   * 对齐 1.2.2 `PresetService.deletePreset`：主体与同名缩略图（`.jpg/.jpeg/.png`）
   * 一起进回收站，可恢复；必须过库根守卫——预设位于 `Custom/` 或 `Saves/` 下。
   * 原版返回布尔值：全部成功 `true`。
   */
  const trashDeps: TrashDeps = { trashItem: (target) => shell.trashItem(target) }
  handle(CHANNEL.presetDelete, async (_e, filePaths: string | string[]) => {
    const targets = Array.isArray(filePaths) ? filePaths : [filePaths]
    let ok = targets.length > 0
    for (const target of targets) {
      try {
        assertInsideAny(getGameRoots(), target, '删除预设')
        if (!(await trashPresetFiles(target, trashDeps))) ok = false
      } catch (error) {
        ok = false
        log.warn('预设删除失败', { target, error: (error as Error).message })
      }
    }
    return ok
  })

  /**
   * 复制预设到 `<targetDir>/presets-export/`（对齐 1.2.2 `PresetService.copyPreset`）。
   *
   * 源必须过库根守卫；**目标不设限**——导出本来就要能写到库外（用户自己选的目录）。
   * 走 `fs-transfer` 的 `copyFileAbortable`：预设旁边通常带同名缩略图，
   * 大 `.vap` 也可能几十 MB，用流式复制才能中断（`copyFile` 不行）。
   */
  handle(CHANNEL.presetCopy, async (_e, filePaths: string | string[], targetDir: string) => {
    const sources = Array.isArray(filePaths) ? filePaths : [filePaths]
    if (!targetDir) return { copied: 0, failed: sources.length }
    const exportDir = presetExportDir(targetDir)
    let copied = 0
    let failed = 0
    for (const source of sources) {
      try {
        assertInsideAny(getGameRoots(), source, '预设复制源')
        await mkdir(exportDir, { recursive: true })
        const destination = join(exportDir, basename(source))
        await copyFileAbortable(source, destination)
        copied += 1
        // 同名缩略图一并带上（原版复制预设时同样处理）
        const thumb = source.replace(/\.(vap|json)$/i, '')
        for (const ext of ['.jpg', '.png']) {
          try {
            await copyFile(`${thumb}${ext}`, join(exportDir, `${basename(thumb)}${ext}`))
          } catch {
            // 没有缩略图是常态
          }
        }
      } catch (error) {
        failed += 1
        log.warn('预设复制失败', { source, error: (error as Error).message })
      }
    }
    return { copied, failed }
  })

  /**
   * 连同预设引用的 VAR 一起复制（对齐 1.2.2 `PresetService.copyPresetsPackages`）。
   *
   * 原版实测：把每个源文件复制到 `<targetDir>/presets-export/dependencies/`，
   * 任一个失败即整体返回 `false`，全部成功返回 `true`。它**只复制传入的文件**
   * （调用方传的是预设引用的 VAR 清单），不解析预设内容、也不移动原库文件。
   */
  handle(
    CHANNEL.presetCopyPackages,
    async (_e, filePaths: string | string[], targetDir: string) => {
      const sources = Array.isArray(filePaths) ? filePaths : [filePaths]
      if (!targetDir) return false
      const dependenciesDir = presetDependencyExportDir(targetDir)
      let ok = true
      for (const source of sources) {
        try {
          assertInsideAny(getGameRoots(), source, '预设复制源')
          await mkdir(dependenciesDir, { recursive: true })
          await copyFileAbortable(source, presetDependencyTarget(targetDir, source))
        } catch (error) {
          ok = false
          log.warn('预设（含包）复制失败', { source, error: (error as Error).message })
        }
      }
      return ok
    }
  )

  /** 选目录后复制（无 UI 时直接返回 null，由渲染层先选目录再调 `preset.copy`）。 */
  handle(CHANNEL.presetCopyWithDialog, async () => {
    const { dialog } = await import('electron')
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  log.info('preset 通道已注册')
}
