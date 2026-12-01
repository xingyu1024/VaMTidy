import {
  syncDependencies,
  syncPackageLibrary,
  type DependencySyncProgress,
  type LibraryScanLog,
  type LibrarySyncProgress,
  type LibrarySyncSummary
} from './repositories'

/**
 * 库索引同步的单一入口。
 *
 * 1.2.2 在启动时跑 `startInitialPackageSync()`，并由 `backgroundTasks` 在状态条
 * 显示「正在扫描 x/y」。本仓同样在启动时同步，并用「同库根只跑一次」避免启动
 * 同步与进入 VAR 页撞在一起重复解析。
 */

type ProgressHandler = (progress: LibrarySyncProgress) => void

/** 批次边界暂停闸门：暂停后 wait() 挂起，恢复/取消时统一放行。 */
interface PauseGate {
  wait: () => Promise<void>
  pause: () => void
  resume: () => void
  isPaused: () => boolean
}

interface InFlightSync {
  pending: Promise<LibrarySyncSummary>
  listeners: Set<ProgressHandler>
  /** 取消这一轮同步（状态条的「取消」按钮，alignment-plan B1）。 */
  cancel: () => void
  pause: () => void
  resume: () => void
  isPaused: () => boolean
}

function createPauseGate(): PauseGate {
  let paused = false
  const waiters = new Set<() => void>()
  const release = (): void => {
    for (const resolve of waiters) resolve()
    waiters.clear()
  }
  return {
    wait: async () => {
      while (paused) {
        await new Promise<void>((resolve) => waiters.add(resolve))
      }
    },
    pause: () => {
      paused = true
    },
    resume: () => {
      paused = false
      release()
    },
    isPaused: () => paused
  }
}

const inFlight = new Map<string, InFlightSync>()

/**
 * 同步指定库根；相同库根的并发调用共享同一个 Promise。
 *
 * `onProgress` 挂到已有任务上——不重复解析，但每个调用方都能收到进度
 * （状态条与 VAR 页各要一份）。
 */
export function syncLibraryOnce(
  root: string,
  options: { force?: boolean; onLog?: (entry: LibraryScanLog) => void } = {},
  onProgress?: ProgressHandler
): Promise<LibrarySyncSummary> {
  const existing = inFlight.get(root)
  if (existing && !options.force) {
    if (onProgress) existing.listeners.add(onProgress)
    return existing.pending
  }
  const listeners = new Set<ProgressHandler>()
  if (onProgress) listeners.add(onProgress)
  let lastNotify = 0
  const notify = (progress: LibrarySyncProgress): void => {
    // mtime 阶段会逐文件回调；节流到 250ms，避免每包一次 IDB count 查询
    const now = Date.now()
    if (now - lastNotify < 250 && progress.done < progress.total) return
    lastNotify = now
    for (const listener of listeners) listener(progress)
  }
  // 每次同步持有一个 controller：取消时 abort，`syncPackageLibrary` 在批次边界
  // 检查 signal，已完成的部分保留在库里（与 1.2.2 的「取消后保留已扫描部分」一致）。
  const controller = new AbortController()
  const gate = createPauseGate()
  const pending = syncPackageLibrary(
    root,
    { ...options, signal: controller.signal, pause: gate.wait },
    notify
  ).finally(() => {
    if (inFlight.get(root)?.pending === pending) inFlight.delete(root)
  })
  inFlight.set(root, {
    pending,
    listeners,
    pause: gate.pause,
    resume: gate.resume,
    isPaused: gate.isPaused,
    cancel: () => {
      // 暂停中的循环必须被放行，否则 abort 后 wait() 永远不返回
      gate.resume()
      controller.abort()
    }
  })
  return pending
}

/** 当前是否还有库根在同步（状态条据此显示进度）。 */
export function isLibrarySyncing(): boolean {
  return inFlight.size > 0
}

/**
 * 取消指定库根正在跑的同步（状态条的「取消」按钮）。
 *
 * @returns 是否真的取消了一轮（没有在跑的同步时为 false）
 */
export function cancelLibrarySync(root: string): boolean {
  const entry = inFlight.get(root)
  if (!entry) return false
  entry.cancel()
  return true
}

/** 是否有可取消的同步。 */
export function canCancelLibrarySync(root: string): boolean {
  return inFlight.has(root)
}

/** 暂停指定库根的扫描；在批次边界生效。 */
export function pauseLibrarySync(root: string): boolean {
  const entry = inFlight.get(root)
  if (!entry) return false
  entry.pause()
  return true
}

/** 恢复指定库根的扫描。 */
export function resumeLibrarySync(root: string): boolean {
  const entry = inFlight.get(root)
  if (!entry) return false
  entry.resume()
  return true
}

export function isLibrarySyncPaused(root: string): boolean {
  return inFlight.get(root)?.isPaused() ?? false
}

// ── 第二阶段：依赖补齐（性能计划 P2） ──────────────────────────────

let dependencySync: {
  root: string
  pending: Promise<number>
  gate: PauseGate
} | null = null

/**
 * 在后台补齐当前库根的依赖计数。
 *
 * 与第一阶段分开跑：依赖要走主进程的解析会话，串行且比 `var.parse` 慢；
 * 放进首屏路径会让 `Database: N` 晚几分钟才涨满。失败静默——依赖只是
 * `dependenciesCount`，不该让列表不可用。
 */
export function syncDependenciesInBackground(
  root: string,
  onProgress?: (progress: DependencySyncProgress) => void
): Promise<number> {
  if (dependencySync?.root === root) {
    return dependencySync.pending
  }
  const gate = createPauseGate()
  const pending = syncDependencies(root, { pause: gate.wait }, onProgress)
    .catch((error: unknown) => {
      console.error('[library-sync] 依赖补齐失败', error)
      return 0
    })
    .finally(() => {
      if (dependencySync?.pending === pending) dependencySync = null
    })
  dependencySync = { root, pending, gate }
  return pending
}

export function pauseDependencySync(root: string): boolean {
  if (dependencySync?.root !== root) return false
  dependencySync.gate.pause()
  return true
}

export function resumeDependencySync(root: string): boolean {
  if (dependencySync?.root !== root) return false
  dependencySync.gate.resume()
  return true
}

export function isDependencySyncPaused(root: string): boolean {
  return dependencySync?.root === root ? dependencySync.gate.isPaused() : false
}
