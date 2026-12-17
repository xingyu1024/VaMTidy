import { describe, expect, it } from 'vitest'
import {
  formatCreatedAt,
  formatRelativeTime,
  mergeRuleMatches,
  pruneMissingReferences,
  validateTransfer
} from '../../renderer/src/utils/demand'

const LABELS = {
  justNow: '刚刚',
  minutesAgo: '{n} 分钟前',
  hoursAgo: '{n} 小时前',
  daysAgo: '{n} 天前'
}

describe('formatRelativeTime', () => {
  it('按分钟/小时/天分档', () => {
    const now = 1_000_000_000
    expect(formatRelativeTime(now - 30_000, now, LABELS)).toBe('刚刚')
    expect(formatRelativeTime(now - 5 * 60_000, now, LABELS)).toBe('5 分钟前')
    expect(formatRelativeTime(now - 3 * 3_600_000, now, LABELS)).toBe('3 小时前')
    expect(formatRelativeTime(now - 2 * 86_400_000, now, LABELS)).toBe('2 天前')
  })

  it('未来时间按刚刚处理（时钟漂移不显示负数）', () => {
    expect(formatRelativeTime(2_000, 1_000, LABELS)).toBe('刚刚')
  })
})

describe('mergeRuleMatches', () => {
  it('保留人工成员，只追加新命中', () => {
    expect(mergeRuleMatches(['A.1.var'], ['A.1.var', 'B.2.var'])).toEqual(['A.1.var', 'B.2.var'])
  })
})

describe('pruneMissingReferences', () => {
  it('只删除确认失效的引用，大小写不敏感', () => {
    const result = pruneMissingReferences(
      {
        varNames: ['A.1.var', 'B.2.var'],
        presetPaths: ['C:\\p\\x.vap'],
        folderPaths: ['C:\\f']
      },
      { varNames: ['a.1.var'], presetPaths: ['c:\\P\\X.vap'], folderPaths: ['c:\\F'] }
    )
    expect(result.removed).toBe(3)
    expect(result.next).toEqual({ varNames: ['B.2.var'], presetPaths: [], folderPaths: [] })
  })
})

describe('validateTransfer', () => {
  const managed = ['link-packages', 'link-folders', 'depend']

  it('AddonPackages 只剩管理目录且源目录存在时通过', () => {
    expect(
      validateTransfer({
        addonEntries: managed.map((name) => ({ name, isDirectory: true })),
        managedDirs: managed,
        sourcePath: 'D:\\VAM\\old',
        sourceExists: true
      })
    ).toEqual({ ok: true })
  })

  it('仍有未转移的目录或文件时拒绝', () => {
    expect(
      validateTransfer({
        addonEntries: [{ name: 'Acme', isDirectory: true }],
        managedDirs: managed,
        sourcePath: 'D:\\VAM\\old',
        sourceExists: true
      }).reason
    ).toBe('notEmpty')
    expect(
      validateTransfer({
        addonEntries: [{ name: 'A.1.var', isDirectory: false }],
        managedDirs: managed,
        sourcePath: 'D:\\VAM\\old',
        sourceExists: true
      }).reason
    ).toBe('notEmpty')
  })

  it('未选择或源目录不存在时报 noSource', () => {
    expect(
      validateTransfer({
        addonEntries: [],
        managedDirs: managed,
        sourcePath: '',
        sourceExists: false
      }).reason
    ).toBe('noSource')
  })
})

describe('formatCreatedAt', () => {
  it('固定 YYYY-MM-DD HH:mm:ss（原版抽屉口径）', () => {
    expect(formatCreatedAt(new Date(2026, 11, 12, 22, 45, 21).getTime())).toBe(
      '2026-12-12 22:45:21'
    )
  })
})
