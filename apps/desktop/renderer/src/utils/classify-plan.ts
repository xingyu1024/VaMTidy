import {
  collectSignals,
  planClassification,
  type ClassifyInput,
  type ClassifyLayout,
  type ClassifyPlan
} from '@vamtidy/vam-formats'
import { api } from '../api'
import type { PackageRecord } from '../db/repositories'
import { mapConcurrent } from './concurrency'

/**
 * K-3：只读生成 AddonPackages 分类方案。
 *
 * 不新增 IPC 通道（设计 §6 只新增 `classify.apply`）：条目路径走既有
 * `var.getContent`，主进程的清单缓存会避免重复读中央目录。
 * 信号按 `filePath + size + mtime` 缓存在渲染层，所以切换布局/阈值只需重算
 * 纯函数，不必重新扫 4,000 个包。
 */

interface CachedSignals {
  size: number
  mtime: number
  signals: ReturnType<typeof collectSignals>
  unreadable: boolean
}

const signalCache = new Map<string, CachedSignals>()

export interface ClassifyScanProgress {
  done: number
  total: number
  current: string
}

export interface CollectClassifyOptions {
  concurrency?: number
  signal?: AbortSignal
  onProgress?: (progress: ClassifyScanProgress) => void
}

/** 读取库内每个包的中央目录并计数信号；单包失败标记 unreadable，不中断整批。 */
export async function collectClassifyInputs(
  packages: readonly PackageRecord[],
  options: CollectClassifyOptions = {}
): Promise<ClassifyInput[]> {
  const total = packages.length
  let done = 0
  let lastNotify = 0
  const notify = (current: string): void => {
    done++
    const now = Date.now()
    if (now - lastNotify < 100 && done < total) return
    lastNotify = now
    options.onProgress?.({ done, total, current })
  }

  return mapConcurrent(packages, options.concurrency ?? 8, async (pkg) => {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const cached = signalCache.get(pkg.filePath)
    if (cached && cached.size === pkg.size && cached.mtime === pkg.mtime) {
      notify(pkg.fileName)
      return {
        filePath: pkg.filePath,
        sizeBytes: pkg.size,
        signals: cached.signals,
        unreadable: cached.unreadable
      }
    }

    try {
      const entries = (await api.var.content(pkg.filePath)) as { path: string }[]
      const paths = entries.map((entry) => entry.path)
      const signals = collectSignals(paths)
      signalCache.set(pkg.filePath, {
        size: pkg.size,
        mtime: pkg.mtime,
        signals,
        unreadable: false
      })
      notify(pkg.fileName)
      return { filePath: pkg.filePath, sizeBytes: pkg.size, signals }
    } catch {
      const signals = collectSignals([])
      signalCache.set(pkg.filePath, { size: pkg.size, mtime: pkg.mtime, signals, unreadable: true })
      notify(pkg.fileName)
      return { filePath: pkg.filePath, sizeBytes: pkg.size, signals, unreadable: true }
    }
  })
}

/** 纯重算：布局/阈值切换时调用，不碰磁盘。 */
export function buildClassifyPlan(
  inputs: readonly ClassifyInput[],
  addonRoot: string,
  layout: ClassifyLayout,
  minConfidence: number
): ClassifyPlan {
  return planClassification(inputs, { addonRoot, layout, minConfidence })
}
