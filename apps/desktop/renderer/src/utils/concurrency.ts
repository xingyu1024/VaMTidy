/**
 * 并发控制 —— 渲染层唯一的 `mapConcurrent` 实现。
 *
 * 背景（性能计划 P4）：这个函数此前在三个地方各写一份，语义还不一样——
 * `db/repositories.ts` 的版本无返回值、`PresetPage.vue` 的版本有返回值、
 * `library-scan.ts` 干脆内联了三个 `hashWorker` 并把并发数写死成 3。
 * 改一处不影响另一处，是典型的语义漂移温床。
 *
 * 这里保留**有返回值**的形态，无返回值的调用点用 `Promise<void[]>` 接收即可。
 *
 * 为什么放在 renderer 而不是 `packages/`：主进程有自己的调度需求（ZipPool
 * 句柄上限、依赖会话池），不该和 UI 侧的限并发共享同一套语义。
 */

/**
 * 以最多 `limit` 个并发执行 `mapper`，结果按输入顺序返回。
 *
 * `mapper` 抛错会让整个 `Promise.all` 立即拒绝（仍会有已发出的任务跑完）。
 * 需要「单个失败不影响其他」时，调用方自己 `try/catch` 后返回占位值。
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  if (items.length === 0) return results
  const workers = Math.max(1, Math.min(Math.floor(limit) || 1, items.length))
  let cursor = 0
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await mapper(items[index], index)
      }
    })
  )
  return results
}
