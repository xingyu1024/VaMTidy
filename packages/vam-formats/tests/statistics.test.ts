import { describe, expect, it } from 'vitest'
import type { LibraryVarFile } from '@vamtidy/contracts'
import { calculateLibraryHealth, summarizeVarLibrary } from '../src/library/statistics'

function file(creator: string, name: string, version: string, size: number): LibraryVarFile {
  const fileName = `${creator}.${name}.${version}.var`
  return {
    filePath: `C:/Library/${fileName}`,
    fileName,
    dir: 'C:/Library',
    size,
    mtime: 0,
    isSymlink: false,
    packageId: { creator, packageName: name, version, isLatest: false }
  }
}

describe('库统计聚合', () => {
  it('统计真实 VAR、作者、多版本与重复占用', () => {
    const stats = summarizeVarLibrary([
      file('Acme', 'Hair', '1', 100),
      file('Acme', 'Hair', '2', 300),
      file('Other', 'Shoes', '1', 600)
    ])

    expect(stats.totalVars).toBe(3)
    expect(stats.totalSize).toBe(1000)
    expect(stats.creatorCount).toBe(2)
    expect(stats.duplicateGroups).toBe(1)
    expect(stats.duplicateFiles).toBe(1)
    expect(stats.duplicateBytes).toBe(100)
    expect(stats.multiVersionGroups).toBe(1)
    expect(stats.topCreators[0]).toEqual({ creator: 'Acme', count: 2, size: 400 })
    expect(stats.versionGroups[0]).toEqual({
      packageName: 'Acme.Hair',
      versions: ['2', '1'],
      count: 2,
      size: 400
    })
  })

  it('按固定区间聚合文件体积', () => {
    const stats = summarizeVarLibrary([
      file('A', 'One', '1', 512 * 1024),
      file('A', 'Two', '1', 5 * 1024 * 1024),
      file('A', 'Three', '1', 50 * 1024 * 1024),
      file('A', 'Four', '1', 200 * 1024 * 1024),
      file('A', 'Five', '1', 800 * 1024 * 1024)
    ])

    expect(stats.sizeBuckets.map((bucket) => bucket.count)).toEqual([1, 1, 1, 1, 1])
  })

  it('健康分只扣除重复包占用比例', () => {
    const stats = summarizeVarLibrary([
      file('A', 'One', '1', 75),
      file('A', 'One', '2', 25)
    ])

    expect(calculateLibraryHealth(stats)).toBe(25)
    expect(calculateLibraryHealth({ ...stats, totalVars: 0, totalSize: 0, duplicateBytes: 0 })).toBe(0)
  })
})
