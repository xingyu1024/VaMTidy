import {
  AppError,
  ERROR_CODE,
  type VarDiffBatchItem,
  type VarDiffResult
} from '@vamtidy/contracts'
import { diffEntries, type VarManifest } from '@vamtidy/vam-formats'
import { getVamManifestCache } from '../vam-index'

/**
 * VAR 差异对比服务（capability-design.md §3）。
 *
 * 取数走 VAR 清单缓存（path/size/mtime 失效），不解压内容；
 * 纯集合运算在 vam-formats/diffEntries。批量组间并发默认 3，
 * 单组失败以 { error } 占位（含清单读取失败，D-21），
 * 进度按完成序回调，AbortSignal 取消不产生部分结果。
 */

export interface DiffManifestSource {
  get(filePath: string): Promise<VarManifest>
}

export interface VarDiffServiceOptions {
  concurrency?: number
  onProgress?: (done: number, total: number) => void
}

/** 与原版一致的单次批量上限。 */
export const MAX_DIFF_BATCH_PAIRS = 500

function abortedError(): AppError {
  return new AppError(ERROR_CODE.aborted, '差异对比已取消')
}

function assertVarPath(path: unknown): asserts path is string {
  if (typeof path !== 'string' || !path.toLowerCase().endsWith('.var')) {
    throw new AppError(ERROR_CODE.invalidArgument, '仅支持对比 .var 文件')
  }
}

export class VarDiffService {
  private readonly concurrency: number
  private readonly onProgress: ((done: number, total: number) => void) | undefined

  constructor(
    private readonly manifests: DiffManifestSource,
    options: VarDiffServiceOptions = {}
  ) {
    this.concurrency = Math.max(1, options.concurrency ?? 3)
    this.onProgress = options.onProgress
  }

  async diff(pathA: string, pathB: string, signal?: AbortSignal): Promise<VarDiffResult> {
    if (signal?.aborted) throw abortedError()
    assertVarPath(pathA)
    assertVarPath(pathB)
    const [sideA, sideB] = await Promise.all([
      this.manifests.get(pathA),
      this.manifests.get(pathB)
    ])
    if (signal?.aborted) throw abortedError()
    const diff = diffEntries(sideA.entries, sideB.entries)
    return {
      totalA: sideA.entries.length,
      totalB: sideB.entries.length,
      fileSizeA: sideA.fileSize,
      fileSizeB: sideB.fileSize,
      added: diff.added,
      removed: diff.removed,
      modified: diff.modified,
      unchanged: diff.unchanged,
      summary: {
        addedCount: diff.added.length,
        removedCount: diff.removed.length,
        modifiedCount: diff.modified.length,
        unchangedCount: diff.unchanged
      }
    }
  }

  async diffBatch(
    pairs: ReadonlyArray<readonly [string, string]>,
    signal?: AbortSignal
  ): Promise<VarDiffBatchItem[]> {
    if (signal?.aborted) throw abortedError()
    if (!Array.isArray(pairs) || pairs.length === 0) {
      throw new AppError(ERROR_CODE.invalidArgument, '批量对比列表为空')
    }
    if (pairs.length > MAX_DIFF_BATCH_PAIRS) {
      throw new AppError(ERROR_CODE.invalidArgument, '单次批量对比组数过多')
    }

    const results = new Array<VarDiffBatchItem>(pairs.length)
    let nextIndex = 0
    let done = 0

    const worker = async (): Promise<void> => {
      for (;;) {
        if (signal?.aborted) throw abortedError()
        const index = nextIndex
        nextIndex += 1
        if (index >= pairs.length) return
        const pair = pairs[index]
        try {
          if (!Array.isArray(pair) || pair.length !== 2) {
            throw new AppError(ERROR_CODE.invalidArgument, '对比组必须是两个路径')
          }
          results[index] = await this.diff(pair[0], pair[1], signal)
        } catch (error) {
          if (signal?.aborted) throw abortedError()
          results[index] = { error: error instanceof Error ? error.message : String(error) }
        }
        done += 1
        this.onProgress?.(done, pairs.length)
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, pairs.length) }, () => worker())
    )
    return results
  }
}

let service: VarDiffService | null = null

export function getVarDiffService(): VarDiffService {
  service ??= new VarDiffService(getVamManifestCache())
  return service
}

/** 批量对比按调用创建（进度回调属于单次调用，不进单例）。 */
export function createVarDiffBatchService(
  onProgress: (done: number, total: number) => void
): VarDiffService {
  return new VarDiffService(getVamManifestCache(), { onProgress })
}