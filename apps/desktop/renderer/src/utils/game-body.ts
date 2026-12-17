import { api } from '../api'
import { deleteGameDirectory, loadGameDirectories, saveGameDirectory } from '../db/repositories'
import type { GameDirectoryRow } from '../db/schema'
import { useAppStore } from '../stores/app'
import { useStartStore } from '../stores/start'
import { joinRoot, sameWindowsPath } from './path'

/**
 * 游戏本体的增删改（1.2.2 `GameDirectoryService` 的等价实现）。
 *
 * 两个界面共用这一份：开始页「管理游戏本体」表格、游戏本体页卡片与
 * 「添加/编辑游戏本体」弹窗。原版也是同一个弹窗组件（`GameManage` 里
 * 标题按 `mode` 切「添加信息 / 编辑信息」，游戏本体页复用同一组件，
 * 只是标题写死「添加 / 编辑游戏本体」）。
 *
 * 原版行为要点（asar 实测 `GameManage-CPD-vBkR.js` / `index-DqfKyRGC.js`）：
 * - `gamePath` 由选中的 `VaM.exe` 反推；`addonPath = gamePath\AddonPackages`。
 * - 保存前按**目录**判重（同目录不同启动文件只录一次）。
 * - 保存后触发 `init-game` 事件 + 初始包同步；本仓对应 `gameRoots` 重算与库同步。
 */

export type GameBodySaveError =
  { kind: 'name' } | { kind: 'path' } | { kind: 'duplicate' } | { kind: 'failed'; message: string }

export interface SaveGameBodyOptions {
  /** 正在编辑的行；为 `undefined` 表示新增。 */
  row?: GameDirectoryRow
  name: string
  exePath: string
  /** 判重用的现有行（可含正在编辑的行本身）。 */
  rows: readonly GameDirectoryRow[]
}

export function gamePathOf(exePath: string): string {
  const normalized = exePath.replace(/\//g, '\\').replace(/\\+$/, '')
  const index = normalized.lastIndexOf('\\')
  return index > 0 ? normalized.slice(0, index) : normalized
}

/** 「添加/编辑游戏本体」弹窗的标题与确认文案（原版两个界面都用这四个键）。 */
export function newRowId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `game-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 写入一条游戏本体，并把库根、常用文件夹、索引同步到它。
 *
 * 返回 `null` 表示成功；否则给出失败原因（调用方负责本地化文案）。
 * 校验顺序与原版一致：名称 → 路径 → 目录判重 → 落库。
 */
export async function saveGameBody(
  options: SaveGameBodyOptions
): Promise<GameBodySaveError | null> {
  const appStore = useAppStore()
  const startStore = useStartStore()

  const name = options.name.trim()
  if (!name) return { kind: 'name' }
  const exe = options.exePath.trim()
  if (!exe) return { kind: 'path' }

  const gamePath = gamePathOf(exe)
  // 页面打开瞬间 rows 可能还没从库/主进程同步回来：判重同时看三处来源——
  // 主进程已加载的 gameRoots（启动即有）、页面传入列表、落库记录。
  // 编辑本行且路径未变时不算重复。
  const ownPath = options.row ? gamePathOf(options.row.vamPath) : null
  const conflict =
    (ownPath === null || !sameWindowsPath(ownPath, gamePath)) &&
    appStore.gameRoots.some((root) => sameWindowsPath(root, gamePath))
  const stored = await loadGameDirectories().catch(() => [])
  const existingRows = [...(options.rows ?? []), ...stored]
  const duplicate =
    conflict ||
    existingRows.some(
      (row) => row.id !== options.row?.id && sameWindowsPath(row.gamePath, gamePath)
    )
  if (duplicate) return { kind: 'duplicate' }

  try {
    const [valid, ntfs] = await Promise.all([
      api.fs.exists(gamePath).catch(() => false),
      api.system.checkNtfs(gamePath).catch(() => false)
    ])
    const patch = {
      name,
      gamePath,
      vamPath: exe,
      addonPath: joinRoot(gamePath, 'AddonPackages'),
      isValid: valid === true,
      isNTFS: ntfs === true
    }

    if (!options.row) {
      await saveGameDirectory({ id: newRowId(), isTransfer: false, ...patch })
      await appStore.addGameRoot(gamePath)
      await startStore.quickCreateCommonFolders(gamePath).catch(() => undefined)
      return null
    }

    const row = options.row
    if (!sameWindowsPath(row.gamePath, gamePath)) {
      const oldRoot =
        appStore.gameRoots.find((item) => sameWindowsPath(item, row.gamePath)) ?? row.gamePath
      const wasActive = appStore.activeGameRoot
        ? sameWindowsPath(appStore.activeGameRoot, row.gamePath)
        : false
      await appStore.removeGameRoot(oldRoot)
      await appStore.addGameRoot(gamePath)
      if (wasActive) await appStore.setActiveRoot(gamePath)
    }
    await saveGameDirectory({ ...row, ...patch })
    return null
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 删除一条游戏本体：先删库根（主进程配置），再删表行。
 *
 * 原版 `GameDirectoryService.deleteById` 返回 `false` 时提示「已被删除」，
 * 本仓按库根匹配，等价于同一语义。
 */
export async function removeGameBody(row: GameDirectoryRow): Promise<boolean> {
  const appStore = useAppStore()
  try {
    const root =
      appStore.gameRoots.find((item) => sameWindowsPath(item, row.gamePath)) ?? row.gamePath
    await appStore.removeGameRoot(root)
    await deleteGameDirectory(row.gamePath)
    return true
  } catch {
    return false
  }
}
