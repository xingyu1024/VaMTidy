import { describe, expect, it } from 'vitest'
import type { LibraryVarFile } from '@vamtidy/contracts'
import {
  applyDuplicateTolerance,
  assertDuplicateDeletionDependencies,
  buildDuplicateGroups,
  collectDuplicateDeletionPaths,
  duplicateDeletionPathsFromKeepers,
  setDuplicateKeeper
} from '../src/library/duplicates'
import { parseVarFileName } from '../src/var-name'

function varFile(filePath: string, size: number, hash?: string, isSymlink = false): LibraryVarFile {
  const fileName = filePath.replace(/\\/g, '/').split('/').pop() ?? filePath
  const dir = filePath.slice(0, -(fileName.length + 1))
  return {
    filePath,
    fileName,
    dir,
    size,
    mtime: 0,
    isSymlink,
    hash,
    packageId: parseVarFileName(filePath)
  }
}

describe('重复包判定', () => {
  it('按作者与包名归组并默认保留最新版本', () => {
    const groups = buildDuplicateGroups(
      [
        varFile('C:/Library/Acme.Package.2.var', 20),
        varFile('C:/Library/Acme.Package.10.latest.var', 10),
        varFile('C:/Library/Acme.Package.9.var', 30)
      ],
      true
    )

    expect(groups).toHaveLength(1)
    expect(groups[0].files.map((file) => file.packageId?.version)).toEqual(['10', '9', '2'])
    expect(groups[0].keeperPath).toBe('C:/Library/Acme.Package.10.latest.var')
  })

  it('关闭旧版本扫描时只归组同版本副本', () => {
    const groups = buildDuplicateGroups(
      [
        varFile('C:/A/Acme.Package.1.var', 10),
        varFile('C:/B/Acme.Package.1.latest.var', 10),
        varFile('C:/C/Acme.Package.2.var', 10)
      ],
      false
    )

    expect(groups).toHaveLength(1)
    expect(groups[0].files).toHaveLength(2)
    expect(groups[0].files.every((file) => file.packageId?.version === '1')).toBe(true)
  })

  it('只有全部哈希一致才标记 identical，否则标记 conflict', () => {
    const identical = buildDuplicateGroups(
      [
        varFile('C:/A/Acme.Package.1.var', 10, 'same'),
        varFile('C:/B/Acme.Package.2.var', 10, 'same')
      ],
      true
    )
    const conflict = buildDuplicateGroups(
      [
        varFile('C:/A/Acme.Package.1.var', 10, 'one'),
        varFile('C:/B/Acme.Package.2.var', 10, 'two')
      ],
      true
    )

    expect(identical[0].type).toBe('identical')
    expect(conflict[0].type).toBe('conflict')
  })

  it('跳过无法解析和软链接候选，避免误删', () => {
    const groups = buildDuplicateGroups(
      [
        varFile('C:/A/Unknown.var', 10, 'same'),
        varFile('C:/B/Unknown.var', 10, 'same'),
        varFile('C:/A/Acme.Package.1.var', 10, 'same'),
        varFile('C:/B/Acme.Package.1.var', 10, 'same', true)
      ],
      true
    )

    expect(groups).toHaveLength(0)
  })

  it('手动切换保留项后只删除组内其他文件', () => {
    const groups = buildDuplicateGroups(
      [varFile('C:/A/Acme.Package.2.var', 10), varFile('C:/B/Acme.Package.1.var', 10)],
      true
    )
    const changed = groups.map((group) => setDuplicateKeeper(group, 'C:/B/Acme.Package.1.var'))

    expect(collectDuplicateDeletionPaths(changed, [changed[0].id])).toEqual([
      'C:/A/Acme.Package.2.var'
    ])
    expect(() => setDuplicateKeeper(groups[0], 'C:/Outside.var')).toThrow()
  })

  it('依赖复核拒绝删除同包名的最后一个副本', () => {
    const files = [varFile('C:/A/Acme.Package.2.var', 10), varFile('C:/B/Acme.Package.1.var', 10)]
    const groups = buildDuplicateGroups(files, true)

    expect(() => collectDuplicateDeletionPaths(groups, [groups[0].id], files, true)).not.toThrow()
    expect(() => collectDuplicateDeletionPaths(groups, [groups[0].id], [files[1]], true)).toThrow()
  })
})

describe('体积容差（KB 口径）', () => {
  const closeSizes = [
    varFile('C:/A/Acme.Package.1.var', 1024 * 1024),
    varFile('C:/B/Acme.Package.1.var', 1024 * 1024 + 512)
  ]

  it('默认 0 容差：大小不同即 conflict', () => {
    const groups = buildDuplicateGroups(closeSizes, false)
    expect(groups[0].type).toBe('conflict')
  })

  it('极差 ≤ 容差字节数时视为 identical', () => {
    const groups = applyDuplicateTolerance(buildDuplicateGroups(closeSizes, false), 1024)
    expect(groups[0].type).toBe('identical')
  })

  it('哈希全等时优先 identical，不受容差影响', () => {
    const same = [
      varFile('C:/A/Acme.Package.1.var', 10, 'same'),
      varFile('C:/B/Acme.Package.1.var', 10, 'same')
    ]
    const groups = applyDuplicateTolerance(buildDuplicateGroups(same, false), 0)
    expect(groups[0].type).toBe('identical')
  })

  it('缺哈希且大小差超过容差时保持 conflict', () => {
    const far = [varFile('C:/A/Acme.Package.1.var', 1024), varFile('C:/B/Acme.Package.1.var', 4096)]
    const groups = applyDuplicateTolerance(buildDuplicateGroups(far, false), 1024)
    expect(groups[0].type).toBe('conflict')
  })
})

describe('逐文件选择（1.2.2 DeleteBatch）', () => {
  const files = [
    varFile('C:/A/Acme.Package.2.var', 10),
    varFile('C:/B/Acme.Package.1.var', 10),
    varFile('C:/C/Acme.Package.1.latest.var', 10)
  ]

  it('由保留项反推同组其余文件，未给出保留项的组不动', () => {
    const groups = buildDuplicateGroups(files, true)
    const paths = duplicateDeletionPathsFromKeepers(groups, [
      'C:/C/Acme.Package.1.latest.var',
      'C:/Outside.var'
    ])
    expect(paths.sort()).toEqual(['C:/A/Acme.Package.2.var', 'C:/B/Acme.Package.1.var'])
    expect(duplicateDeletionPathsFromKeepers(groups, [])).toEqual([])
  })

  it('可只删组内任意一个文件，保留另外两个（不再受 keeperPath 约束）', () => {
    const groups = buildDuplicateGroups(files, true)
    const selected = ['C:/B/Acme.Package.1.var']
    expect(() => assertDuplicateDeletionDependencies(selected, files)).not.toThrow()
    const remaining = files.filter((file) => !selected.includes(file.filePath))
    expect(remaining).toHaveLength(2)
    // 组数据未被修改，选择与 keeperPath 解耦
    expect(groups[0].files).toHaveLength(3)
  })

  it('依赖复核：删光同包名所有版本时抛错', () => {
    const onlyTwo = files.slice(0, 2)
    expect(() =>
      assertDuplicateDeletionDependencies(
        onlyTwo.map((file) => file.filePath),
        onlyTwo
      )
    ).toThrow(/缺失依赖包/)
  })
})
