import { createReadStream, createWriteStream } from 'node:fs'
import { access, rename, rm, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join, normalize } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { AppError, ERROR_CODE, TRASH_MISSING_ERROR } from '@vamtidy/contracts'

/**
 * 文件复制 / 移动 —— 无 electron 依赖，可单测。
 *
 * 三条约束：
 *   1. **可中断**：复制走流式 pipeline + AbortSignal，4 GB 的 VAR 也能中途停下。
 *      `fsPromises.copyFile` 不接受 signal，一旦开始就必须跑完，所以这里不用它。
 *   2. **跨卷可移动**：`rename` 在两个盘符之间必然 `EXDEV`，必须回退成
 *      「复制 + 删源」，否则双盘用户点「移动」100% 失败。
 *   3. **失败不留半成品**：复制中断或出错时删除目标，避免库目录出现
 *      大小正确性无法判断的残片。
 */

const CHUNK = 1024 * 1024

export interface TransferDeps {
  rename: typeof rename
  unlink: typeof unlink
}

const defaultDeps: TransferDeps = { rename, unlink }

function aborted(): AppError {
  return new AppError(ERROR_CODE.aborted, '操作已取消')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw aborted()
}

/** 可中断的整文件复制；失败或取消时清理目标。 */
export async function copyFileAbortable(
  from: string,
  to: string,
  signal?: AbortSignal
): Promise<void> {
  throwIfAborted(signal)
  try {
    await pipeline(
      createReadStream(from, { signal, highWaterMark: CHUNK }),
      createWriteStream(to, { signal }),
      ...(signal ? [{ signal }] : [])
    )
  } catch (error) {
    await rm(to, { force: true }).catch(() => undefined)
    if (signal?.aborted) throw aborted()
    throw error
  }
}

/**
 * 移动：优先 `rename`（同卷瞬时完成）；`EXDEV` 时回退「复制 + 删源」。
 *
 * 只对 EXDEV 回退。EPERM/EACCES 通常意味着文件被 VaM 或杀软占用，
 * 此时「先复制再删源」会悄悄留下两份或被安全软件打断，不如直接报错。
 */
export async function moveFileAbortable(
  from: string,
  to: string,
  signal?: AbortSignal,
  deps: TransferDeps = defaultDeps
): Promise<void> {
  throwIfAborted(signal)
  try {
    await deps.rename(from, to)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV') throw error
  }
  throwIfAborted(signal)
  await copyFileAbortable(from, to, signal)
  // 复制成功后才删源；删源失败不回滚目标，但要让调用方知道。
  await deps.unlink(from)
}

/**
 * 删除文件。`ENOENT` 返回 false（不存在 ≠ 已删除），
 * 否则清理工具会把「本来就没有」统计成「已删掉」。
 */
export async function removeFileIfExists(target: string): Promise<boolean> {
  try {
    await rm(target, { force: false })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** 确保目标文件的父目录存在（`copyFile`/流写入都不建目录）。 */
export async function ensureParentDir(target: string): Promise<void> {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(dirname(target), { recursive: true })
}

/** 供上层做 mtime 覆盖判断。 */
export async function shouldOverwrite(target: string, sourceMtime: number): Promise<boolean> {
  try {
    const s = await stat(target)
    return sourceMtime > s.mtimeMs
  } catch {
    return true
  }
}

/* ------------------------------------------------------------------ *
 * 回收站
 *
 * 对齐 1.2.2 `FsService.moveToTrash` / `moveFilesToTrash`：删除一律进
 * 系统回收站，可恢复。`trashItem` 由主进程注入（本模块零 electron 依赖），
 * 单测直接给假实现。
 * ------------------------------------------------------------------ */

export { TRASH_MISSING_ERROR }

export interface TrashDeps {
  /** `shell.trashItem`。 */
  trashItem: (target: string) => Promise<void>
  /** 存在性判断；默认 `access`。 */
  pathExists?: (target: string) => Promise<boolean>
}

export interface TrashItemResult {
  path: string
  success: boolean
  error?: string
}

export interface TrashBatchResult {
  success: boolean
  results: TrashItemResult[]
  successCount: number
  failureCount: number
}

async function defaultPathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/** 单个文件进回收站；不存在或失败返回 `false`，不抛错（原版语义）。 */
export async function trashFileResult(target: string, deps: TrashDeps): Promise<TrashItemResult> {
  // `shell.trashItem` 只认 Windows 反斜杠（Electron 35.7.5 实测：
  // 正斜杠或混合分隔符直接抛 `Failed to parse path`）。渲染层可能拼出
  // `C:\...\AddonPackages/_VaMTidy/categories.json`，这里统一 normalize，
  // 返回值也必须是同一路径，渲染层按它过滤列表。
  const path = normalize(target)
  const exists = deps.pathExists ?? defaultPathExists
  try {
    if (!(await exists(path))) return { path, success: false, error: TRASH_MISSING_ERROR }
    await deps.trashItem(path)
    return { path, success: true }
  } catch (error) {
    return {
      path,
      success: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/** 单个文件进回收站；成功 `true`。 */
export async function trashFile(target: string, deps: TrashDeps): Promise<boolean> {
  return (await trashFileResult(target, deps)).success
}

/**
 * 批量进回收站（顺序执行，保持原版逐项结果）。
 * `success` 表示**全部**成功，与 `moveFilesToTrash` 一致。
 */
export async function trashFiles(targets: string[], deps: TrashDeps): Promise<TrashBatchResult> {
  const results: TrashItemResult[] = []
  let successCount = 0
  let failureCount = 0
  for (const target of targets) {
    const result = await trashFileResult(target, deps)
    results.push(result)
    if (result.success) successCount += 1
    else failureCount += 1
  }
  return { success: failureCount === 0, results, successCount, failureCount }
}

/** 预设同名缩略图（`.jpg` / `.jpeg` / `.png`），只返回实际存在的。 */
export async function companionImagePaths(
  target: string,
  pathExists: (target: string) => Promise<boolean> = defaultPathExists
): Promise<string[]> {
  const stem = basename(target, extname(target))
  const dir = dirname(target)
  const found: string[] = []
  for (const ext of ['.jpg', '.jpeg', '.png']) {
    const candidate = join(dir, `${stem}${ext}`)
    if (await pathExists(candidate)) found.push(candidate)
  }
  return found
}

/**
 * 预设删除：主体 + 同名缩略图全部进回收站（1.2.2 `PresetService.deletePreset`）。
 * 主体不存在不算失败；任一缩略图失败则整体 `false`。
 */
export async function trashPresetFiles(target: string, deps: TrashDeps): Promise<boolean> {
  const exists = deps.pathExists ?? defaultPathExists
  let ok = true
  if (await exists(target)) ok = await trashFile(target, deps)
  for (const companion of await companionImagePaths(target, exists)) {
    if (!(await trashFile(companion, deps))) ok = false
  }
  return ok
}
