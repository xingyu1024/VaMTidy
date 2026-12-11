import { describe, expect, it } from 'vitest'
import {
  buildDirectoryTree,
  computeStatistics,
  flattenDirectoryTree,
  ratingToTier,
  safePercent,
  sizeBucketIndex,
  type StatisticsSourceInput,
  type StatsPackageRow
} from '../../renderer/src/utils/statistics-model'

const MB = 1024 * 1024

function pkg(overrides: Partial<StatsPackageRow> = {}): StatsPackageRow {
  return {
    filename: 'Acme.Pkg.1',
    author: 'Acme',
    packageName: 'Pkg',
    version: '1',
    category: 'looks',
    filesize: 10,
    parsingStatus: 'Normal',
    metaCreateTime: Date.UTC(2026, 0, 15),
    fileHash: null,
    ...overrides
  }
}

function source(overrides: Partial<StatisticsSourceInput> = {}): StatisticsSourceInput {
  return {
    packages: [],
    pathRows: [],
    addonLibraries: [],
    dependencies: [],
    presets: [],
    collections: [],
    ratings: [],
    tags: [],
    ...overrides
  }
}

describe('statistics-model 基础', () => {
  it('safePercent 保留两位小数且零分母返回 0', () => {
    expect(safePercent(1, 3)).toBe(33.33)
    expect(safePercent(5, 0)).toBe(0)
  })

  it('大小分档边界：区间左闭右开，超过 1GB 落最后一档', () => {
    expect(sizeBucketIndex(0)).toBe(0)
    expect(sizeBucketIndex(MB - 1)).toBe(0)
    expect(sizeBucketIndex(MB)).toBe(1)
    expect(sizeBucketIndex(1024 * MB)).toBe(6)
  })

  it('评分档位：1–5 星换算为 10 分制（5=S / 4=A / 3=B / 2=C / 1=D）', () => {
    expect(ratingToTier(5)).toBe('S')
    expect(ratingToTier(4)).toBe('A')
    expect(ratingToTier(3)).toBe('B')
    expect(ratingToTier(2)).toBe('C')
    expect(ratingToTier(1)).toBe('D')
    // 兼容 1.2.2 的 10 分制历史数据
    expect(ratingToTier(10)).toBe('S')
    expect(ratingToTier(7)).toBe('A')
  })
})

describe('总览 / 资源库健康度 / 类别分布', () => {
  it('总数取 packagePathTable，体积取 basePackageTable，解析异常按状态拆解', () => {
    const packages = [
      pkg({ filename: 'A.1', filesize: 100 }),
      pkg({ filename: 'B.1', filesize: 200, parsingStatus: 'Failed', category: 'clothes' }),
      pkg({ filename: 'C.1', filesize: 300, category: 'Unknown' })
    ]
    const model = computeStatistics(
      source({
        packages,
        pathRows: [
          { filepath: 'C:\\VaM\\AddonPackages\\A.1.var', filename: 'A.1', addonId: 'lib' },
          { filepath: 'C:\\VaM\\AddonPackages\\B.1.var', filename: 'B.1', addonId: 'lib' },
          { filepath: 'C:\\VaM\\AddonPackages\\C.1.var', filename: 'C.1', addonId: 'lib' }
        ],
        presets: [{ filename: 'P.1.vap' }, { filename: 'P.2.json' }]
      })
    )
    expect(model.overview.totalPackages).toBe(3)
    expect(model.overview.totalFileSize).toBe(600)
    expect(model.overview.totalPresets).toBe(2)
    expect(model.overview.parseErrorStats).toMatchObject({
      scannedCount: 3,
      errorCount: 1,
      errorDiskSize: 200
    })
    expect(model.overview.parseErrorStats.breakdown).toEqual([
      { status: 'Failed', count: 1, percentage: 100, fixable: false }
    ])
    expect(model.overview.categoryDistribution).toEqual([
      { name: 'looks', count: 1, percentage: 33.33 },
      { name: 'clothes', count: 1, percentage: 33.33 },
      { name: 'other', count: 1, percentage: 33.33 }
    ])
  })
})

describe('存储空间目录树', () => {
  it('按资源库建树；hash 缺失时用 filename 兜底大小；拍平后带缩进深度', () => {
    const packages = [
      pkg({ filename: 'A.1', filesize: 10 }),
      pkg({ filename: 'B.2', filesize: 20 })
    ]
    const model = source({
      packages,
      addonLibraries: [{ id: 'lib', name: 'VaM', path: 'C:\\VaM\\AddonPackages' }],
      pathRows: [
        {
          filepath: 'C:\\VaM\\AddonPackages\\Acme\\A.1.var',
          filename: 'A.1',
          addonId: 'lib',
          fileHash: null
        },
        {
          filepath: 'C:\\VaM\\AddonPackages\\Beta\\B.2.var',
          filename: 'B.2',
          addonId: 'lib',
          fileHash: null
        }
      ]
    })
    const tree = buildDirectoryTree(model)
    expect(tree).toHaveLength(1)
    expect(tree[0]).toMatchObject({
      name: 'VaM',
      fileCount: 2,
      totalSize: 30,
      percentage: 1
    })
    expect(tree[0].children?.map((node) => node.name).sort()).toEqual(['Acme', 'Beta'])
    const flat = flattenDirectoryTree(tree)
    expect(flat.map((row) => [row.name, row.depth])).toEqual([
      ['VaM', 0],
      ['Beta', 1],
      ['Acme', 1]
    ])
  })

  it('没有 addonId 的路径进「未分配」，不混进资源库树', () => {
    const model = source({
      packages: [pkg({ filename: 'X.1', filesize: 5 })],
      pathRows: [{ filepath: 'D:\\Loose\\X.1.var', filename: 'X.1', addonId: '', fileHash: null }]
    })
    const tree = buildDirectoryTree(model)
    expect(tree).toHaveLength(1)
    expect(tree[0]).toMatchObject({ key: '__orphan__', isOrphan: true, totalSize: 5 })
  })
})

describe('资源分析', () => {
  it('作者 TOP / 多版本包 / 热门依赖按原版口径', () => {
    const model = computeStatistics(
      source({
        packages: [
          pkg({ filename: 'Acme.Pkg.1', version: '1', filesize: 10 }),
          pkg({ filename: 'Acme.Pkg.2', version: '2', filesize: 20 }),
          pkg({ filename: 'Beta.Other.1', author: 'Beta', packageName: 'Other', version: '1' })
        ],
        dependencies: [
          { filename: 'Acme.Pkg.1', dependency: 'Util.Core.1.var' },
          { filename: 'Acme.Pkg.2', dependency: 'Util.Core.2.var' },
          { filename: 'Beta.Other.1', dependency: 'Util.Core.1.var' }
        ]
      })
    )
    expect(model.resources.authorRanking[0]).toEqual({
      author: 'Acme',
      count: 2,
      percentage: 66.67
    })
    expect(model.resources.versionAnalysis).toEqual([
      { authorPackage: 'Acme.Pkg', versionCount: 2, latestVersion: 2, totalSize: 30 }
    ])
    expect(model.resources.dependencyRanking).toEqual([{ dependency: 'Util.Core', count: 3 }])
  })

  it('文件大小分布 7 档，计数与占比互相对齐', () => {
    const model = computeStatistics(
      source({
        packages: [
          pkg({ filename: 'A', filesize: 512 }),
          pkg({ filename: 'B', filesize: 2 * MB }),
          pkg({ filename: 'C', filesize: 2 * 1024 * MB })
        ]
      })
    )
    expect(model.resources.sizeDistribution.map((item) => item.count)).toEqual([
      1, 1, 0, 0, 0, 0, 1
    ])
    expect(model.resources.sizeDistribution[0].percentage).toBe(33.33)
  })
})

describe('评分标注', () => {
  it('评分分布、未评分、标签排行、合集覆盖率与排行', () => {
    const model = computeStatistics(
      source({
        packages: [
          pkg({ filename: 'A.1' }),
          pkg({ filename: 'B.1' }),
          pkg({ filename: 'C.1' }),
          pkg({ filename: 'D.1' })
        ],
        ratings: [
          { filename: 'A.1.var', rating: 5, updatedAt: 10, tags: ['fav', 'fav', 'hot'] },
          { filename: 'B.1.var', rating: 4, updatedAt: 20, tags: ['hot'] }
        ],
        tags: [
          { id: 'fav', name: 'Favorite', color: '#f00' },
          { id: 'hot', name: 'Hot' }
        ],
        collections: [
          { id: 'c1', name: 'Favorites', type: 'manual', items: ['A.1.var'] },
          { id: 'c2', name: 'Recent', type: 'dynamic', items: ['B.1.var', 'C.1.var'] }
        ]
      })
    )
    expect(model.annotations.totalRated).toBe(2)
    expect(model.annotations.totalUnrated).toBe(2)
    expect(model.annotations.ratingDistribution.map((item) => [item.tier, item.count])).toEqual([
      ['S', 1],
      ['A', 1],
      ['B', 0],
      ['C', 0],
      ['D', 0],
      ['unrated', 2]
    ])
    expect(model.annotations.tagRanking[0]).toMatchObject({
      id: 'fav',
      name: 'Favorite',
      color: '#f00',
      count: 2
    })
    expect(model.annotations.collectionCoverage).toEqual({
      coveredCount: 3,
      totalCount: 4,
      coverageRate: 75,
      manualCount: 1,
      dynamicCount: 1,
      avgItemsPerCollection: 1.5
    })
    expect(model.annotations.collectionRanking[0]).toMatchObject({
      id: 'c2',
      type: 'dynamic',
      count: 2,
      percentage: 50
    })
  })
})

describe('趋势洞察', () => {
  it('按 meta.json 创建月份累计；最近动态按时间倒序并合并 60 秒内同类操作', () => {
    const base = Date.UTC(2026, 0, 15)
    const model = computeStatistics(
      source({
        packages: [
          pkg({ filename: 'A.1', metaCreateTime: base }),
          pkg({ filename: 'B.1', metaCreateTime: base + 10_000 }),
          pkg({ filename: 'C.1', metaCreateTime: Date.UTC(2026, 1, 2) })
        ],
        collections: [
          {
            id: 'c1',
            name: 'Favorites',
            type: 'manual',
            createdAt: Date.UTC(2026, 1, 3),
            items: []
          }
        ],
        ratings: [{ filename: 'A.1.var', rating: 4, updatedAt: Date.UTC(2026, 1, 4) }],
        presets: [{ filename: 'P.1.vap', created_at: Date.UTC(2026, 1, 5) }]
      })
    )
    expect(model.trends.growthTrend).toEqual([
      { month: '2026-01', newCount: 2, cumulative: 2 },
      { month: '2026-02', newCount: 1, cumulative: 3 }
    ])
    expect(model.trends.recentTimeline[0]).toMatchObject({
      type: 'preset',
      title: 'P.1.vap'
    })
    const packageBatch = model.trends.recentTimeline.find(
      (event) => event.type === 'package' && event.batchCount === 2
    )
    expect(packageBatch).toMatchObject({ batchCount: 2 })
    expect(packageBatch?.batchTitles).toEqual(['B.1', 'A.1'])
  })
})
