import { describe, expect, it } from 'vitest'
import type { VarManifest } from '@vamtidy/vam-formats'
import { MemoryEntryReader } from '../../../../packages/vam-formats/tests/helpers/memory-entry-reader'
import { parseDependencyArchive, parseDependencyText } from '../../main/services/deps/parser'

function manifest(entries: VarManifest['entries']): VarManifest {
  return {
    filePath: 'C:\\VaM\\Creator.Self.1.var',
    fileSize: 100,
    fileMtimeMs: 1,
    entries,
    builtAt: 1
  }
}

describe('依赖解析编排', () => {
  it('off 只读 meta，没有 meta 时返回空', async () => {
    const reader = new MemoryEntryReader({ 'Custom/a.vap': '"Creator.Dep.1:/x"' })
    const result = await parseDependencyArchive(
      'C:\\VaM\\Creator.Self.1.var',
      'off',
      manifest([{ path: 'Custom/a.vap', size: 10, crc: 0 }]),
      reader
    )

    expect(result).toEqual({
      dependencies: [],
      mode: 'off',
      viaMeta: false,
      scannedEntries: 0,
      skipped: []
    })
    expect(reader.reads).toEqual([])
  })

  it('fallback 命中 meta 快路径时不扫描其他条目', async () => {
    const reader = new MemoryEntryReader({
      'meta.json': '{"dependencies":{"Creator.Dep.1":"/x"}}',
      'Custom/a.vap': '"Creator.Other.2:/y"'
    })
    const result = await parseDependencyArchive(
      'C:\\VaM\\Creator.Self.1.var',
      'fallback',
      manifest([
        { path: 'meta.json', size: 10, crc: 0 },
        { path: 'Custom/a.vap', size: 10, crc: 0 }
      ]),
      reader
    )

    expect(result).toMatchObject({
      dependencies: ['Creator.Dep.1'],
      mode: 'fallback',
      viaMeta: true,
      scannedEntries: 0,
      skipped: []
    })
    expect(reader.reads).toEqual(['meta.json'])
  })

  it('fallback 在 meta 没有 dependencies 时退回 full', async () => {
    const reader = new MemoryEntryReader({
      'meta.json': '{"customOptions":{}}',
      'Custom/a.vap': '"Creator.Dep.2:/x"',
      'Custom/ignore.png': 'not text'
    })
    const result = await parseDependencyArchive(
      'C:\\VaM\\Creator.Self.1.var',
      'fallback',
      manifest([
        { path: 'meta.json', size: 10, crc: 0 },
        { path: 'Custom/a.vap', size: 10, crc: 0 },
        { path: 'Custom/ignore.png', size: 8, crc: 0 }
      ]),
      reader
    )

    expect(result).toMatchObject({
      dependencies: ['Creator.Dep.2'],
      mode: 'full',
      viaMeta: false,
      scannedEntries: 2
    })
    expect(reader.reads).toEqual(['meta.json', 'Custom/a.vap'])
  })

  it('full 汇总 meta 与文本条目，并显式返回读取失败', async () => {
    const reader = new MemoryEntryReader(
      {
        'meta.json': '{"dependencies":{"Creator.Meta.1":"/x"}}',
        'Custom/good.vaj': '"Creator.Good.2:/y"',
        'Custom/bad.json': 'ignored'
      },
      [],
      { 'Custom/bad.json': '读取失败' }
    )
    const result = await parseDependencyArchive(
      'C:\\VaM\\Creator.Self.1.var',
      'full',
      manifest([
        { path: 'meta.json', size: 10, crc: 0 },
        { path: 'Custom/good.vaj', size: 10, crc: 0 },
        { path: 'Custom/bad.json', size: 8, crc: 0 }
      ]),
      reader
    )

    expect(result.mode).toBe('full')
    expect(result.dependencies).toEqual(['Creator.Good.2', 'Creator.Meta.1'])
    expect(result.scannedEntries).toBe(3)
    expect(result.skipped).toEqual([{ path: 'Custom/bad.json', reason: '读取失败' }])
  })

  it('取消后不返回部分结果', async () => {
    const reader = new MemoryEntryReader({ 'meta.json': '{"dependencies":{}}' })
    const controller = new AbortController()
    controller.abort()

    await expect(
      parseDependencyArchive(
        'C:\\VaM\\Creator.Self.1.var',
        'full',
        manifest([{ path: 'meta.json', size: 10, crc: 0 }]),
        reader,
        controller.signal
      )
    ).rejects.toThrow(/取消/)
  })

  it('独立预设文本在 fallback/full 下合并两种抽取规则', () => {
    const result = parseDependencyText(
      '{"dependencies":{"Creator.Meta.1":"/x"},"atom":"Creator.Atom.2:/y"}',
      'fallback'
    )

    expect(result).toMatchObject({
      dependencies: ['Creator.Atom.2', 'Creator.Meta.1'],
      mode: 'fallback',
      viaMeta: false,
      scannedEntries: 1,
      skipped: []
    })
  })
})
