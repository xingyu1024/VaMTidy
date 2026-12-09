import { describe, expect, it } from 'vitest'
import type { ClothingItem } from '@vamtidy/contracts'
import {
  buildDuplicates,
  buildPresetUsage,
  buildSizeInsights,
  buildTextures
} from '../../main/services/clothing/insights'
import type { PresetScanResult } from '../../main/services/clothing/insights'
import { parsePresetClothingRefs, parseSceneClothingRefs } from '../../main/services/clothing/custom'

function item(overrides: Partial<ClothingItem>): ClothingItem {
  return {
    varPath: 'C:/lib/AddonPackages/Acme.Cloth.1.var',
    internalPath: 'Custom/Clothing/Female/Acme/DressA',
    category: 'Clothing',
    name: 'DressA',
    creator: 'Acme',
    gender: 'Female',
    builtinTags: ['Female'],
    userTags: [],
    sizeBytes: 100,
    ...overrides
  }
}

function preset(name: string, refs: { id: string; enabled: boolean }[]): PresetScanResult {
  return {
    presetPath: `C:/VaM/Custom/Atom/Person/Clothing/${name}.vap`,
    presetName: name,
    refs: refs.map((ref) => ({
      packagePath: ref.id,
      internalId: ref.id,
      enabled: ref.enabled
    }))
  }
}

describe('服饰预设引用解析', () => {
  it('服装预设的 storables 直接在根对象，也能抽出 geometry 引用', () => {
    const refs = parsePresetClothingRefs(
      JSON.stringify({
        storables: [
          {
            id: 'geometry',
            clothing: [
              { id: 'Tank Top', enabled: 'true' },
              {
                id: 'Acme.Cloth.1:/Custom/Clothing/Female/Acme/DressA/A.vam',
                internalId: 'Acme:DressA',
                enabled: 'true'
              },
              { id: 'X', internalId: 'Acme:Off', enabled: 'false' }
            ]
          }
        ]
      })
    )
    expect(refs).toEqual([
      {
        packagePath: 'Acme.Cloth.1:/Custom/Clothing/Female/Acme/DressA/A.vam',
        internalId: 'Acme:DressA',
        enabled: true
      },
      { packagePath: 'X', internalId: 'Acme:Off', enabled: false }
    ])
  })

  it('场景的 atoms[].storables 解析保持不变', () => {
    const refs = parseSceneClothingRefs(
      JSON.stringify({
        atoms: [
          {
            storables: [
              {
                id: 'geometry',
                clothing: [{ id: 'p', internalId: 'A:B', enabled: 'true' }]
              }
            ]
          }
        ]
      })
    )
    expect(refs).toHaveLength(1)
    expect(refs[0]?.internalId).toBe('A:B')
  })
})

describe('C-3 重复 uid', () => {
  it('跨包组进入列表，同包双性别只计数', () => {
    const items = [
      item({ uid: 'Acme:DressA', uidKey: 'acme:dressa' }),
      item({
        varPath: 'C:/lib/AddonPackages/Other.Cloth.1.var',
        uid: 'ACME:DRESSa',
        uidKey: 'acme:dressa',
        gender: 'Male'
      }),
      item({
        uid: 'Acme:OnlyHere',
        uidKey: 'acme:onlyhere',
        gender: 'Female',
        internalPath: 'Custom/Clothing/Female/Acme/Same'
      }),
      item({
        uid: 'Acme:OnlyHere',
        uidKey: 'acme:onlyhere',
        gender: 'Male',
        internalPath: 'Custom/Clothing/Male/Acme/Same'
      })
    ]
    const { groups, summary } = buildDuplicates(items, [])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({
      uidKey: 'acme:dressa',
      packageCount: 2,
      extraEntries: 1,
      totalSizeBytes: 200,
      uidVariants: ['Acme:DressA', 'ACME:DRESSa']
    })
    expect(summary).toMatchObject({
      groups: 1,
      extraEntries: 1,
      crossPackageGroups: 1,
      samePackageGroups: 1
    })
  })

  it('重复组内条目按包名排序，不受扫描顺序影响', () => {
    const { groups } = buildDuplicates(
      [
        item({
          varPath: 'C:/lib/AddonPackages/Other.Cloth.1.var',
          uid: 'ACME:DRESSa',
          uidKey: 'acme:dressa',
          gender: 'Male'
        }),
        item({ uid: 'Acme:DressA', uidKey: 'acme:dressa' })
      ],
      []
    )
    expect(groups[0]?.entries.map((entry) => entry.fileName)).toEqual([
      'Acme.Cloth.1.var',
      'Other.Cloth.1.var'
    ])
  })
})

describe('C-4 / C-7 预设使用率', () => {
  const items = [
    item({ uid: 'Acme:DressA', uidKey: 'acme:dressa' }),
    item({ uid: 'Acme:Unused', uidKey: 'acme:unused' })
  ]

  it('只统计 enabled 引用，并标出缺失/关闭', () => {
    const presets = [
      preset('P1', [
        { id: 'Acme:DressA', enabled: true },
        { id: 'Acme:Missing', enabled: true },
        { id: 'Acme:Off', enabled: false }
      ])
    ]
    const { summary, graphs, usageByKey } = buildPresetUsage(items, presets)
    expect(usageByKey.get('acme:dressa')).toBe(1)
    expect(usageByKey.has('acme:off')).toBe(false)
    expect(summary).toEqual({
      presetCount: 1,
      refCount: 3,
      usedUids: 1,
      knownUids: 2,
      unusedUids: 1,
      missingRefs: 1
    })
    expect(graphs[0]).toMatchObject({ presetName: 'P1', refCount: 3, missingCount: 1 })
    expect(graphs[0]?.refs.find((ref) => ref.internalId === 'Acme:Off')?.enabled).toBe(false)
  })
})

describe('C-6 材质替换', () => {
  it('按作者+目录名匹配普通服饰，纯贴图目录单独返回', () => {
    const textures = buildTextures([
      item({
        varPath: 'C:/lib/AddonPackages/Override.1.var',
        internalPath: 'Custom/Clothing/Female/Acme/DressA',
        name: 'DressA',
        textureOnly: true,
        sizeBytes: 500
      }),
      item({
        varPath: 'C:/lib/AddonPackages/Acme.Cloth.1.var',
        internalPath: 'Custom/Clothing/Male/Acme/DressA',
        name: 'DressA real',
        uid: 'Acme:DressA',
        uidKey: 'acme:dressa'
      })
    ])
    expect(textures).toHaveLength(1)
    expect(textures[0]?.matches).toEqual([
      {
        varPath: 'C:/lib/AddonPackages/Acme.Cloth.1.var',
        fileName: 'Acme.Cloth.1.var',
        internalPath: 'Custom/Clothing/Male/Acme/DressA',
        name: 'DressA real',
        uid: 'Acme:DressA'
      }
    ])
  })
})

describe('C-5 体积归因', () => {
  it('按扩展名分类并给出最大条目/最大包', () => {
    const size = buildSizeInsights([
      {
        varPath: 'C:/lib/AddonPackages/A.var',
        fileName: 'A.var',
        entries: [
          { path: 'Custom/Clothing/Female/A/Dress/a.png', size: 300 },
          { path: 'Custom/Clothing/Female/A/Dress/a.vab', size: 1000 },
          { path: 'Custom/Clothing/Female/A/Dress/a.vaj', size: 20 },
          { path: 'Custom/Clothing/Female/A/Dress/a_Red.vap', size: 5 },
          { path: 'Custom/Clothing/Female/A/Dress/a.txt', size: 1 },
          { path: 'Custom/Other/x.png', size: 9999 }
        ]
      },
      {
        varPath: 'C:/lib/AddonPackages/B.var',
        fileName: 'B.var',
        entries: [{ path: 'Custom/Clothing/Female/B/Hat/h.png', size: 50 }]
      }
    ])
    expect(size.totalBytes).toBe(1376)
    expect(size.byType.find((bucket) => bucket.kind === 'texture')).toMatchObject({
      count: 2,
      sizeBytes: 350
    })
    expect(size.byType.find((bucket) => bucket.kind === 'mesh')?.sizeBytes).toBe(1000)
    expect(size.topFiles[0]?.internalPath).toContain('a.vab')
    expect(size.topPackages.map((pkg) => pkg.fileName)).toEqual(['A.var', 'B.var'])
  })
})
