/**
 * 主进程的受限并发遍历工具。
 *
 * 与渲染层的 `renderer/src/utils/concurrency.ts` 刻意**分开**：主进程有句柄
 * 上限、ZipPool 槽位、依赖会话池等自己的调度约束，不该和 UI 侧共享同一套语义
 * （性能计划 P4 的原则）。这里只提供 `forEachConcurrent`，因为主进程的遍历
 * 天然「无返回值、只累计副作用」。
 */

/**
 * 以最多 `limit` 个并发执行 `run`。
 *
 * 用游标 + N 个 worker 而不是 `Promise.all(items.map(...))`：后者在大目录下
 * 会一次性发起几百个 `readdir`，Windows 的句柄与 IO 队列都吃不消。
 */
export async function forEachConcurrent<T>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) return
  const workers = Math.max(1, Math.min(Math.floor(limit) || 1, items.length))
  let cursor = 0
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        await run(items[index], index)
      }
    })
  )
}
