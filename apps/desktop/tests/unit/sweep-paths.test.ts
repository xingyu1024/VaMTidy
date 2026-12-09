import { describe, expect, it } from 'vitest'
import {
  addonRootOf,
  folderLabel,
  normalizeUnusedCategory,
  underDir
} from '../../renderer/src/utils/sweep-paths'

/**
 * 清理页路径/分类纯函数（自 `SweepPage.vue` 抽出）。
 *
 * 这几条都对应过真实缺陷或易错口径：
 * - `AddonPackages` 的匹配必须按目录段，不能 `includes`（会误命中 `AddonPackages2`）；
 * - 目录前缀比较要带分隔符（`A/B` 不能匹配 `A/BC`）；
 * - 未知分类统一归 `other`，否则筛选下拉会出现空选项。
 */

const KNOWN = new Set(['clothing', 'hair', 'assets', 'other'])

describe('addonRootOf', () => {
  it('解析库根、AddonPackages 根与相对路径', () => {
    expect(addonRootOf('C:/VaM/AddonPackages/Sub/Acme.Pkg.1.var')).toEqual({
      root: 'C:\\VaM\\AddonPackages',
      rel: 'Sub\\Acme.Pkg.1.var'
    })
  })

  it('多层库根也按第一个 AddonPackages 段切', () => {
    expect(addonRootOf('D:\\Games\\VaM\\AddonPackages\\A\\B\\C.var')).toEqual({
      root: 'D:\\Games\\VaM\\AddonPackages',
      rel: 'A\\B\\C.var'
    })
  })

  it('不在 AddonPackages 下返回 null', () => {
    expect(addonRootOf('C:/VaM/Custom/Clothing/A.vam')).toBeNull()
    // 关键：不能把 AddonPackages2 当成 AddonPackages
    expect(addonRootOf('C:/VaM/AddonPackages2/A.var')).toBeNull()
  })

  it('大小写不敏感（Windows）', () => {
    expect(addonRootOf('C:/vam/addonpackages/A.var')).toEqual({
      root: 'C:\\vam\\addonpackages',
      rel: 'A.var'
    })
  })
})

describe('underDir', () => {
  it('命中返回该目录下标', () => {
    const dirs = ['C:\\VaM\\AddonPackages\\A', 'C:\\VaM\\AddonPackages\\B']
    expect(underDir('C:\\VaM\\AddonPackages\\B\\x.var', dirs)).toBe(1)
  })

  it('同名前缀不算命中（A/B 不匹配 A/BC）', () => {
    expect(underDir('C:\\VaM\\AddonPackages\\BC\\x.var', ['C:\\VaM\\AddonPackages\\B'])).toBe(-1)
  })

  it('正反斜杠混用、大小写不同都能命中', () => {
    expect(underDir('c:/vam/addonpackages/a/x.var', ['C:\\VaM\\AddonPackages\\A'])).toBe(0)
  })

  it('空目录列表返回 -1，空串目录被跳过', () => {
    expect(underDir('C:/VaM/A.var', [])).toBe(-1)
    expect(underDir('C:/VaM/A.var', [''])).toBe(-1)
  })
})

describe('normalizeUnusedCategory', () => {
  it('已知分类原样返回（小写归一）', () => {
    expect(normalizeUnusedCategory('Clothing', KNOWN)).toBe('clothing')
  })

  it('未知与空值归 other', () => {
    expect(normalizeUnusedCategory('unknown-kind', KNOWN)).toBe('other')
    expect(normalizeUnusedCategory(undefined, KNOWN)).toBe('other')
    expect(normalizeUnusedCategory('', KNOWN)).toBe('other')
  })
})

describe('folderLabel', () => {
  const rootNameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path

  it('拼成「库根名 / 相对目录」', () => {
    expect(folderLabel('C:\\VaM\\AddonPackages\\Sub\\Deep', rootNameOf)).toBe('VaM / Sub\\Deep')
  })

  it('AddonPackages 自身显示为 AddonPackages', () => {
    expect(folderLabel('C:\\VaM\\AddonPackages', rootNameOf)).toBe('VaM / AddonPackages')
  })

  it('解析不出来时原样返回', () => {
    expect(folderLabel('C:\\Other\\Dir', rootNameOf)).toBe('C:\\Other\\Dir')
  })
})
