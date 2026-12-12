import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import {
  TRASH_MISSING_ERROR,
  companionImagePaths,
  copyFileAbortable,
  moveFileAbortable,
  removeFileIfExists,
  trashFile,
  trashFiles,
  trashPresetFiles,
  type TransferDeps,
  type TrashDeps
} from '../../main/services/fs-transfer'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vamtidy-transfer-'))
  tempDirs.push(dir)
  return dir
}

describe('可中断复制', () => {
  it('复制完整内容', async () => {
    const dir = tempDir()
    const from = join(dir, 'a.var')
    const to = join(dir, 'b.var')
    writeFileSync(from, 'hello vam')
    await copyFileAbortable(from, to)
    expect(readFileSync(to, 'utf8')).toBe('hello vam')
  })

  it('已取消的 signal 不做任何 I/O，也不创建目标', async () => {
    const dir = tempDir()
    const from = join(dir, 'a.var')
    const to = join(dir, 'b.var')
    writeFileSync(from, 'x')
    const controller = new AbortController()
    controller.abort()

    await expect(copyFileAbortable(from, to, controller.signal)).rejects.toThrow(/取消/)
    expect(existsSync(to)).toBe(false)
  })

  it('源文件不存在时报错且不留下空目标', async () => {
    const dir = tempDir()
    const to = join(dir, 'b.var')
    await expect(copyFileAbortable(join(dir, 'missing.var'), to)).rejects.toThrow()
    expect(existsSync(to)).toBe(false)
  })
})

describe('移动与跨卷回退', () => {
  it('同卷走 rename，源消失', async () => {
    const dir = tempDir()
    const from = join(dir, 'a.var')
    const to = join(dir, 'b.var')
    writeFileSync(from, 'payload')
    await moveFileAbortable(from, to)
    expect(readFileSync(to, 'utf8')).toBe('payload')
    expect(existsSync(from)).toBe(false)
  })

  it('EXDEV 时回退为复制 + 删源', async () => {
    const dir = tempDir()
    const from = join(dir, 'a.var')
    const to = join(dir, 'b.var')
    writeFileSync(from, 'cross-volume')

    let unlinked = ''
    const deps: TransferDeps = {
      rename: async () => {
        const error = new Error('cross-device link') as NodeJS.ErrnoException
        error.code = 'EXDEV'
        throw error
      },
      unlink: async (target) => {
        unlinked = String(target)
        const { unlink } = await import('node:fs/promises')
        await unlink(target)
      }
    }

    await moveFileAbortable(from, to, undefined, deps)
    expect(readFileSync(to, 'utf8')).toBe('cross-volume')
    expect(unlinked).toBe(from)
    expect(existsSync(from)).toBe(false)
  })

  it('EPERM（文件被占用）不回退复制，直接抛错', async () => {
    const dir = tempDir()
    const from = join(dir, 'a.var')
    const to = join(dir, 'b.var')
    writeFileSync(from, 'locked')

    const deps: TransferDeps = {
      rename: async () => {
        const error = new Error('operation not permitted') as NodeJS.ErrnoException
        error.code = 'EPERM'
        throw error
      },
      unlink: async () => {
        throw new Error('不应调用 unlink')
      }
    }

    await expect(moveFileAbortable(from, to, undefined, deps)).rejects.toThrow(/not permitted/)
    expect(existsSync(to)).toBe(false)
    expect(existsSync(from)).toBe(true)
  })

  it('EXDEV 回退过程中取消，不留半成品也不删源', async () => {
    const dir = tempDir()
    const from = join(dir, 'a.var')
    const to = join(dir, 'b.var')
    writeFileSync(from, 'keep-me')

    const controller = new AbortController()
    const deps: TransferDeps = {
      rename: async () => {
        const error = new Error('cross-device link') as NodeJS.ErrnoException
        error.code = 'EXDEV'
        throw error
      },
      unlink: async () => {
        throw new Error('不应调用 unlink')
      }
    }
    controller.abort()

    await expect(moveFileAbortable(from, to, controller.signal, deps)).rejects.toThrow(/取消/)
    expect(existsSync(from)).toBe(true)
    expect(existsSync(to)).toBe(false)
  })
})

describe('删除语义', () => {
  it('存在则删除并返回 true', async () => {
    const dir = tempDir()
    const target = join(dir, 'a.var')
    writeFileSync(target, 'x')
    await expect(removeFileIfExists(target)).resolves.toBe(true)
    expect(existsSync(target)).toBe(false)
  })

  it('不存在返回 false，而不是谎报已删', async () => {
    const dir = tempDir()
    await expect(removeFileIfExists(join(dir, 'nope.var'))).resolves.toBe(false)
  })
})

/** 回收站假实现：`failures` 里的路径抛错，其余记录成功。 */
function trashDeps(existing: string[], failures: string[] = []) {
  const normalizedExisting = existing.map((target) => normalize(target))
  const normalizedFailures = failures.map((target) => normalize(target))
  const trashed: string[] = []
  const deps: TrashDeps = {
    pathExists: async (target) => normalizedExisting.includes(target),
    trashItem: async (target) => {
      if (normalizedFailures.includes(target)) throw new Error('回收站空间不足')
      trashed.push(target)
    }
  }
  return { deps, trashed }
}

describe('回收站删除', () => {
  it('存在的文件进回收站并返回 true', async () => {
    const { deps, trashed } = trashDeps(['C:/lib/a.var'])
    await expect(trashFile('C:/lib/a.var', deps)).resolves.toBe(true)
    expect(trashed).toEqual([normalize('C:/lib/a.var')])
  })

  it('正斜杠/混合分隔符先 normalize 再交给 shell.trashItem', async () => {
    const mixed = 'C:/lib/AddonPackages/_VaMTidy/categories.json'
    const { deps, trashed } = trashDeps([mixed])
    await expect(trashFile(mixed, deps)).resolves.toBe(true)
    expect(trashed).toEqual([normalize(mixed)])
    if (process.platform === 'win32') expect(trashed[0]).not.toContain('/')
  })

  it('不存在的文件返回 false，不调 trashItem', async () => {
    const { deps, trashed } = trashDeps([])
    await expect(trashFile('C:/lib/gone.var', deps)).resolves.toBe(false)
    expect(trashed).toEqual([])
  })

  it('trashItem 抛错时不向上抛，只返回 false', async () => {
    const { deps } = trashDeps(['C:/lib/locked.var'], ['C:/lib/locked.var'])
    await expect(trashFile('C:/lib/locked.var', deps)).resolves.toBe(false)
  })

  it('批量：部分成功时 success 为 false，逐项计数与错误齐全', async () => {
    const { deps, trashed } = trashDeps(
      ['C:/lib/a.var', 'C:/lib/b.var', 'C:/lib/c.var'],
      ['C:/lib/b.var']
    )
    const result = await trashFiles(
      ['C:/lib/a.var', 'C:/lib/b.var', 'C:/lib/missing.var', 'C:/lib/c.var'],
      deps
    )
    expect(result.success).toBe(false)
    expect(result.successCount).toBe(2)
    expect(result.failureCount).toBe(2)
    expect(result.results.map((item) => item.path)).toEqual([
      normalize('C:/lib/a.var'),
      normalize('C:/lib/b.var'),
      normalize('C:/lib/missing.var'),
      normalize('C:/lib/c.var')
    ])
    expect(result.results[1]).toMatchObject({ success: false, error: '回收站空间不足' })
    expect(result.results[2]).toMatchObject({ success: false, error: TRASH_MISSING_ERROR })
    expect(trashed).toEqual([normalize('C:/lib/a.var'), normalize('C:/lib/c.var')])
  })

  it('批量：全部成功时 success 为 true', async () => {
    const { deps } = trashDeps(['C:/lib/a.var', 'C:/lib/b.var'])
    const result = await trashFiles(['C:/lib/a.var', 'C:/lib/b.var'], deps)
    expect(result).toMatchObject({ success: true, successCount: 2, failureCount: 0 })
  })

  it('空批次视为成功（原版 failureCount === 0）', async () => {
    const { deps } = trashDeps([])
    const result = await trashFiles([], deps)
    expect(result).toMatchObject({ success: true, successCount: 0, failureCount: 0, results: [] })
  })
})

describe('预设回收站删除（含同名缩略图）', () => {
  const dir = join('C:', 'Saves')
  const preset = join(dir, 'a.vap')
  const jpg = join(dir, 'a.jpg')
  const png = join(dir, 'a.png')

  it('只收集实际存在的 .jpg/.jpeg/.png', async () => {
    const existing = [jpg, png, join(dir, 'a.webp')]
    const found = await companionImagePaths(preset, async (target) => existing.includes(target))
    expect(found).toEqual([jpg, png])
  })

  it('主体与缩略图一起进回收站', async () => {
    const existing = [preset, jpg, png]
    const { deps, trashed } = trashDeps(existing)
    await expect(trashPresetFiles(preset, deps)).resolves.toBe(true)
    expect(trashed).toEqual(existing)
  })

  it('缩略图失败时整体 false，但主体已经进回收站', async () => {
    const existing = [preset, jpg]
    const { deps, trashed } = trashDeps(existing, [jpg])
    await expect(trashPresetFiles(preset, deps)).resolves.toBe(false)
    expect(trashed).toEqual([preset])
  })

  it('主体已不存在不算失败，缩略图仍会被清理', async () => {
    const existing = [jpg]
    const { deps, trashed } = trashDeps(existing)
    await expect(trashPresetFiles(preset, deps)).resolves.toBe(true)
    expect(trashed).toEqual([jpg])
  })
})
