import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VarManifest } from '@vamtidy/vam-formats'
import { MemoryEntryReader } from '../../../../packages/vam-formats/tests/helpers/memory-entry-reader'
import { DependencyParserService } from '../../main/services/deps/service'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempVar(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vamtidy-deps-service-'))
  tempDirs.push(dir)
  const file = join(dir, 'Creator.Self.1.var')
  writeFileSync(file, '')
  return file
}

function manifest(file: string): VarManifest {
  return {
    filePath: file,
    fileSize: 0,
    fileMtimeMs: 0,
    entries: [{ path: 'meta.json', size: 32, crc: 0 }],
    builtAt: 0
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('依赖解析服务并发与缓存', () => {
  it('同一文件的不同扫描模式串行执行', async () => {
    const file = tempVar()
    const gate = deferred()
    let started = 0
    let active = 0
    let maxActive = 0
    let acquisitions = 0
    const reader = new MemoryEntryReader({
      'meta.json': '{"dependencies":{"Creator.Dep.1":"/x"}}'
    })
    reader.readText = async (name, maxBytes) => {
      started += 1
      await gate.promise
      return MemoryEntryReader.prototype.readText.call(reader, name, maxBytes)
    }
    const service = new DependencyParserService(
      { get: async () => manifest(file) },
      {
        acquire: async () => {
          acquisitions += 1
          active += 1
          maxActive = Math.max(maxActive, active)
          return reader
        },
        release: () => {
          active -= 1
        }
      }
    )

    const first = service.parse(file, 'off')
    await vi.waitFor(() => expect(started).toBe(1))
    const second = service.parse(file, 'full')
    await Promise.resolve()
    await Promise.resolve()
    expect(acquisitions).toBe(1)

    gate.resolve()
    const [off, full] = await Promise.all([first, second])
    expect(off.dependencies).toEqual(['Creator.Dep.1'])
    expect(full.dependencies).toEqual(['Creator.Dep.1'])
    expect(maxActive).toBe(1)
  })

  it('相同文件与模式的并发请求共享一次解析', async () => {
    const file = tempVar()
    let acquisitions = 0
    const service = new DependencyParserService(
      { get: async () => manifest(file) },
      {
        acquire: async () => {
          acquisitions += 1
          return new MemoryEntryReader({ 'meta.json': '{"dependencies":{}}' })
        },
        release: () => undefined
      }
    )

    const [first, second] = await Promise.all([
      service.parse(file, 'fallback'),
      service.parse(file, 'fallback')
    ])
    expect(first).toBe(second)
    expect(acquisitions).toBe(1)
  })
})
