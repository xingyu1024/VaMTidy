import { readFile, readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DirDetailEntry } from '@vamtidy/contracts'
import { AppError, CHANNEL, ERROR_CODE } from '@vamtidy/contracts'
import { handle } from './router'
import { getActiveGameRoot, getGameRoots } from '../store'
import { isCommonFolderPathAllowed } from '../services/start/common-folders'
import { assertInsideAny } from '../util/path-guard'
import { forEachConcurrent } from '../util/concurrency'
import { createLogger } from '../log'

const log = createLogger('CommonHandler')

/**
 * 目录遍历的并发上限。
 *
 * 回归（性能计划 P9）：两处 `walk()` 原本是 `for (const entry of entries) await walk(full)`，
 * 逐个子目录串行递归。实测真实库（585 个子目录 / 4,144 个 `.var`）串行 57–60 ms、
 * 并行 10 ms。Windows 上并发开句柄敏感，所以限到 8 而不是无脑 `Promise.all`。
 */
const WALK_CONCURRENCY = 8

/** 只读文件系统能力。写操作（copy/move/delete）在后续轮次按域实现。 */
export function registerFsReadHandlers(): void {
  /**
   * 读文本文件（UTF-8）。
   *
   * 只读、有大小上限：备份 JSON 可能被用户换成几 GB 的别的文件，
   * 一次性读进主进程内存会拖垮整个窗口。超过上限直接报错，让 UI 说清楚。
   */
  handle(CHANNEL.fsReadTextFile, async (_e, p: string, maxBytes = 8 * 1024 * 1024) => {
    try {
      const info = await stat(p)
      if (!info.isFile()) {
        throw new AppError(ERROR_CODE.badFormat, `不是文件：${basename(p)}`)
      }
      if (info.size > maxBytes) {
        throw new AppError(
          ERROR_CODE.badFormat,
          `文件过大（${Math.round(info.size / 1024)} KB）：${basename(p)}`,
          `上限 ${Math.round(maxBytes / 1024)} KB`
        )
      }
      return await readFile(p, 'utf8')
    } catch (error) {
      if (error instanceof AppError) throw error
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') throw new AppError(ERROR_CODE.notFound, `文件不存在：${basename(p)}`)
      if (code === 'EACCES' || code === 'EPERM') {
        throw new AppError(ERROR_CODE.permissionDenied, `无法读取：${basename(p)}`)
      }
      throw new AppError(ERROR_CODE.badFormat, `读取失败：${basename(p)}`)
    }
  })

  handle(CHANNEL.fsCheckPathExist, async (_e, p: string) => {
    try {
      await stat(p)
      return true
    } catch {
      return false
    }
  })

  handle(CHANNEL.fsCheckFilesExist, async (_e, paths: string[]) => {
    const results = await Promise.all(
      paths.map(async (p) => {
        try {
          await stat(p)
          return true
        } catch {
          return false
        }
      })
    )
    return results
  })

  handle(CHANNEL.fsGetFilesize, async (_e, p: string) => {
    const s = await stat(p)
    return s.size
  })

  handle(CHANNEL.fsGetFileMtime, async (_e, p: string) => {
    const s = await stat(p)
    return s.mtimeMs
  })

  handle(CHANNEL.fsReadDirDetail, async (_e, dir: string): Promise<DirDetailEntry[]> => {
    const entries = await readdir(dir, { withFileTypes: true })
    const out: DirDetailEntry[] = []
    for (const entry of entries) {
      const full = join(dir, entry.name)
      try {
        const s = await stat(full)
        out.push({
          name: entry.name,
          path: full,
          isDirectory: s.isDirectory(),
          size: s.size,
          mtime: s.mtimeMs,
          isSymlink: entry.isSymbolicLink(),
          isHidden: entry.name.startsWith('.'),
          isFavorite: false
        })
      } catch {
        // 断链软链等情况跳过，不中断整目录
      }
    }
    return out
  })

  handle(CHANNEL.fsGetAllFiles, async (_e, dir: string, extensions: string[]) => {
    const allowed = new Set(extensions.map((e) => e.toLowerCase()))
    const out: string[] = []
    async function walk(current: string): Promise<void> {
      const entries = await readdir(current, { withFileTypes: true })
      await forEachConcurrent(entries, WALK_CONCURRENCY, async (entry) => {
        const full = join(current, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (allowed.size === 0 || allowed.has(extname(entry.name).toLowerCase())) {
          out.push(full)
        }
      })
    }
    await walk(dir)
    return out
  })

  handle(CHANNEL.fsGetFileHash, async (_e, p: string, algorithm: 'sha256' | 'md5' = 'sha256') => {
    return new Promise<string>((resolve, reject) => {
      const hash = createHash(algorithm)
      const stream = createReadStream(p)
      stream.on('data', (chunk) => hash.update(chunk))
      stream.on('error', reject)
      stream.on('end', () => resolve(hash.digest('hex')))
    })
  })

  handle(CHANNEL.fsGetFolderSize, async (_e, dir: string) => {
    let total = 0
    async function walk(current: string): Promise<void> {
      const entries = await readdir(current, { withFileTypes: true })
      await forEachConcurrent(entries, WALK_CONCURRENCY, async (entry) => {
        const full = join(current, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else {
          try {
            total += (await stat(full)).size
          } catch {
            // 忽略不可读文件
          }
        }
      })
    }
    await walk(dir)
    return total
  })

  handle(CHANNEL.fsCheckFolderAccess, async (_e, dir: string) => {
    try {
      await readdir(dir)
      return { readable: true, writable: true }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      return { readable: false, writable: false, reason: code ?? 'unknown' }
    }
  })

  handle(CHANNEL.fsGetModifiedFiles, async (_e, dir: string, since: number) => {
    const out: { path: string; mtime: number }[] = []
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) continue
      try {
        const s = await stat(full)
        if (s.mtimeMs > since) out.push({ path: full, mtime: s.mtimeMs })
      } catch {
        // 跳过
      }
    }
    return out
  })

  handle(CHANNEL.pathOpenFolder, async (_e, p: string) => {
    const roots = getGameRoots()
    const activeRoot = getActiveGameRoot()
    if (!activeRoot || !isCommonFolderPathAllowed(roots, activeRoot, p)) {
      assertInsideAny(roots, p, '打开目录')
    }
    const { shell } = await import('electron')
    // `shell.openPath` 打不开时返回错误字符串（空串 = 成功）。
    // 原版把 false 当作「目录不存在」提示用户，这里保留同一语义。
    const error = await shell.openPath(p)
    return error === ''
  })

  handle(CHANNEL.pathOpenFile, async (_e, p: string) => {
    assertInsideAny(getGameRoots(), p, '打开文件')
    const { shell } = await import('electron')
    await shell.openPath(p)
    return true
  })

  handle(CHANNEL.pathOpenFileLocation, async (_e, p: string) => {
    assertInsideAny(getGameRoots(), p, '定位文件')
    const { shell } = await import('electron')
    shell.showItemInFolder(p)
    return true
  })

  log.info('fs 只读通道已注册')
}
