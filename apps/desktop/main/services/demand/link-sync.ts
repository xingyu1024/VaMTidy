import { mkdir, readdir, rm, stat, symlink } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { basename, join } from 'node:path'
import { isInside } from '../../util/path-guard'

/**
 * 按需启动的「本地同步」（1.2.2 `create-symlink` / `create-folder-symlink`）。
 *
 * 原版实测语义（asar 内 `demand` 页面与主进程 handler）：
 * - `AddonPackages/link-packages` 放选中包的文件软链；
 * - `AddonPackages/depend` 放依赖包软链（开启「依赖分目录」时），否则依赖
 *   与选中包一起进 `link-packages`；
 * - `AddonPackages/link-folders` 放文件夹软链；
 * - 每次同步先**整体删除**这三个目录再重建，避免上次残留；
 * - `AddonPackages` 里已有同名 `.var` 的包不再建链（避免重复加载）。
 *
 * 失败不抛异常：逐条收集 `{ linkPath, targetPath, code }`，由渲染层提示
 * 「N 个链接创建失败」并给出管理员/开发者模式建议（原版同样如此）。
 */

export const DEMAND_LINK_DIR = 'link-packages'
export const DEMAND_DEPEND_DIR = 'depend'
export const DEMAND_FOLDER_DIR = 'link-folders'

/** 同步时会被整体重建的三个目录名（小写比较）。 */
export const DEMAND_MANAGED_DIRS: readonly string[] = [
  DEMAND_LINK_DIR,
  DEMAND_DEPEND_DIR,
  DEMAND_FOLDER_DIR
]

export interface LinkFailure {
  linkPath: string
  targetPath: string
  code: string
  message: string
}

export interface DemandSyncInput {
  gameRoot: string
  /** 选中方案包含的 VAR 绝对路径 */
  varPaths: readonly string[]
  /** 依赖 VAR 绝对路径（splitDepend 关闭时并入 link-packages） */
  dependencyPaths: readonly string[]
  /** 文件夹绝对路径（`link-folders`） */
  folderPaths: readonly string[]
  /** true：依赖单独放 `depend/`；false：与选中包一起放 `link-packages/` */
  splitDepend: boolean
}

export interface DemandSyncResult {
  ok: boolean
  /** 成功建立的软链数（文件 + 目录） */
  linked: number
  /** 因 `AddonPackages` 已有同名包而跳过的文件数 */
  skipped: number
  failed: LinkFailure[]
}

function errorCode(error: unknown): { code: string; message: string } {
  const err = error as NodeJS.ErrnoException
  return { code: err?.code ?? 'UNKNOWN', message: err?.message ?? String(error) }
}

/** 列 `AddonPackages` 下已存在的 `.var` 文件名（小写），用于去重。 */
async function existingVarNames(addonDir: string): Promise<Set<string>> {
  const out = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent<string>[]
    try {
      entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (DEMAND_MANAGED_DIRS.includes(entry.name.toLowerCase())) continue
        await walk(full)
        continue
      }
      if (/\.var$/i.test(entry.name)) out.add(entry.name.toLowerCase())
    }
  }
  await walk(addonDir)
  return out
}

/** 删除并重建目标目录；失败时返回空目录可用状态。 */
async function resetDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
}

/**
 * 建一条文件软链；`EEXIST` 视为成功（幂等）。
 * 目标必须存在，否则 `ENOENT` 直接计入失败。
 */
async function linkFile(linkPath: string, targetPath: string): Promise<void> {
  try {
    await stat(targetPath)
  } catch (error) {
    const { code, message } = errorCode(error)
    throw Object.assign(new Error(message), { code })
  }
  try {
    await symlink(targetPath, linkPath, 'file')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
    throw error
  }
}

async function linkFolder(linkPath: string, targetPath: string): Promise<void> {
  const modes: ('junction' | 'dir')[] = ['junction', 'dir']
  let last: { code: string; message: string } = { code: 'UNKNOWN', message: '' }
  for (const mode of modes) {
    try {
      await symlink(targetPath, linkPath, mode)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
      last = errorCode(error)
    }
  }
  throw Object.assign(new Error(last.message), { code: last.code })
}

/** 同名包去重：目标文件名已存在于 `AddonPackages` 时跳过。 */
function dedupeByBasename(
  paths: readonly string[],
  existing: ReadonlySet<string>
): {
  kept: string[]
  skipped: number
} {
  const seen = new Set<string>()
  const kept: string[] = []
  let skipped = 0
  for (const path of paths) {
    const name = basename(path).toLowerCase()
    if (existing.has(name) || seen.has(name)) {
      skipped += 1
      continue
    }
    seen.add(name)
    kept.push(path)
  }
  return { kept, skipped }
}

/**
 * 执行一次按需启动本地同步。
 *
 * `gameRoot` 由调用方校验（必须是已配置库根），这里只做目录内操作；
 * 链接目标允许位于库根之外（依赖可能来自另一个库根），这是原版语义。
 */
export async function syncDemandLinks(input: DemandSyncInput): Promise<DemandSyncResult> {
  const addonDir = join(input.gameRoot, 'AddonPackages')
  if (!isInside(input.gameRoot, addonDir)) {
    return { ok: false, linked: 0, skipped: 0, failed: [] }
  }

  const linkDir = join(addonDir, DEMAND_LINK_DIR)
  const dependDir = join(addonDir, DEMAND_DEPEND_DIR)
  const folderDir = join(addonDir, DEMAND_FOLDER_DIR)

  await resetDir(linkDir)
  await resetDir(dependDir)
  await resetDir(folderDir)

  const existing = await existingVarNames(addonDir)
  const vars = dedupeByBasename(input.varPaths, existing)
  const deps = dedupeByBasename(input.dependencyPaths, existing)

  const failed: LinkFailure[] = []
  let linked = 0
  let skipped = vars.skipped + deps.skipped

  const linkInto = async (dir: string, paths: readonly string[]): Promise<void> => {
    for (const target of paths) {
      const linkPath = join(dir, basename(target))
      try {
        await linkFile(linkPath, target)
        linked += 1
      } catch (error) {
        const { code, message } = errorCode(error)
        failed.push({ linkPath, targetPath: target, code, message })
      }
    }
  }

  if (input.splitDepend) {
    await linkInto(linkDir, vars.kept)
    await linkInto(dependDir, deps.kept)
  } else {
    await linkInto(linkDir, [...vars.kept, ...deps.kept])
  }

  for (const target of input.folderPaths) {
    const linkPath = join(folderDir, basename(target))
    try {
      await linkFolder(linkPath, target)
      linked += 1
    } catch (error) {
      const { code, message } = errorCode(error)
      failed.push({ linkPath, targetPath: target, code, message })
    }
  }

  return { ok: failed.length === 0, linked, skipped, failed }
}

/**
 * 清空按需启动链接目录（原版每次同步都会重建，这里供「全部取消」后调用）。
 */
export async function clearDemandLinks(gameRoot: string): Promise<DemandSyncResult> {
  return syncDemandLinks({
    gameRoot,
    varPaths: [],
    dependencyPaths: [],
    folderPaths: [],
    splitDepend: true
  })
}
