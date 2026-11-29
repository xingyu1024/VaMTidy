import { describe, expect, it } from 'vitest'
import { getVarPackageBaseName, normalizeDependencies } from '../src/deps/normalize'

describe('依赖归一', () => {
  it('latest/minN 与数字版本共存时丢弃数字版本', () => {
    expect(
      normalizeDependencies([
        'Creator.Pkg.1',
        'Creator.Pkg.latest',
        'Creator.Pkg.min30',
        ' Creator.Pkg.2 '
      ])
    ).toEqual(['Creator.Pkg.latest', 'Creator.Pkg.min30'])
  })

  it('空白归一后按大小写不敏感去重，保留首次写法', () => {
    expect(
      normalizeDependencies(['Creator.Pkg.latest', ' creator.pkg.latest ', 'CREATOR.PKG.latest'])
    ).toEqual(['Creator.Pkg.latest'])
  })

  it('排除当前 VAR 自身，支持多点包名', () => {
    expect(
      normalizeDependencies(
        ['AcidBubbles.Eye.Movement.12', 'AcidBubbles.Eye.Movement.latest', 'Other.Pkg.1'],
        'C:\\VaM\\AddonPackages\\AcidBubbles.Eye.Movement.11.var'
      )
    ).toEqual(['Other.Pkg.1'])
  })

  it('按 base 敏感度稳定排序', () => {
    expect(normalizeDependencies(['z.Alpha.1', 'a.beta.1', 'A.Alpha.2'])).toEqual([
      'A.Alpha.2',
      'a.beta.1',
      'z.Alpha.1'
    ])
  })

  it('包基础名去掉扩展名、latest 与末段版本', () => {
    expect(getVarPackageBaseName('Creator.Pkg.2.latest.var')).toBe('Creator.Pkg')
    expect(getVarPackageBaseName('Creator.Pkg.2.var')).toBe('Creator.Pkg')
    expect(getVarPackageBaseName('Creator.Pkg.Sub.2.latest.var')).toBe('Creator.Pkg.Sub')
  })
})
