import { describe, expect, it } from 'vitest'
import { formatBytes, formatDate } from '../../renderer/src/utils/format'

/**
 * 展示层格式化的唯一实现（性能计划 S1/S2）。
 *
 * 合并前有 6 份 `formatBytes`（其中统计页用 2 位小数、无空格、到 TB），
 * 这里把两种约定都钉住——否则合并动作会悄悄改掉统计页的显示文本。
 */
describe('formatBytes', () => {
  it('默认：1 位小数、带空格、最大 GB', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1536 * 1024)).toBe('1.5 MB')
    expect(formatBytes(2.5 * 1024 ** 3)).toBe('2.5 GB')
  })

  it('超过最大单位时停留在最大单位', () => {
    expect(formatBytes(2 * 1024 ** 4)).toBe('2048.0 GB')
  })

  it('统计页约定：2 位小数、无空格、到 TB', () => {
    const exact = (bytes: number): string =>
      formatBytes(bytes, { digits: 2, space: false, maxUnit: 4 })
    expect(exact(512)).toBe('512B')
    expect(exact(1536 * 1024)).toBe('1.50MB')
    expect(exact(2 * 1024 ** 4)).toBe('2.00TB')
  })
})

describe('formatDate', () => {
  it('compact：同年只写月日', () => {
    const thisYear = new Date().getFullYear()
    const june = new Date(thisYear, 5, 15).getTime()
    expect(formatDate(june)).toBe('6月15日')
  })

  it('compact：跨年写全年月日', () => {
    const oldYear = new Date().getFullYear() - 3
    const march = new Date(oldYear, 2, 2).getTime()
    expect(formatDate(march)).toBe(`${oldYear}年3月2日`)
  })

  it('full：完整年月日（按需启动页的「最近更新」）', () => {
    const stamp = new Date(2024, 0, 9).getTime()
    expect(formatDate(stamp, 'full')).toMatch(/2024/)
    // zh-CN 的完整形态含年/月/日三个数字段
    expect(formatDate(stamp, 'full').replace(/\D/g, '')).toBe('20240109')
  })
})
