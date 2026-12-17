import { describe, expect, it } from 'vitest'
import {
  BACKUP_VERSION,
  BackupFormatError,
  parseCollectionBackup,
  parseDemandBackup,
  serializeCollectionBackup,
  serializeDemandBackup
} from '../../renderer/src/utils/backup'

/**
 * 备份格式。
 *
 * 两条消费方真正依赖的性质：**往返一致** 与 **导入按 id 幂等合并**
 * （重复导入不产生重复条目，也不覆盖用户后来添加的成员）。
 */
describe('合集备份', () => {
  const groups = [
    { id: 'g1', name: '收藏夹', builtin: true },
    { id: 'g2', name: '自定义', builtin: false }
  ]
  const collections = [
    { id: 'c1', name: 'S 级', groupId: 'g1', items: ['a.var', 'b.var'], updatedAt: 100 },
    { id: 'c2', name: '测试', groupId: 'g2', items: ['c.var'], updatedAt: 200 }
  ]

  it('序列化后可原样解析回来', () => {
    const text = serializeCollectionBackup(groups, collections)
    const parsed = parseCollectionBackup(text)
    expect(parsed.groups).toEqual(groups)
    // 新字段（描述/类型/缩略图）补齐默认值后与入参一致
    expect(parsed.collections).toEqual(
      collections.map((row) => ({
        ...row,
        description: '',
        type: 'manual',
        customThumbnail: null
      }))
    )
    expect(JSON.parse(text).version).toBe(BACKUP_VERSION)
  })

  it('描述 / 类型 / 缩略图随备份往返', () => {
    const rich = [
      {
        id: 'c9',
        name: '动态集',
        groupId: 'g2',
        items: ['x.var'],
        updatedAt: 500,
        description: '自动聚合',
        type: 'dynamic' as const,
        customThumbnail: 'data:image/webp;base64,AAA'
      }
    ]
    const parsed = parseCollectionBackup(serializeCollectionBackup(groups, rich))
    expect(parsed.collections[0]).toMatchObject({
      description: '自动聚合',
      type: 'dynamic',
      customThumbnail: 'data:image/webp;base64,AAA'
    })
  })

  it('重复导入不产生重复条目，且成员取并集', () => {
    const text = serializeCollectionBackup(groups, collections)
    const first = parseCollectionBackup(text)
    const second = parseCollectionBackup(text, first)
    expect(second.groups).toHaveLength(2)
    expect(second.collections).toHaveLength(2)
    const c1 = second.collections.find((row) => row.id === 'c1')!
    expect(c1.items.sort()).toEqual(['a.var', 'b.var'])
  })

  it('导入不会覆盖已有合集里后来添加的成员', () => {
    const existing = {
      groups,
      collections: [
        { id: 'c1', name: 'S 级', groupId: 'g1', items: ['a.var', 'z.var'], updatedAt: 300 }
      ]
    }
    const text = serializeCollectionBackup(groups, collections)
    const merged = parseCollectionBackup(text, existing)
    const c1 = merged.collections.find((row) => row.id === 'c1')!
    expect(c1.items).toContain('z.var')
    expect(c1.items).toContain('b.var')
  })

  it('拒绝非合集备份与不支持的版本', () => {
    expect(() => parseCollectionBackup('{"kind":"demand","version":1}')).toThrow(BackupFormatError)
    expect(() => parseCollectionBackup(`{"kind":"collections","version":99}`)).toThrow(
      BackupFormatError
    )
    expect(() => parseCollectionBackup('not json')).toThrow(BackupFormatError)
  })

  it('容忍 BOM 与缺失字段', () => {
    const text = `\uFEFF{"kind":"collections","version":1,"groups":[],"collections":[{"id":"x"}]}`
    const parsed = parseCollectionBackup(text)
    expect(parsed.collections).toEqual([
      {
        id: 'x',
        name: '',
        groupId: '',
        items: [],
        updatedAt: 0,
        description: '',
        type: 'manual',
        customThumbnail: null
      }
    ])
  })
})

describe('方案备份', () => {
  const groups = [{ id: 'g1', name: '常用' }]
  const plans = [{ id: 'p1', name: '方案一', groupId: 'g1', createdAt: 10 }]

  it('往返一致且重复导入幂等', () => {
    const text = serializeDemandBackup(groups, plans)
    const first = parseDemandBackup(text)
    const second = parseDemandBackup(text, first)
    expect(second.groups).toEqual(groups)
    expect(second.plans).toEqual(plans)
    expect(second.plans).toHaveLength(1)
  })

  it('拒绝错误 kind', () => {
    expect(() => parseDemandBackup('{"kind":"collections","version":1}')).toThrow(BackupFormatError)
  })

  it('完整方案字段（预设/文件夹/合集/规则/依赖开关）随备份往返', () => {
    const richPlans = [
      {
        id: 'p-rich',
        name: '完整方案',
        groupId: 'g1',
        createdAt: 123,
        type: 'composite',
        varNames: ['Acme.Main.1.var'],
        presetPaths: ['C:\\VaM\\Custom\\Atom\\Person\\Presets\\a.vap'],
        presetVarNames: ['Acme.PresetDep.2.var'],
        folderPaths: ['C:\\VaM\\Custom\\Assets'],
        collectionIds: ['col-1'],
        rules: [
          { type: 'name' as const, value: 'Acme.' },
          { type: 'path' as const, value: 'AddonPackages\\Acme' }
        ],
        varDependencyEnabled: true,
        presetDependencyEnabled: true,
        collectionDependencyEnabled: true,
        varDependencyNames: ['Dep.A.1'],
        presetDependencyNames: ['Dep.B.1'],
        collectionDependencyNames: ['Dep.C.1']
      }
    ]
    const parsed = parseDemandBackup(serializeDemandBackup(groups, richPlans))
    expect(parsed.plans).toEqual(richPlans)
  })

  it('老备份（只有 varNames）仍可导入', () => {
    const text = JSON.stringify({
      version: 1,
      kind: 'demand',
      exportedAt: 1,
      groups: [{ id: 'g1', name: '旧分组' }],
      plans: [{ id: 'p1', name: '旧方案', groupId: 'g1', createdAt: 1, varNames: ['A.B.1.var'] }]
    })
    const parsed = parseDemandBackup(text)
    expect(parsed.plans).toEqual([
      { id: 'p1', name: '旧方案', groupId: 'g1', createdAt: 1, varNames: ['A.B.1.var'] }
    ])
  })
})
