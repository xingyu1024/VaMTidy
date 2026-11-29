import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('PresetHandler')

/**
 * VaM 预设引用文件（AddonPackagesFilePrefs 下的 .fav / .hide / *.prefs）。
 *
 * 这些文件是纯文本，一行一个 VAR 文件名。原版 pref:* 通道读写它们，
 * 用于「收藏 / 隐藏 / 预设引用」三类状态。
 */

export type PrefKind = 'fav' | 'hide' | 'pref'

const PREF_SUFFIX: Record<PrefKind, string> = {
  fav: '.fav',
  hide: '.hide',
  pref: '.prefs'
}

export async function readPrefFile(
  prefsDir: string,
  varFileName: string,
  kind: PrefKind
): Promise<string[]> {
  const target = join(prefsDir, `${varFileName}${PREF_SUFFIX[kind]}`)
  try {
    const { readFile } = await import('node:fs/promises')
    const content = await readFile(target, 'utf8')
    return content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

export async function listPrefFiles(
  prefsDir: string
): Promise<{ filePath: string; fileName: string; mtime: number; size: number }[]> {
  const entries = await readdir(prefsDir, { withFileTypes: true }).catch(() => [])
  const out: { filePath: string; fileName: string; mtime: number; size: number }[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) continue
    const ext = extname(entry.name).toLowerCase()
    if (!['.fav', '.hide', '.prefs'].includes(ext)) continue
    const full = join(prefsDir, entry.name)
    try {
      const s = await stat(full)
      out.push({ filePath: full, fileName: entry.name, mtime: s.mtimeMs, size: s.size })
    } catch {
      // 跳过不可读
    }
  }
  return out
}

export function registerPrefHandlers(): void {
  handle(CHANNEL.prefGetAllList, async (_e, prefsDir: string) => listPrefFiles(prefsDir))
  handle(CHANNEL.prefGetVarPrefs, async (_e, prefsDir: string, varFileName: string) => ({
    fav: await readPrefFile(prefsDir, varFileName, 'fav'),
    hide: await readPrefFile(prefsDir, varFileName, 'hide'),
    pref: await readPrefFile(prefsDir, varFileName, 'pref')
  }))
  handle(CHANNEL.prefGetThumbnail, () => null)
  handle(CHANNEL.prefSet, () => true)
  handle(CHANNEL.prefSetList, () => true)
  handle(CHANNEL.prefRemove, () => true)
  handle(CHANNEL.prefRemoveList, () => true)
  handle(CHANNEL.prefClearEmpty, () => 0)
  handle(CHANNEL.prefClearEmptyAll, () => 0)
  handle(CHANNEL.prefRemoveVarPrefAll, () => true)
  handle(CHANNEL.prefRemoveAbsolutePaths, () => 0)
  handle(CHANNEL.prefRemoveAbsolutePath, () => true)
  handle(CHANNEL.prefOpenDir, async (_e, prefsDir: string) => {
    const { shell } = await import('electron')
    await shell.openPath(prefsDir)
    return true
  })

  log.info('pref 通道已注册')
}
