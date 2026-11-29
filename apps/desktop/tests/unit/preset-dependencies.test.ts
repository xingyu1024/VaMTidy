import { describe, expect, it } from 'vitest'
import {
  dependencyPackageBaseName,
  findMissingDependencies,
  presetTypeFromPath,
  varPackageBaseName
} from '../../renderer/src/utils/preset-dependencies'

describe('预设依赖辅助函数', () => {
  it('从 VAR 文件名提取包基础名', () => {
    expect(varPackageBaseName('C:\\VaM\\Creator.Multi.Part.12.latest.var')).toBe(
      'creator.multi.part'
    )
    expect(varPackageBaseName('/VaM/Creator.Pkg.3.var')).toBe('creator.pkg')
  })

  it('从依赖标识提取包基础名', () => {
    expect(dependencyPackageBaseName('Creator.Pkg.12')).toBe('creator.pkg')
    expect(dependencyPackageBaseName('Creator.Pkg.latest')).toBe('creator.pkg')
    expect(dependencyPackageBaseName('Creator.Pkg.min30')).toBe('creator.pkg')
  })

  it('按库内 VAR 基础名计算缺失依赖', () => {
    expect(
      findMissingDependencies(
        ['Creator.Pkg.1', 'Creator.Missing.latest', 'Other.Present.min2'],
        ['C:\\VaM\\Creator.Pkg.9.var', 'C:\\VaM\\Other.Present.1.var']
      )
    ).toEqual(['Creator.Missing.latest'])
  })

  it('按路径识别人物外观与通用预设', () => {
    expect(presetTypeFromPath('C:\\VaM\\Saves\\Presets\\Looks\\Alice.vap')).toBe('looks')
    expect(presetTypeFromPath('C:\\VaM\\Saves\\Scenes\\Scene.json')).toBe('general')
  })
})
