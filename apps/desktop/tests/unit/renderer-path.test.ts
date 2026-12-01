import { describe, expect, it } from 'vitest'
import { joinRoot, normalizeWindowsPath } from '../../renderer/src/utils/path'

/**
 * 路径拼接的唯一实现（性能计划 S3）。
 *
 * 合并前三套写法并存：`joinRoot`、模板串 `${root}\AddonPackages`、
 * `api.path.join`（额外一次 IPC）。这里守住「任何形态的库根都得到同一个结果」。
 */
describe('normalizeWindowsPath', () => {
  it('正斜杠转反斜杠', () => {
    expect(normalizeWindowsPath('F:/VAM')).toBe('F:\\VAM')
  })

  it('去掉尾部多余分隔符', () => {
    expect(normalizeWindowsPath('F:/VAM/')).toBe('F:\\VAM')
    expect(normalizeWindowsPath('F:\\VAM\\\\')).toBe('F:\\VAM')
  })
})

describe('joinRoot', () => {
  it('库根带不同尾分隔符时结果一致', () => {
    const expected = 'F:\\VAM\\AddonPackages'
    expect(joinRoot('F:/VAM', 'AddonPackages')).toBe(expected)
    expect(joinRoot('F:\\VAM\\', 'AddonPackages')).toBe(expected)
    expect(joinRoot('F:/VAM/', 'AddonPackages')).toBe(expected)
    expect(joinRoot('F:\\VAM', '/AddonPackages')).toBe(expected)
  })

  it('段里的分隔符会被拆分后重新拼接，不产生双斜杠', () => {
    expect(joinRoot('F:/VAM', 'Custom/Clothing')).toBe('F:\\VAM\\Custom\\Clothing')
  })

  it('多段参数按顺序拼接', () => {
    expect(joinRoot('F:/VAM', 'Saves', 'scene')).toBe('F:\\VAM\\Saves\\scene')
  })

  it('空段被忽略', () => {
    expect(joinRoot('F:/VAM', '', 'AddonPackages')).toBe('F:\\VAM\\AddonPackages')
  })

  it('只有一个参数时等价于归一化', () => {
    expect(joinRoot('F:/VAM/')).toBe('F:\\VAM')
  })
})
