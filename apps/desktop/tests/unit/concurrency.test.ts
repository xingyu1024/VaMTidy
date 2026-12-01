import { describe, expect, it } from 'vitest'
import { mapConcurrent } from '../../renderer/src/utils/concurrency'

/**
 * `mapConcurrent` 是渲染层唯一的限并发实现（性能计划 P4 把三份合一）。
 * 这里只守两件消费方真正依赖的事：**顺序**与**并发上限**。
 */

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('mapConcurrent', () => {
  it('结果按输入顺序返回，与完成顺序无关', async () => {
    const gates = [deferred<string>(), deferred<string>(), deferred<string>()]
    const run = mapConcurrent([0, 1, 2], 3, (index) => gates[index].promise)

    // 刻意乱序完成
    gates[2].resolve('c')
    gates[0].resolve('a')
    gates[1].resolve('b')

    await expect(run).resolves.toEqual(['a', 'b', 'c'])
  })

  it('并发数不超过 limit', async () => {
    let active = 0
    let peak = 0
    const items = Array.from({ length: 20 }, (_, i) => i)

    await mapConcurrent(items, 4, async (item) => {
      active += 1
      peak = Math.max(peak, active)
      // 只让出一次微任务，确保多个 worker 真的重叠（不用真实计时器）
      await Promise.resolve()
      active -= 1
      return item
    })

    expect(peak).toBeLessThanOrEqual(4)
    expect(peak).toBeGreaterThan(1)
  })

  it('空输入直接返回空数组，不启动 worker', async () => {
    let calls = 0
    await expect(
      mapConcurrent([], 8, async () => {
        calls += 1
        return 0
      })
    ).resolves.toEqual([])
    expect(calls).toBe(0)
  })

  it('limit 大于元素数时按元素数并发', async () => {
    const items = ['a', 'b']
    const out = await mapConcurrent(items, 100, async (item) => item.toUpperCase())
    expect(out).toEqual(['A', 'B'])
  })

  it('mapper 抛错会让整体拒绝', async () => {
    await expect(
      mapConcurrent([1, 2, 3], 2, async (item) => {
        if (item === 2) throw new Error('boom')
        return item
      })
    ).rejects.toThrow('boom')
  })
})
