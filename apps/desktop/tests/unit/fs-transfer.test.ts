import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  copyFileAbortable,
  moveFileAbortable,
  removeFileIfExists,
  type TransferDeps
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
