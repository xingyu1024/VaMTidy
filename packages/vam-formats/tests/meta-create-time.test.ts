import { describe, expect, it } from 'vitest'
import { pickMetaCreateTime } from '../src/zip/entry-reader'

describe('pickMetaCreateTime（原版「创建时间」= meta.json 条目的 zip 时间）', () => {
  const zipTime = Date.UTC(2026, 10, 22, 11, 20, 40)

  it('meta.json 条目带 time 时用它，而不是文件时间', () => {
    const manifest = {
      entries: [
        { path: 'Custom/a.png', size: 1, crc: 1, time: Date.UTC(2020, 0, 1) },
        { path: 'meta.json', size: 2, crc: 0, time: zipTime }
      ]
    }
    expect(pickMetaCreateTime(manifest, Date.UTC(2026, 10, 25))).toBe(zipTime)
  })

  it('条目路径大小写不敏感', () => {
    expect(
      pickMetaCreateTime({ entries: [{ path: 'Meta.JSON', size: 2, crc: 0, time: zipTime }] }, 0)
    ).toBe(zipTime)
  })

  it('旧清单没有条目时间 / 没有 meta.json 时退回 fallback', () => {
    expect(pickMetaCreateTime({ entries: [{ path: 'meta.json', size: 2, crc: 0 }] }, 42)).toBe(42)
    expect(
      pickMetaCreateTime({ entries: [{ path: 'Custom/a.vap', size: 2, crc: 0, time: 1 }] }, 7)
    ).toBe(7)
    expect(pickMetaCreateTime({ entries: [] }, 0)).toBe(0)
  })
})
