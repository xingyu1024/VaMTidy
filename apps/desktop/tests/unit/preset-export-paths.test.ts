import { describe, expect, it } from 'vitest'
import { sep } from 'node:path'
import {
  PRESET_EXPORT_DEPENDENCIES_DIR,
  PRESET_EXPORT_DIR,
  presetDependencyExportDir,
  presetDependencyTarget,
  presetExportDir
} from '../../main/services/preset/export-paths'

/**
 * 预设导出的目录布局（对齐 1.2.2）：
 * - 预设本体 + 缩略图 → `<target>/presets-export/`
 * - 依赖 VAR → `<target>/presets-export/dependencies/`
 *
 * 这两条路径写错时 UI 不报错，只会让导出结果看起来是空的，因此逐字断言。
 */

describe('预设导出目录', () => {
  it('本体导出到 presets-export', () => {
    expect(PRESET_EXPORT_DIR).toBe('presets-export')
    expect(presetExportDir('D:/export')).toBe(`D:${sep}export${sep}presets-export`)
  })

  it('依赖导出到 presets-export/dependencies', () => {
    expect(PRESET_EXPORT_DEPENDENCIES_DIR).toBe('dependencies')
    expect(presetDependencyExportDir('D:/export')).toBe(
      `D:${sep}export${sep}presets-export${sep}dependencies`
    )
  })

  it('依赖目标保留源文件名', () => {
    const target = presetDependencyTarget('D:/export', 'C:/VaM/AddonPackages/Acme.Pkg.1.var')
    expect(target).toBe(
      `D:${sep}export${sep}presets-export${sep}dependencies${sep}Acme.Pkg.1.var`
    )
  })
})
