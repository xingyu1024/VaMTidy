import { readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { extname, join } from 'node:path'
import type { DirDetailEntry } from '@vamtidy/contracts'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { getActiveGameRoot, getGameRoots } from '../store'
import { isCommonFolderPathAllowed } from '../services/start/common-folders'
import { assertInsideAny } from '../util/path-guard'
import { createLogger } from '../log'

const log = createLogger('CommonHandler')

/** 只读文件系统能力。写操作（copy/move/delete）在后续轮次按域实现。 */
export function registerFsReadHandlers(): void {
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
      for (const entry of entries) {
        const full = join(current, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (allowed.size === 0 || allowed.has(extname(entry.name).toLowerCase())) {
          out.push(full)
        }
      }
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
      for (const entry of entries) {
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
      }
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
    await shell.openPath(p)
    return true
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
