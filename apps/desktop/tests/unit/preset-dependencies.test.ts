import { describe, expect, it } from 'vitest'
import {
  dependencyPackageBaseName,
  findMissingDependencies,
  isDependencySatisfied,
  isOutdatedLatestDependency,
  matchDependencyFiles,
  missingDownloadDependencies,
  presetCategoryFromPath,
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

  it('补全依赖按版本判断是否已满足', () => {
    const installed = new Set(['creator.pkg.9', 'creator.other.latest', 'creator.min30.9'])
    expect(isDependencySatisfied('Creator.Pkg.5', installed)).toBe(true)
    expect(isDependencySatisfied('Creator.Pkg.9', installed)).toBe(true)
    expect(isDependencySatisfied('Creator.Pkg.10', installed)).toBe(false)
    expect(isDependencySatisfied('Creator.Missing.1', installed)).toBe(false)
    expect(isDependencySatisfied('Creator.Other.latest', installed)).toBe(true)
    // `.minN` 已安装版本足够即满足；缺失同包仍算缺失
    expect(isDependencySatisfied('Creator.Min30.min5', installed)).toBe(true)
    expect(isDependencySatisfied('Creator.Min30.min20', installed)).toBe(false)
    expect(isDependencySatisfied('Creator.Pkg.1', new Set())).toBe(false)
  })

  it('从扫描目录匹配依赖文件：取同包最高且满足版本的文件', () => {
    const files = [
      'D:/scan/Acme.Hair.2.var',
      'D:/scan/Acme.Hair.9.var',
      'D:/scan/Other.Present.1.var'
    ]
    expect(matchDependencyFiles(['Acme.Hair.5'], files)).toEqual(['D:/scan/Acme.Hair.9.var'])
    expect(matchDependencyFiles(['Acme.Hair.latest'], files)).toEqual(['D:/scan/Acme.Hair.9.var'])
    expect(matchDependencyFiles(['Acme.Hair.min6'], files)).toEqual(['D:/scan/Acme.Hair.9.var'])
    expect(matchDependencyFiles(['Acme.Hair.min10'], files)).toEqual([])
    expect(matchDependencyFiles(['Acme.Hair.9', 'Other.Present.1'], files)).toEqual([
      'D:/scan/Acme.Hair.9.var',
      'D:/scan/Other.Present.1.var'
    ])
  })

  it('已安装的 .latest 依赖在 Hub 版本更高时仍需升级', () => {
    const installed = new Set(['creator.pkg.9'])
    expect(isOutdatedLatestDependency('Creator.Pkg.latest', installed, 'Creator.Pkg.10.var')).toBe(
      true
    )
    expect(isOutdatedLatestDependency('Creator.Pkg.latest', installed, 'Creator.Pkg.9.var')).toBe(
      false
    )
    expect(isOutdatedLatestDependency('Creator.Pkg.9', installed, 'Creator.Pkg.10.var')).toBe(
      false
    )
  })

  it('补全依赖下载清单按原版口径筛缺失项', () => {
    const info = (filename: string) => ({
      filename,
      file_size: '100',
      licenseType: 'null',
      package_id: 'null',
      resource_id: 'null',
      username: 'null',
      downloadUrl: filename === 'null' ? 'null' : `https://hub/${filename}`
    })
    const installed = new Set(['creator.pkg.5', 'creator.latest.9', 'creator.min.4'])

    // 显式版本：库里有同名文件才满足；更高版本不顶替
    expect(
      missingDownloadDependencies(['Creator.Pkg.5', 'Creator.Pkg.6'], installed, [
        info('Creator.Pkg.5.var'),
        info('Creator.Pkg.6.var')
      ])
    ).toEqual([{ name: 'Creator.Pkg.6', info: info('Creator.Pkg.6.var') }])

    // .latest：Hub 更高才算缺失；Hub 未收录且本地已装视为满足
    expect(
      missingDownloadDependencies(['Creator.Latest.latest', 'Creator.Latest.latest'], installed, [
        info('Creator.Latest.10.var'),
        info('null')
      ])
    ).toEqual([{ name: 'Creator.Latest.latest', info: info('Creator.Latest.10.var') }])

    // .minN 同样按 Hub 版本判断；未安装则计入缺失（即使 Hub 查不到）
    expect(
      missingDownloadDependencies(['Creator.Min.min5', 'Creator.Gone.min5'], installed, [
        info('Creator.Min.4.var'),
        null
      ])
    ).toEqual([{ name: 'Creator.Gone.min5', info: null }])
  })

  it('按目录识别人物外观、服装、场景等预设分类', () => {
    expect(presetCategoryFromPath('C:\\VaM\\Custom\\Atom\\Person\\Appearance\\Alice.vap')).toBe(
      'appearance'
    )
    expect(presetCategoryFromPath('C:\\VaM\\Saves\\Presets\\appearance\\Look.vap')).toBe(
      'appearance'
    )
    expect(presetCategoryFromPath('C:\\VaM\\Custom\\Atom\\Person\\Clothing\\Dress.vap')).toBe(
      'clothing'
    )
    expect(presetCategoryFromPath('C:\\VaM\\Custom\\Atom\\Person\\Plugins\\Eyes.vap')).toBe(
      'plugin'
    )
    expect(presetCategoryFromPath('C:\\VaM\\Saves\\scene\\Scene.json')).toBe('scene')
    expect(presetCategoryFromPath('C:\\VaM\\Saves\\Scenes\\Legacy.json')).toBe('scene')
    // 都不匹配时按扩展名兜底
    expect(presetCategoryFromPath('C:\\VaM\\Elsewhere\\X.json')).toBe('scene')
    expect(presetCategoryFromPath('C:\\VaM\\Elsewhere\\X.vap')).toBe('general')
  })
})
