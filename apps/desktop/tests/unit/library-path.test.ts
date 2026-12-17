import { describe, expect, it } from 'vitest'
import {
  isStrictlyUnder,
  libraryOverlap,
  resolveLibraryRoot
} from '../../renderer/src/utils/library-path'

/**
 * 库目录页的“选中目录 → 库”折算与判重（原版 `AddonLibraryService`）。
 *
 * 原版让用户直接选 `AddonPackages` 目录；本仓库根是游戏目录。两条入口都要能
 * 落到同一个 `{ root, addonPath }`，否则 `gameRoots` 里会混进 `...\AddonPackages`
 * 这种“库根”，同步时又去扫 `AddonPackages\AddonPackages`，计数恒为 0。
 */
describe('resolveLibraryRoot', () => {
  it('选中 AddonPackages 目录时取父目录作库根，包目录保持所选路径', () => {
    expect(resolveLibraryRoot('F:\\VAM\\AddonPackages')).toEqual({
      root: 'F:\\VAM',
      addonPath: 'F:\\VAM\\AddonPackages'
    })
    expect(resolveLibraryRoot('F:/VAM/addonpackages/')).toEqual({
      root: 'F:\\VAM',
      addonPath: 'F:\\VAM\\addonpackages'
    })
  })

  it('选中游戏目录时包目录补 AddonPackages', () => {
    expect(resolveLibraryRoot('F:\\VAM')).toEqual({
      root: 'F:\\VAM',
      addonPath: 'F:\\VAM\\AddonPackages'
    })
  })

  it('名字里含 AddonPackages 但不是该目录名时不折算', () => {
    expect(resolveLibraryRoot('F:\\VAM\\AddonPackages2').root).toBe('F:\\VAM\\AddonPackages2')
  })

  it('盘符根下的 AddonPackages 折算后保留根分隔符', () => {
    expect(resolveLibraryRoot('D:\\AddonPackages')).toEqual({
      root: 'D:\\',
      addonPath: 'D:\\AddonPackages'
    })
  })
})

describe('isStrictlyUnder', () => {
  it('按路径段比较，大小写与分隔符不敏感，且不把自身当子目录', () => {
    expect(isStrictlyUnder('F:\\VAM', 'f:/vam/AddonPackages')).toBe(true)
    expect(isStrictlyUnder('F:\\VAM', 'F:\\VAM2\\X')).toBe(false)
    expect(isStrictlyUnder('F:\\VAM', 'F:\\VAM')).toBe(false)
  })
})

describe('libraryOverlap', () => {
  const existing = [
    { root: 'F:\\VAM', addonPath: 'F:\\VAM\\AddonPackages' },
    { root: 'D:\\Other', addonPath: 'D:\\Other\\AddonPackages' }
  ]

  it('同一库根 / 同一包目录判为 duplicate', () => {
    expect(libraryOverlap({ root: 'f:/vam', addonPath: 'F:/VAM/AddonPackages' }, existing)).toBe(
      'duplicate'
    )
    expect(libraryOverlap(resolveLibraryRoot('F:\\VAM\\AddonPackages'), existing)).toBe('duplicate')
  })

  it('已有库的子目录判为 child（原版提示不能添加子目录）', () => {
    expect(libraryOverlap(resolveLibraryRoot('F:\\VAM\\AddonPackages\\101'), existing)).toBe(
      'child'
    )
  })

  it('包含已有库的父目录判为 parent', () => {
    expect(libraryOverlap(resolveLibraryRoot('F:\\'), existing)).toBe('parent')
  })

  it('无关目录返回 null', () => {
    expect(libraryOverlap(resolveLibraryRoot('E:\\VAM'), existing)).toBeNull()
  })
})
