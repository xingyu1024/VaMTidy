import { describe, expect, it } from 'vitest'
import {
  EXTRA_PRESET_DIRS,
  PRESET_CATEGORIES,
  PRESET_SCAN_DIRS,
  minimalScanRoots
} from '../../renderer/src/utils/preset-dependencies'

/**
 * 扫描目录收敛（性能计划 S6）。
 *
 * 两条不变量：**覆盖完整**（每个原扫描目录都被某个根覆盖）与**真的变少**
 * （8 个 `Custom/Atom/Person/*` 收敛成 1 个）。覆盖不完整会静默丢预设，
 * 所以这条必须测。
 */
const ALL_DIRS = [
  ...PRESET_CATEGORIES.flatMap((category) => PRESET_SCAN_DIRS[category]),
  ...EXTRA_PRESET_DIRS
]

describe('minimalScanRoots', () => {
  const roots = minimalScanRoots(ALL_DIRS)

  it('每个原扫描目录都被某个根覆盖', () => {
    for (const dir of ALL_DIRS) {
      const covered = roots.some((root) => dir === root || dir.startsWith(`${root}/`))
      expect(covered, `${dir} 未被任何根覆盖`).toBe(true)
    }
  })

  it('Custom/Atom/Person 下的 8 个目录收敛成 1 个根', () => {
    const personRoots = roots.filter(
      (root) => root === 'Custom/Atom/Person' || root.startsWith('Custom/Atom/Person/')
    )
    expect(personRoots).toEqual(['Custom/Atom/Person'])
  })

  it('根数量显著少于原目录数', () => {
    expect(roots.length).toBeLessThan(new Set(ALL_DIRS).size)
    expect(roots.length).toBeLessThanOrEqual(6)
  })

  it('不把 Custom / Saves 这类过浅的祖先当作根', () => {
    expect(roots).not.toContain('Custom')
    expect(roots).not.toContain('Saves')
  })

  it('前缀相同但不是子目录的路径不会被吞掉', () => {
    // Saves/PresetsX 不是 Saves/Presets 的子目录
    const out = minimalScanRoots(['Saves/Presets/A', 'Saves/Presets/B', 'Saves/PresetsX/C'])
    expect(out).toContain('Saves/Presets')
    expect(out).toContain('Saves/PresetsX/C')
  })
})

describe('minimalScanRoots 的真实收敛结果', () => {
  it('打印实际根集合（供文档核对）', () => {
    const roots = minimalScanRoots(ALL_DIRS)
    // 断言语义：必须包含 Person 伞根与 Saves 下的几个具体根
    expect(roots).toContain('Custom/Atom/Person')
    expect(roots).toContain('Saves/Presets')
    expect(new Set(ALL_DIRS).size).toBe(15)
    expect(roots.length).toBeLessThanOrEqual(6)
  })
})
