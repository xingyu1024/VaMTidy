import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { nativeImage } from 'electron'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { assertInsideAny } from '../util/path-guard'
import { getGameRoots } from '../store'
import { copyFileAbortable } from '../services/fs-transfer'
import { resolvePresetThumbnail } from '../services/preset/thumbnail'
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
   * 回归：早前恒 `false`，按钮点了没反应。这里真的删，但必须过库根守卫——
   * 预设位于 `Custom/` 或 `Saves/` 下，绝不允许删库根之外的路径。
   */
  handle(CHANNEL.presetDelete, async (_e, filePaths: string | string[]) => {
    const targets = Array.isArray(filePaths) ? filePaths : [filePaths]
    let removed = 0
    for (const target of targets) {
      try {
        assertInsideAny(getGameRoots(), target, '删除预设')
        await rm(target, { force: true })
        removed += 1
      } catch (error) {
        log.warn('预设删除失败', { target, error: (error as Error).message })
      }
    }
    return removed > 0 ? { deleted: removed, total: targets.length } : false
  })

  /**
   * 复制预设到指定目录。
   *
   * 走 `fs-transfer` 的 `copyFileAbortable`：预设旁边通常带同名缩略图，
   * 大 `.vap` 也可能几十 MB，用流式复制才能中断（`copyFile` 不行）。
   */
  handle(CHANNEL.presetCopy, async (_e, filePaths: string | string[], targetDir: string) => {
    const sources = Array.isArray(filePaths) ? filePaths : [filePaths]
    if (!targetDir) return { copied: 0, failed: sources.length }
    assertInsideAny(getGameRoots(), targetDir, '预设复制目标')
    await mkdir(targetDir, { recursive: true })
    let copied = 0
    let failed = 0
    for (const source of sources) {
      try {
        assertInsideAny(getGameRoots(), source, '预设复制源')
        const destination = join(targetDir, basename(source))
        await copyFileAbortable(source, destination)
        copied += 1
        // 同名缩略图一并带上（原版复制预设时同样处理）
        const thumb = source.replace(/\.(vap|json)$/i, '')
        for (const ext of ['.jpg', '.png']) {
          try {
            await copyFile(`${thumb}${ext}`, join(targetDir, `${basename(thumb)}${ext}`))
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
   * 连同预设引用的 VAR 一起复制（原版 `copy-presets-packages` 的语义）。
   *
   * 这里只复制**预设文件本身**并统计其引用的包；把整包也搬走属于「导出作品集」，
   * 会移动数百 MB 并可能破坏原库依赖，本轮不做——返回 `packages` 计数让 UI
   * 能看到「这个预设依赖 N 个包」，用户自行决定是否迁移。
   */
  handle(CHANNEL.presetCopyPackages, async (_e, filePaths: string | string[], targetDir: string) => {
    const sources = Array.isArray(filePaths) ? filePaths : [filePaths]
    if (!targetDir) return { copied: 0, failed: sources.length, packages: 0 }
    let copied = 0
    let failed = 0
    let packages = 0
    for (const source of sources) {
      try {
        assertInsideAny(getGameRoots(), source, '预设复制源')
        assertInsideAny(getGameRoots(), targetDir, '预设复制目标')
        await mkdir(targetDir, { recursive: true })
        await copyFileAbortable(source, join(targetDir, basename(source)))
        copied += 1
        packages += await countReferencedPackages(source)
      } catch (error) {
        failed += 1
        log.warn('预设（含包）复制失败', { source, error: (error as Error).message })
      }
    }
    return { copied, failed, packages }
  })

  /** 选目录后复制（无 UI 时直接返回 null，由渲染层先选目录再调 `preset.copy`）。 */
  handle(CHANNEL.presetCopyWithDialog, async () => {
    const { dialog } = await import('electron')
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  log.info('preset 通道已注册')
}

/**
 * 数一个预设引用了多少个 VAR 包。
 *
 * 预设是 JSON，`storables[].clothing[].internalId` 之类字段里带包名。
 * 这里只做粗粒度统计（`creator.packageName` 形态的字符串），用于 UI 提示
 * 「这个预设依赖 N 个包」；真正的依赖解析走 `capsule.presetDeps*`。
 */
async function countReferencedPackages(presetPath: string): Promise<number> {
  if (extname(presetPath).toLowerCase() !== '.vap' && extname(presetPath).toLowerCase() !== '.json') {
    return 0
  }
  try {
    const text = await readFile(presetPath, 'utf8')
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
    const found = new Set<string>()
    const walk = (node: unknown): void => {
      if (typeof node === 'string') {
        // `creator.packageName:/内部路径` 形态
        const match = node.match(/^([A-Za-z0-9_ -]+\.[A-Za-z0-9_. -]+):\//)
        if (match) found.add(match[1])
        return
      }
      if (Array.isArray(node)) {
        for (const item of node) walk(item)
        return
      }
      if (typeof node === 'object' && node !== null) {
        for (const value of Object.values(node)) walk(value)
      }
    }
    walk(parsed)
    return found.size
  } catch {
    return 0
  }
}
