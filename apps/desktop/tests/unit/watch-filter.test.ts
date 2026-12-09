import { describe, expect, it } from 'vitest'
import {
  isIgnoredWatchPath,
  shouldReportWatchEvent,
  WatchEventBuffer
} from '../../main/services/watch/filter'

/**
 * 文件监听过滤规则（对齐 1.2.2 `FileWatcherService`）：
 * 只上报 `.var`，忽略软链与依赖缓存目录，同一路径在节流窗口内去重。
 */

describe('isIgnoredWatchPath', () => {
  it('忽略软链与依赖缓存目录（含目录自身）', () => {
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/link-packages/Acme.Pkg.1.var')).toBe(true)
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/link-packages')).toBe(true)
    expect(isIgnoredWatchPath('C:\\VaM\\AddonPackages\\link-folders\\X.var')).toBe(true)
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/link-folders')).toBe(true)
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/depend/Acme.Dep.1.var')).toBe(true)
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/depend')).toBe(true)
  })

  it('普通库路径不算忽略', () => {
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/Acme.Pkg.1.var')).toBe(false)
    // 名字里含 depend 但不是该目录
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/My.Dependency.Pack.1.var')).toBe(false)
    expect(isIgnoredWatchPath('C:/VaM/AddonPackages/link-packages-old/A.var')).toBe(false)
  })
})

describe('shouldReportWatchEvent', () => {
  it('只上报 .var（大小写不敏感）', () => {
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.var')).toBe(true)
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.VAR')).toBe(true)
  })

  it('非 .var 一律不上报（缩略图 / 预设 / prefs）', () => {
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.jpg')).toBe(false)
    expect(shouldReportWatchEvent('C:/VaM/Custom/Atom/Person/Clothing/P1.vap')).toBe(false)
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.var.prefs')).toBe(false)
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.var.tmp')).toBe(false)
  })

  it('下载中的 .var.part 不上报（写完整后才 rename 成 .var）', () => {
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.var.part')).toBe(false)
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/Acme.Pkg.1.VAR.PART')).toBe(false)
  })

  it('忽略目录下的 .var 也不上报', () => {
    expect(shouldReportWatchEvent('C:/VaM/AddonPackages/link-packages/Acme.Pkg.1.var')).toBe(false)
  })

  it('空串与非字符串不上报', () => {
    expect(shouldReportWatchEvent('')).toBe(false)
    expect(shouldReportWatchEvent(undefined as unknown as string)).toBe(false)
  })
})

describe('WatchEventBuffer', () => {
  it('同一路径在窗口内只保留最后一次事件', () => {
    const buffer = new WatchEventBuffer()
    expect(buffer.push('add', 'C:/VaM/A.var')).toBe(true)
    expect(buffer.push('change', 'C:/VaM/A.var')).toBe(true)
    expect(buffer.size).toBe(1)
    expect(buffer.drain()).toEqual([{ type: 'change', path: 'C:/VaM/A.var' }])
    expect(buffer.size).toBe(0)
  })

  it('被过滤的事件不进入缓冲', () => {
    const buffer = new WatchEventBuffer()
    expect(buffer.push('add', 'C:/VaM/A.jpg')).toBe(false)
    expect(buffer.push('add', 'C:/VaM/AddonPackages/depend/B.var')).toBe(false)
    expect(buffer.drain()).toEqual([])
  })

  it('多路径按插入序成批取出，clear 清空', () => {
    const buffer = new WatchEventBuffer()
    buffer.push('add', 'C:/VaM/A.var')
    buffer.push('unlink', 'C:/VaM/B.var')
    expect(buffer.drain()).toEqual([
      { type: 'add', path: 'C:/VaM/A.var' },
      { type: 'unlink', path: 'C:/VaM/B.var' }
    ])
    buffer.push('add', 'C:/VaM/C.var')
    buffer.clear()
    expect(buffer.size).toBe(0)
  })
})
