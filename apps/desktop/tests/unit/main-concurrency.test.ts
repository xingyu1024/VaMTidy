import { describe, expect, it } from 'vitest'
import { forEachConcurrent } from '../../main/util/concurrency'

/**
 * 主进程的限并发遍历（性能计划 P9）。
 *
 * 两条消费方真正依赖的性质：**并发不超上限**（Windows 句柄敏感）与
 * **异常会向外抛**（目录读失败要能被上层判定，而不是静默少列）。
 */
describe('forEachConcurrent', () => {
  it('并发数不超过 limit', async () => {
    let active = 0
    let peak = 0
    const items = Array.from({ length: 30 }, (_, i) => i)

    await forEachConcurrent(items, 4, async () => {
      active += 1
      peak = Math.max(peak, active)
      // 只让出一次微任务，让多个 worker 真的重叠（不用真实计时器）
      await Promise.resolve()
      active -= 1
    })

    expect(peak).toBeLessThanOrEqual(4)
    expect(peak).toBeGreaterThan(1)
  })

  it('每个元素恰好处理一次', async () => {
    const seen: number[] = []
    const items = [5, 6, 7, 8, 9]
    await forEachConcurrent(items, 2, async (item) => {
      seen.push(item)
    })
    expect([...seen].sort((a, b) => a - b)).toEqual(items)
  })

  it('空输入不启动 worker', async () => {
    let calls = 0
    await forEachConcurrent([], 4, async () => {
      calls += 1
    })
    expect(calls).toBe(0)
  })

  it('limit 超过元素数时按元素数并发', async () => {
    let peak = 0
    let active = 0
    await forEachConcurrent(['a', 'b'], 100, async () => {
      active += 1
      peak = Math.max(peak, active)
      await Promise.resolve()
      active -= 1
    })
    expect(peak).toBe(2)
  })

  it('run 抛错会让整体拒绝（不静默吞掉）', async () => {
    await expect(
      forEachConcurrent([1, 2, 3], 2, async (item) => {
        if (item === 2) throw new Error('readdir failed')
      })
    ).rejects.toThrow('readdir failed')
  })
})
