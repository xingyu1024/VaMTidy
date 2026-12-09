import { basename, join } from 'node:path'

/**
 * 预设导出的目标布局（对齐 1.2.2 `PresetService`）。
 *
 * 原版实测两条通道各用一个子目录：
 * - `copy-preset`（预设本体 + 缩略图）→ `<target>/presets-export/`
 * - `copy-presets-packages`（依赖 VAR）→ `<target>/presets-export/dependencies/`
 *
 * 抽成纯函数是为了让目录布局可单测——两个通道写错目录时 UI 不会报错，
 * 只会让导出结果「看起来空」。
 */

export const PRESET_EXPORT_DIR = 'presets-export'
export const PRESET_EXPORT_DEPENDENCIES_DIR = 'dependencies'

/** 预设本体与缩略图的导出目录。 */
export function presetExportDir(targetDir: string): string {
  return join(targetDir, PRESET_EXPORT_DIR)
}

/** 依赖 VAR 的导出目录。 */
export function presetDependencyExportDir(targetDir: string): string {
  return join(targetDir, PRESET_EXPORT_DIR, PRESET_EXPORT_DEPENDENCIES_DIR)
}

/** 依赖 VAR 的导出目标文件路径。 */
export function presetDependencyTarget(targetDir: string, source: string): string {
  return join(presetDependencyExportDir(targetDir), basename(source))
}
