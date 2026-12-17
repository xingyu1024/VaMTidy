import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  expandDependencyFiles,
  filterVarRows,
  matchPresetDependencies,
  type VarFilterOptions
} from '../../renderer/src/utils/var-filter'
import { getPackageDatabase } from '../../renderer/src/db/schema'
import { queryDependentsOf, queryPackageDependencies } from '../../renderer/src/db/repositories'

interface Row {
  fileName: string
  creator: string
  packageName: string
  filePath: string
  category: string
  parsingStatus: string
}

const rows: Row[] = [
  {
    fileName: 'A.One.1.var',
    creator: 'A',
    packageName: 'One',
    filePath: 'C:/VaM/AddonPackages/Clothing/A.One.1.var',
    category: 'clothes',
    parsingStatus: 'Normal'
  },
  {
    fileName: 'B.Two.2.var',
    creator: 'B',
    packageName: 'Two',
    filePath: 'C:/VaM/AddonPackages/Scene/B.Two.2.var',
    category: 'scene',
    parsingStatus: 'Failed'
  },
  {
    fileName: 'C.Three.3.var',
    creator: 'C',
    packageName: 'Three',
    filePath: 'C:/VaM/AddonPackages/Clothing/Sub/C.Three.3.var',
    category: 'clothes',
    parsingStatus: 'Normal'
  }
]

function options(overrides: Partial<VarFilterOptions> = {}): VarFilterOptions {
  return {
    keyword: '',
    dir: '',
    dirOf: (filePath) =>
      filePath.replace(/\\/g, '/').split('/AddonPackages/')[1]?.split('/').slice(0, -1).join('/') ??
      '',
    collectionItems: null,
    favoriteFilter: 'all',
    hiddenFilter: 'all',
    abnormalOnly: false,
    categories: [],
    favorites: new Set(),
    hidden: new Set(),
    ...overrides
  }
}

describe('filterVarRows', () => {
  it('combines collection, favorite and hidden filters', () => {
    const result = filterVarRows(
      rows,
      options({
        collectionItems: new Set(['A.One.1.var', 'C.Three.3.var']),
        favoriteFilter: 'favorite',
        hiddenFilter: 'visible',
        favorites: new Set(['A.One.1.var', 'C.Three.3.var']),
        hidden: new Set(['C.Three.3.var'])
      })
    )
    expect(result.map((row) => row.fileName)).toEqual(['A.One.1.var'])
  })

  it('filters abnormal packages and display categories', () => {
    expect(filterVarRows(rows, options({ abnormalOnly: true })).map((row) => row.fileName)).toEqual(
      ['B.Two.2.var']
    )
    expect(
      filterVarRows(rows, options({ categories: ['scene'] })).map((row) => row.fileName)
    ).toEqual(['B.Two.2.var'])
    // 多选取并集；排除取差集（原版「筛选类型」/「排除类型」）
    expect(
      filterVarRows(rows, options({ categories: ['clothes', 'scene'] })).map((row) => row.fileName)
    ).toEqual(['A.One.1.var', 'B.Two.2.var', 'C.Three.3.var'])
    expect(
      filterVarRows(rows, options({ excludeCategories: ['clothes'] })).map((row) => row.fileName)
    ).toEqual(['B.Two.2.var'])
  })

  it('keeps directory filtering subtree-scoped and searches name fields', () => {
    expect(filterVarRows(rows, options({ dir: 'Clothing' })).map((row) => row.fileName)).toEqual([
      'A.One.1.var',
      'C.Three.3.var'
    ])
    expect(filterVarRows(rows, options({ keyword: 'three' })).map((row) => row.fileName)).toEqual([
      'C.Three.3.var'
    ])
  })
})

describe('matchPresetDependencies', () => {
  it('matches by base name, prefers latest, and reports missing dependencies', () => {
    const packages = [
      { fileName: 'A.One.1.var', creator: 'A', packageName: 'One', isLatest: false },
      { fileName: 'A.One.2.var', creator: 'A', packageName: 'One', isLatest: true },
      { fileName: 'B.Two.1.var', creator: 'B', packageName: 'Two', isLatest: true }
    ]
    const result = matchPresetDependencies(['A.One.1', 'b.two.1', 'Missing.Pack.1'], packages)
    expect(result.files).toEqual(['A.One.2.var', 'B.Two.1.var'])
    expect(result.missing).toEqual(['Missing.Pack.1'])
  })
})

describe('expandDependencyFiles', () => {
  it('walks the dependency closure without duplicates', async () => {
    const packages = [
      { fileName: 'A.One.1.var', creator: 'A', packageName: 'One', isLatest: true },
      { fileName: 'B.Two.1.var', creator: 'B', packageName: 'Two', isLatest: true },
      { fileName: 'C.Three.1.var', creator: 'C', packageName: 'Three', isLatest: true }
    ]
    const deps = new Map<string, string[]>([
      ['A.One.1', ['B.Two.1', 'B.Two.1']],
      ['B.Two.1', ['C.Three.1']],
      ['C.Three.1', []]
    ])
    const result = await expandDependencyFiles(['A.One.1.var'], packages, async (names) => {
      const out = new Map<string, string[]>()
      for (const name of names)
        out.set(name.replace(/\.var$/, ''), deps.get(name.replace(/\.var$/, '')) ?? [])
      return out
    })
    expect(result.files).toEqual(['A.One.1.var', 'B.Two.1.var', 'C.Three.1.var'])
    expect(result.missing).toBe(0)
  })

  it('counts missing dependencies once and keeps available files', async () => {
    const packages = [{ fileName: 'A.One.1.var', creator: 'A', packageName: 'One', isLatest: true }]
    const result = await expandDependencyFiles(['A.One.1.var'], packages, async () => {
      return new Map([['A.One.1', ['Missing.Pack.1', 'Missing.Pack.1']]])
    })
    expect(result.files).toEqual(['A.One.1.var'])
    expect(result.missing).toBe(1)
  })
})

describe('queryDependentsOf', () => {
  beforeEach(async () => {
    await getPackageDatabase().packageDependencyTable.clear()
  })

  it('按依赖版本精确反查，不误配前缀相近的其它包', async () => {
    await getPackageDatabase().packageDependencyTable.bulkPut([
      { id: 'A.One.1::B.Two.1', filename: 'A.One.1', dependency: 'B.Two.1' },
      { id: 'A.Two.1::b.two.1', filename: 'A.Two.1', dependency: 'b.two.1' },
      { id: 'A.Three.1::B.Two.10', filename: 'A.Three.1', dependency: 'B.Two.10' },
      { id: 'A.Four.1::B.TwoExtra.1', filename: 'A.Four.1', dependency: 'B.TwoExtra.1' }
    ])
    expect(await queryDependentsOf('B.Two.1.var')).toEqual(['A.One.1'])
  })
})

describe('queryPackageDependencies', () => {
  beforeEach(async () => {
    await getPackageDatabase().packageDependencyTable.clear()
  })
  afterAll(async () => {
    await getPackageDatabase().delete()
  })

  it('returns dependencies keyed by the package stem', async () => {
    await getPackageDatabase().packageDependencyTable.bulkPut([
      { id: 'A.One.1::B.Two.1', filename: 'A.One.1', dependency: 'B.Two.1' },
      { id: 'A.One.1::C.Three.1', filename: 'A.One.1', dependency: 'C.Three.1' },
      { id: 'Other.1::X.Y.1', filename: 'Other.1', dependency: 'X.Y.1' }
    ])
    const result = await queryPackageDependencies(['A.One.1.var'])
    expect(result.get('A.One.1')).toEqual(['B.Two.1', 'C.Three.1'])
    expect(result.has('Other.1')).toBe(false)
  })
})
