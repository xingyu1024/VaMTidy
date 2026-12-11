import { describe, expect, it } from 'vitest'
import type { PackageRecord } from '../../renderer/src/db/repositories'
import {
  buildBulkCsvContent,
  buildBulkTxtContent,
  buildFolderTree,
  buildInstalledIndex,
  buildModalCsvContent,
  buildModalTxtContent,
  collectMissingPackages,
  filterMissingRows,
  formatStamp,
  isDependencyInstalled,
  parseDependencySpec,
  relativeAddonPath,
  safeFilenameSegment,
  uniqueMissingDeps,
  type MissingPackageRow
} from '../../renderer/src/utils/missing-deps'

/**
 * 「检索缺失依赖」纯函数（对齐 1.2.2 `MissingDependencies`）。
 *
 * 重点守护两件容易做错的事：
 * 1. **版本语义**：显式版本依赖要求同名文件存在，`.latest` 只看同包是否存在，
 *    `.minN` 要求已装最高版本 ≥ N。早期实现只比包名主干，会把 `Pkg.5` 误判为已拥有。
 * 2. **导出格式**：CSV 带 BOM、表头固定 5 列、依赖用 `; ` 连接；TXT 有固定段落。
 */

function pkg(overrides: Partial<PackageRecord> & { fileName: string }): PackageRecord {
  const stem = overrides.fileName.replace(/\.var$/i, '')
  const [creator = 'Acme', packageName = 'Pkg', version = '1'] = stem.split('.')
  return {
    fileName: overrides.fileName,
    creator: overrides.creator ?? creator,
    packageName: overrides.packageName ?? packageName,
    version: overrides.version ?? version,
    isLatest: overrides.isLatest ?? false,
    filePath: overrides.filePath ?? `C:\\VaM\\AddonPackages\\${overrides.fileName}`,
    size: overrides.size ?? 0,
    mtime: overrides.mtime ?? 0,
    contentTypes: overrides.contentTypes ?? [],
    category: overrides.category ?? 'other',
    parsingStatus: overrides.parsingStatus ?? 'Normal',
    dependenciesCount: overrides.dependenciesCount ?? 0,
    createTime: overrides.createTime ?? 0,
    requiredBy: overrides.requiredBy ?? 0
  }
}

describe('parseDependencySpec', () => {
  it('解析显式版本 / latest / minN', () => {
    expect(parseDependencySpec('Acme.Pkg.12')).toEqual({
      author: 'Acme',
      packageName: 'Pkg',
      raw: '12',
      kind: 'exact',
      version: 12
    })
    expect(parseDependencySpec('Acme.Pkg.latest')).toEqual({
      author: 'Acme',
      packageName: 'Pkg',
      raw: 'latest',
      kind: 'latest',
      version: null
    })
    expect(parseDependencySpec('Acme.Pkg.min30')).toEqual({
      author: 'Acme',
      packageName: 'Pkg',
      raw: 'min30',
      kind: 'min',
      version: 30
    })
  })

  it('容忍 .var 后缀与首尾空白', () => {
    expect(parseDependencySpec(' Acme.Pkg.7.var ')?.kind).toBe('exact')
  })

  it('段数不是 3 时返回 null（包名带点或只有两段）', () => {
    expect(parseDependencySpec('Acme.Pkg')).toBeNull()
    expect(parseDependencySpec('Acme.Some.Pkg.3')).toBeNull()
    expect(parseDependencySpec('')).toBeNull()
  })

  it('未知版本段返回 null', () => {
    expect(parseDependencySpec('Acme.Pkg.beta')).toBeNull()
  })
})

describe('isDependencyInstalled（版本语义）', () => {
  const installed = buildInstalledIndex([
    pkg({ fileName: 'Acme.Pkg.5.var' }),
    pkg({ fileName: 'Acme.Pkg.9.var' }),
    pkg({ fileName: 'Other.Thing.1.var' })
  ])

  it('显式版本要求同名文件存在', () => {
    expect(isDependencyInstalled('Acme.Pkg.5', installed)).toBe(true)
    expect(isDependencyInstalled('Acme.Pkg.9', installed)).toBe(true)
    // 装了 5 和 9，但没有 6 —— 原版同样判缺失
    expect(isDependencyInstalled('Acme.Pkg.6', installed)).toBe(false)
  })

  it('.latest 只看同包是否存在', () => {
    expect(isDependencyInstalled('Acme.Pkg.latest', installed)).toBe(true)
    expect(isDependencyInstalled('Other.Missing.latest', installed)).toBe(false)
  })

  it('.minN 要求已装最高版本 ≥ N', () => {
    expect(isDependencyInstalled('Acme.Pkg.min9', installed)).toBe(true)
    expect(isDependencyInstalled('Acme.Pkg.min10', installed)).toBe(false)
  })

  it('作者不同视为不同包', () => {
    expect(isDependencyInstalled('Someone.Pkg.latest', installed)).toBe(false)
  })

  it('非标准形态退回同名文件判定', () => {
    expect(isDependencyInstalled('Acme.Some.Pkg.3', installed)).toBe(false)
    expect(isDependencyInstalled('Other.Thing.1', installed)).toBe(true)
  })
})

describe('collectMissingPackages', () => {
  const installed = buildInstalledIndex([pkg({ fileName: 'Dep.Base.1.var' })])

  it('按缺失数量降序、文件名升序，且只保留有缺失的包', () => {
    const rows = collectMissingPackages(
      [
        {
          record: pkg({ fileName: 'B.One.1.var', category: 'clothes' }),
          dependencies: ['Dep.Base.1']
        },
        {
          record: pkg({ fileName: 'A.Two.1.var' }),
          dependencies: ['Ghost.A.1', 'Ghost.B.1', 'Dep.Base.1']
        },
        {
          record: pkg({ fileName: 'C.Three.1.var' }),
          dependencies: ['Ghost.A.1']
        }
      ],
      installed
    )
    expect(rows.map((row) => row.fileName)).toEqual(['A.Two.1.var', 'C.Three.1.var'])
    expect(rows[0].missingDeps).toEqual(['Ghost.A.1', 'Ghost.B.1'])
    expect(rows[0].category).toBe('other')
    expect(rows[0].stem).toBe('A.Two.1')
  })

  it('同一包内重复依赖只记一次', () => {
    const rows = collectMissingPackages(
      [{ record: pkg({ fileName: 'Dup.One.1.var' }), dependencies: ['Ghost.A.1', 'Ghost.A.1'] }],
      installed
    )
    expect(rows[0].missingDeps).toEqual(['Ghost.A.1'])
  })

  it('依赖全部满足时不出行', () => {
    const rows = collectMissingPackages(
      [{ record: pkg({ fileName: 'Ok.One.1.var' }), dependencies: ['Dep.Base.1'] }],
      installed
    )
    expect(rows).toEqual([])
  })
})

function row(overrides: Partial<MissingPackageRow> = {}): MissingPackageRow {
  const fileName = overrides.fileName ?? 'Acme.Pkg.1.var'
  return {
    fileName,
    stem: fileName.replace(/\.var$/i, ''),
    filePath: 'C:\\VaM\\AddonPackages\\Acme\\Acme.Pkg.1.var',
    category: 'clothes',
    missingDeps: ['Ghost.A.1'],
    thumbnail: '',
    record: pkg({ fileName }),
    ...overrides
  }
}

describe('filterMissingRows', () => {
  const rows = [
    row({ fileName: 'Acme.Cloth.1.var', category: 'clothes' }),
    row({
      fileName: 'Beta.Scene.1.var',
      category: 'scene',
      filePath: 'C:\\VaM\\AddonPackages\\Beta\\Sub\\Beta.Scene.1.var'
    })
  ]

  it('包名搜索大小写不敏感', () => {
    expect(filterMissingRows(rows, { searchText: 'cloth' }).map((r) => r.fileName)).toEqual([
      'Acme.Cloth.1.var'
    ])
  })

  it('类型多选是 OR 关系', () => {
    expect(
      filterMissingRows(rows, { categories: ['clothes', 'scene'] }).map((r) => r.fileName)
    ).toHaveLength(2)
    expect(filterMissingRows(rows, { categories: ['scene'] }).map((r) => r.fileName)).toEqual([
      'Beta.Scene.1.var'
    ])
  })

  it('目录前缀是 OR 关系，且只看该目录下', () => {
    const base = 'C:\\VaM\\AddonPackages\\Beta'
    expect(filterMissingRows(rows, { folders: [base] }).map((r) => r.fileName)).toEqual([
      'Beta.Scene.1.var'
    ])
  })

  it('三个条件同时生效（AND）', () => {
    expect(
      filterMissingRows(rows, {
        searchText: 'beta',
        categories: ['scene'],
        folders: ['C:\\VaM\\AddonPackages\\Beta\\Sub']
      }).map((r) => r.fileName)
    ).toEqual(['Beta.Scene.1.var'])
  })

  it('空筛选返回原数组内容', () => {
    expect(filterMissingRows(rows, {})).toEqual(rows)
  })
})

describe('uniqueMissingDeps / 选择集', () => {
  const rows = [
    row({ filePath: 'p1', missingDeps: ['A.1', 'B.1'] }),
    row({ filePath: 'p2', missingDeps: ['B.1', 'C.1'] })
  ]

  it('只统计选中行，保持首次出现顺序', () => {
    expect(uniqueMissingDeps(rows, new Set(['p1', 'p2']))).toEqual(['A.1', 'B.1', 'C.1'])
    expect(uniqueMissingDeps(rows, new Set(['p2']))).toEqual(['B.1', 'C.1'])
  })

  it('未选中任何行时为空', () => {
    expect(uniqueMissingDeps(rows, new Set())).toEqual([])
  })
})

describe('buildFolderTree', () => {
  it('按库根 AddonPackages 聚合成绝对路径树，忽略根目录下的包', () => {
    const tree = buildFolderTree([
      row({ filePath: 'C:\\VaM\\AddonPackages\\Root.var' }),
      row({ filePath: 'C:\\VaM\\AddonPackages\\Alpha\\A.var' }),
      row({ filePath: 'C:\\VaM\\AddonPackages\\Alpha\\Deep\\B.var' }),
      row({ filePath: 'C:\\VaM\\AddonPackages\\Beta\\C.var' })
    ])
    expect(tree.map((node) => node.label)).toEqual(['Alpha', 'Beta'])
    expect(tree[0].key).toBe('C:\\VaM\\AddonPackages\\Alpha')
    expect(tree[0].children?.map((node) => node.label)).toEqual(['Deep'])
    expect(tree[0].children?.[0].key).toBe('C:\\VaM\\AddonPackages\\Alpha\\Deep')
  })

  it('分隔符混用也能聚合到同一节点', () => {
    const tree = buildFolderTree([
      row({ filePath: 'C:/VaM/AddonPackages/Alpha/A.var' }),
      row({ filePath: 'C:\\VaM\\AddonPackages\\Alpha\\B.var' })
    ])
    expect(tree).toHaveLength(1)
    expect(tree[0].children).toBeUndefined()
  })

  it('全部在根目录时返回空树', () => {
    expect(buildFolderTree([row({ filePath: 'C:\\VaM\\AddonPackages\\A.var' })])).toEqual([])
  })

  it('多个库根各自成树', () => {
    const tree = buildFolderTree([
      row({ filePath: 'C:\\VaM1\\AddonPackages\\Alpha\\A.var' }),
      row({ filePath: 'D:\\VaM2\\AddonPackages\\Alpha\\B.var' })
    ])
    expect(tree.map((node) => node.key)).toEqual([
      'C:\\VaM1\\AddonPackages\\Alpha',
      'D:\\VaM2\\AddonPackages\\Alpha'
    ])
  })
})

describe('relativeAddonPath', () => {
  it('取 AddonPackages 之后的相对路径', () => {
    expect(relativeAddonPath('C:\\VaM\\AddonPackages\\Alpha\\A.var')).toBe('Alpha\\A.var')
  })

  it('大小写不敏感', () => {
    expect(relativeAddonPath('C:\\vam\\addonpackages\\Alpha\\A.var')).toBe('Alpha\\A.var')
  })

  it('没有 AddonPackages 段时原样返回', () => {
    expect(relativeAddonPath('D:\\Elsewhere\\A.var')).toBe('D:\\Elsewhere\\A.var')
  })
})

describe('导出内容', () => {
  const now = new Date('2026-12-11T09:08:07')

  it('formatStamp 生成 YYYYMMDD-HHmmss', () => {
    expect(formatStamp(now)).toBe('20261211-090807')
  })

  it('safeFilenameSegment 替换非法字符', () => {
    expect(safeFilenameSegment('Acme:A/B*C?.var')).toBe('Acme_A_B_C_.var')
  })

  it('单包 TXT 含包名/路径/类型与缺失条目', () => {
    const text = buildModalTxtContent(row({ missingDeps: ['A.1', 'B.1'] }), now)
    expect(text).toContain('缺失依赖列表（单个包）')
    expect(text).toContain('包名: Acme.Pkg.1.var')
    expect(text).toContain('路径: C:\\VaM\\AddonPackages\\Acme\\Acme.Pkg.1.var')
    expect(text).toContain('类型: clothes')
    expect(text).toContain('缺失 2 个依赖:')
    expect(text.trimEnd().endsWith('B.1')).toBe(true)
  })

  it('单包 CSV 带 BOM 且只有「依赖名称」一列', () => {
    const csv = buildModalCsvContent(row({ missingDeps: ['A.1', 'B.1'] }))
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv.slice(1).split('\n')).toEqual(['依赖名称', 'A.1', 'B.1'])
  })

  it('批量 TXT 含汇总行与去重清单段', () => {
    const text = buildBulkTxtContent(
      [
        row({ fileName: 'A.1.var', missingDeps: ['X.1'] }),
        row({ fileName: 'B.1.var', missingDeps: ['Y.1'] })
      ],
      ['X.1', 'Y.1'],
      now
    )
    expect(text).toContain('共选择 2 个包，2 个不重复的缺失依赖')
    expect(text).toContain('--- A.1.var ---')
    expect(text).toContain('所有不重复的缺失依赖名称:')
    expect(text.trimEnd().endsWith('Y.1')).toBe(true)
  })

  it('批量 CSV 表头固定 5 列，依赖用 "; " 连接', () => {
    const csv = buildBulkCsvContent([
      row({ fileName: 'A.1.var', missingDeps: ['X.1', 'Y.1'], category: 'scene' })
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).split('\n')
    expect(lines[0]).toBe('包名,文件路径,类型,缺失依赖数量,缺失依赖列表')
    expect(lines[1]).toBe('A.1.var,C:\\VaM\\AddonPackages\\Acme\\Acme.Pkg.1.var,scene,2,X.1; Y.1')
  })

  it('CSV 字段含逗号/引号时加引号并转义', () => {
    const csv = buildBulkCsvContent([row({ fileName: 'A,B"C.1.var', missingDeps: ['X.1'] })])
    expect(csv).toContain('"A,B""C.1.var"')
  })
})
