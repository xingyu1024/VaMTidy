import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import { CHANNEL, type PrefKind, type ThumbnailResult } from '@vamtidy/contracts'
import { handle } from './router'
import { readVarThumbnail } from '../services/thumbnails/var-thumbnail'
import { getGameRoots } from '../store'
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

/**
 * 从 `.fav` / `.hide` / `.prefs` 的**绝对路径**反推所属 VAR，再读包内缩略图。
 *
 * 原版 `PrefService.getPrefThumbnail(prefsDir, prefPath, varPath)`：
 * 取 `.var` 的包名主干，算出引用文件相对 `AddonPackagesFilePrefs/<包名>` 的
 * 内部路径（去掉 `.fav`/`.hide` 后缀），再用「包 + 相对路径」定位包内图片
 * （把扩展名换成 `.jpg`）。本仓没有按内部路径取图的原版接口，改为：
 *
 * 1. 优先用调用方传入的 `varPath`；
 * 2. 未传时用 `.var` 主干在库根 `AddonPackages` 下找同名包；
 * 3. 都拿不到返回 `null`（UI 显示占位图）。
 *
 * 这是「收藏页缩略图列」的数据源（alignment-plan A3 遗留第 4 项）。
 */
export async function resolvePrefThumbnail(
  prefPath: string,
  varPath?: string
): Promise<ThumbnailResult | null> {
  const candidates: string[] = []
  if (varPath) candidates.push(varPath)
  const stem = basename(prefPath).replace(/\.(fav|hide|prefs)$/i, '')
  // 本仓把引用文件写成 `<包文件名>.var.fav`（扁平布局，见 pref.ts 头部说明），
  // 所以剥掉后缀后可能就是完整包名；原版的 `<uid>/<内部路径>.fav` 布局拿不到
  // 包名时由调用方传 `varPath`。
  const varName = /\.var$/i.test(stem) ? stem : `${stem}.var`
  const resolved = await findVarByName(varName)
  if (resolved) candidates.push(resolved)
  for (const candidate of candidates) {
    const thumb = await readVarThumbnail(candidate).catch(() => null)
    if (thumb) return thumb
  }
  return null
}

/** 按包文件名在已配置库根的 `AddonPackages` 下找绝对路径（短缓存）。 */
const varPathByName = new Map<string, { path: string | null; at: number }>()
const VAR_LOOKUP_TTL = 60_000

async function findVarByName(fileName: string): Promise<string | null> {
  const key = fileName.toLowerCase()
  const cached = varPathByName.get(key)
  if (cached && Date.now() - cached.at < VAR_LOOKUP_TTL) return cached.path
  let found: string | null = null
  for (const root of getGameRoots()) {
    const addonDir = join(root, 'AddonPackages')
    const stack = [addonDir]
    while (stack.length > 0 && !found) {
      const dir = stack.pop()!
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' })
      } catch {
        continue
      }
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          // 软链目录不递归（可能指向库外，遍历代价不可控）
          if (!['link-packages', 'link-folders', 'depend'].includes(entry.name.toLowerCase())) {
            stack.push(full)
          }
          continue
        }
        if (entry.name.toLowerCase() === key) {
          found = full
          break
        }
      }
    }
    if (found) break
  }
  varPathByName.set(key, { path: found, at: Date.now() })
  return found
}

/**
 * 删除引用文件后，自底向上清理空父目录（原版 `removeEmptyParentDirectories`）。
 *
 * 只清到 `AddonPackagesFilePrefs` 这一层为止：它是 VaM 的固定目录，删掉会
 * 让下次写入重新创建，也会让「打开目录」按钮失效。
 */
async function removeEmptyParents(filePath: string): Promise<void> {
  let dir = dirname(filePath)
  // 逐级向上，直到当前目录就是 AddonPackagesFilePrefs（再往上不动）
  for (;;) {
    const parts = dir.split(sep)
    const index = parts.findIndex((part) => part === 'AddonPackagesFilePrefs')
    if (index < 0 || index >= parts.length - 1) return
    try {
      const entries = await readdir(dir)
      if (entries.length > 0) return
      await rmdir(dir)
    } catch {
      return
    }
    dir = dirname(dir)
  }
}

export function registerPrefHandlers(): void {
  handle(CHANNEL.prefGetAllList, async (_e, prefsDir: string) => listPrefFiles(prefsDir))
  handle(CHANNEL.prefGetVarPrefs, async (_e, prefsDir: string, varFileName: string) => ({
    fav: await readPrefFile(prefsDir, varFileName, 'fav'),
    hide: await readPrefFile(prefsDir, varFileName, 'hide'),
    pref: await readPrefFile(prefsDir, varFileName, 'pref')
  }))
  handle(CHANNEL.prefGetThumbnail, async (_e, prefPath: string, varPath?: string) =>
    resolvePrefThumbnail(prefPath, varPath)
  )

  // 单条设置：`pref.set(prefsDir, varFileName, kind, on)`
  handle(
    CHANNEL.prefSet,
    async (_e, prefsDir: string, varFileName: string, kind: PrefKind, on: unknown) =>
      writePrefFile(prefsDir, varFileName, kind, on === true)
  )
  // 批量设置：同一 kind、同一 on 作用于多个 VAR
  handle(
    CHANNEL.prefSetList,
    async (_e, prefsDir: string, varFileNames: string[], kind: PrefKind, on: unknown) => {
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
    }
  )
  handle(CHANNEL.prefRemove, async (_e, prefsDir: string, varFileName: string, kind: PrefKind) =>
    writePrefFile(prefsDir, varFileName, kind, false)
  )
  handle(
    CHANNEL.prefRemoveList,
    async (_e, prefsDir: string, varFileNames: string[], kind: PrefKind) => {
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
    }
  )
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
  handle(CHANNEL.prefRemoveAbsolutePaths, async (_e, filePaths: string[]) => {
    let removed = 0
    for (const target of filePaths) {
      try {
        await rm(target, { force: true })
        await removeEmptyParents(target)
        removed += 1
      } catch (error) {
        log.warn('引用文件删除失败', { target, error: (error as Error).message })
      }
    }
    return removed
  })
  handle(CHANNEL.prefRemoveAbsolutePath, async (_e, filePath: string) => {
    await rm(filePath, { force: true })
    await removeEmptyParents(filePath)
    return true
  })
  handle(CHANNEL.prefOpenDir, async (_e, prefsDir: string) => {
    const { shell } = await import('electron')
    await shell.openPath(prefsDir)
    return true
  })

  log.info('pref 通道已注册')
}
