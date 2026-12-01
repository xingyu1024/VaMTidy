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
 * 备份格式（alignment-plan C2）。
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
    expect(parsed.collections).toEqual(collections)
    expect(JSON.parse(text).version).toBe(BACKUP_VERSION)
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
      collections: [{ id: 'c1', name: 'S 级', groupId: 'g1', items: ['a.var', 'z.var'], updatedAt: 300 }]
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
      { id: 'x', name: '', groupId: '', items: [], updatedAt: 0 }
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
})
