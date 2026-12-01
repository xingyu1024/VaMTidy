import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { CHANNEL, type PrefKind } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('PresetHandler')

/**
 * VaM 预设引用文件（`AddonPackagesFilePrefs/` 下的 `.fav` / `.hide` / `.prefs`）。
 *
 * **语义以 VaM 实测为准**（反编译 `FileEntry.SetFavorite` / `SetHidden`）：
 * - `.fav` / `.hide` 是**空文件**，`File.Exists()` 即状态，**没有内容**；
 * - `.prefs` 是 JSON（`{"pluginsAlwaysEnabled":"true", ...}`），
 *   按包 uid + 内部路径命名。
 *
 * 回归（alignment-plan A3）：早前把这三类都当成「一行一个文件名」的文本列表，
 * 于是写入实现也无从下手（写了内容 VaM 也不认）。现在按真实语义往返。
 */

const PREF_SUFFIX: Record<PrefKind, string> = {
  fav: '.fav',
  hide: '.hide',
  pref: '.prefs'
}

/**
 * 读取一个引用文件。
 *
 * `.fav` / `.hide` 是标记文件：存在 → `['1']`（保持旧的「非空数组即有标记」
 * 消费语义），不存在 → `[]`。
 * `.prefs` 是 JSON，按键值对摊平返回，便于 UI 展示。
 */
export async function readPrefFile(
  prefsDir: string,
  varFileName: string,
  kind: PrefKind
): Promise<string[]> {
  const target = join(prefsDir, `${varFileName}${PREF_SUFFIX[kind]}`)
  try {
    const content = await readFile(target, 'utf8')
    if (kind === 'pref') {
      const parsed: unknown = JSON.parse(content)
      if (typeof parsed !== 'object' || parsed === null) return []
      return Object.entries(parsed as Record<string, unknown>).map(
        ([key, value]) => `${key}=${String(value)}`
      )
    }
    // 标记文件：是否出现在这行只取决于「文件存在」，内容恒为空
    return ['1']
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

/**
 * 写入 / 删除一个引用文件。
 *
 * 与 VaM 完全同语义：
 * - `on = true` → 确保文件存在（`.fav`/`.hide` 为空文件；`.prefs` 保留原内容
 *   或写 `{}`）；
 * - `on = false` → 删除文件。
 * 幂等：重复设置不产生变化，重复删除不报错。
 */
export async function writePrefFile(
  prefsDir: string,
  varFileName: string,
  kind: PrefKind,
  on: boolean
): Promise<boolean> {
  const target = join(prefsDir, `${varFileName}${PREF_SUFFIX[kind]}`)
  if (!on) {
    await rm(target, { force: true })
    return true
  }
  await mkdir(prefsDir, { recursive: true })
  if (kind === 'pref') {
    // 已存在就保留原 JSON，避免把用户已有配置清空
    try {
      await stat(target)
      return true
    } catch {
      await writeFile(target, '{}', 'utf8')
      return true
    }
  }
  await writeFile(target, '', 'utf8')
  return true
}

/** 清掉 `prefsDir` 下所有 0 字节的标记文件（1.2.2 的 `clear-empty`）。 */
async function clearEmptyFlags(prefsDir: string): Promise<number> {
  const entries = await readdir(prefsDir, { withFileTypes: true }).catch(() => [])
  let removed = 0
  for (const entry of entries) {
    if (entry.isDirectory()) continue
    const ext = extname(entry.name).toLowerCase()
    if (!['.fav', '.hide', '.prefs'].includes(ext)) continue
    const full = join(prefsDir, entry.name)
    try {
      const s = await stat(full)
      // 只清 `.fav`/`.hide`（本来就该是空文件）；`.prefs` 空文件是异常，也清
      if (s.size === 0) {
        await rm(full, { force: true })
        removed += 1
      }
    } catch {
      // 跳过
    }
  }
  return removed
}

export function registerPrefHandlers(): void {
  handle(CHANNEL.prefGetAllList, async (_e, prefsDir: string) => listPrefFiles(prefsDir))
  handle(CHANNEL.prefGetVarPrefs, async (_e, prefsDir: string, varFileName: string) => ({
    fav: await readPrefFile(prefsDir, varFileName, 'fav'),
    hide: await readPrefFile(prefsDir, varFileName, 'hide'),
    pref: await readPrefFile(prefsDir, varFileName, 'pref')
  }))
  handle(CHANNEL.prefGetThumbnail, () => null)

  // 单条设置：`pref.set(prefsDir, varFileName, kind, on)`
  handle(CHANNEL.prefSet, async (_e, prefsDir: string, varFileName: string, kind: PrefKind, on: unknown) =>
    writePrefFile(prefsDir, varFileName, kind, on === true)
  )
  // 批量设置：同一 kind、同一 on 作用于多个 VAR
  handle(CHANNEL.prefSetList, async (_e, prefsDir: string, varFileNames: string[], kind: PrefKind, on: unknown) => {
    let done = 0
    for (const name of varFileNames) {
      try {
        await writePrefFile(prefsDir, name, kind, on === true)
        done += 1
      } catch (error) {
        log.warn('引用文件写入失败', { name, kind, error: (error as Error).message })
      }
    }
    return done
  })
  handle(CHANNEL.prefRemove, async (_e, prefsDir: string, varFileName: string, kind: PrefKind) =>
    writePrefFile(prefsDir, varFileName, kind, false)
  )
  handle(CHANNEL.prefRemoveList, async (_e, prefsDir: string, varFileNames: string[], kind: PrefKind) => {
    let done = 0
    for (const name of varFileNames) {
      try {
        await writePrefFile(prefsDir, name, kind, false)
        done += 1
      } catch (error) {
        log.warn('引用文件删除失败', { name, kind, error: (error as Error).message })
      }
    }
    return done
  })
  handle(CHANNEL.prefClearEmpty, async (_e, prefsDir: string) => clearEmptyFlags(prefsDir))
  handle(CHANNEL.prefClearEmptyAll, async (_e, prefsDirs: string[]) => {
    let removed = 0
    for (const dir of prefsDirs) removed += await clearEmptyFlags(dir)
    return removed
  })
  // 删掉某个 VAR 的全部三类引用（收藏 / 隐藏 / 预设）
  handle(CHANNEL.prefRemoveVarPrefAll, async (_e, prefsDir: string, varFileName: string) => {
    for (const kind of ['fav', 'hide', 'pref'] as PrefKind[]) {
      await writePrefFile(prefsDir, varFileName, kind, false)
    }
    return true
  })
  handle(CHANNEL.prefRemoveAbsolutePaths, () => 0)
  handle(CHANNEL.prefRemoveAbsolutePath, () => true)
  handle(CHANNEL.prefOpenDir, async (_e, prefsDir: string) => {
    const { shell } = await import('electron')
    await shell.openPath(prefsDir)
    return true
  })

  log.info('pref 通道已注册')
}
