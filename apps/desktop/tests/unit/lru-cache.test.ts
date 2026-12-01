import { describe, expect, it } from 'vitest'
import { LruCache } from '../../renderer/src/utils/lru-cache'

/**
 * 定长 LRU（性能计划 P3）。守三件事：**容量恒定**、**命中提升**、**淘汰回调**。
 * 缩略图缓存靠第一条兜住内存，靠第三条释放 objectURL。
 */
describe('LruCache', () => {
  it('超过容量时淘汰最旧的，size 恒等于 cap', () => {
    const cache = new LruCache<number, string>(3)
    cache.set(1, 'a')
    cache.set(2, 'b')
    cache.set(3, 'c')
    cache.set(4, 'd')

    expect(cache.size).toBe(3)
    expect(cache.has(1)).toBe(false)
    expect(cache.has(4)).toBe(true)
  })

  it('读取会把条目提升为最近使用，从而不被淘汰', () => {
    const cache = new LruCache<number, string>(2)
    cache.set(1, 'a')
    cache.set(2, 'b')
    cache.get(1) // 1 成为最近使用
    cache.set(3, 'c') // 应淘汰 2

    expect(cache.has(1)).toBe(true)
    expect(cache.has(2)).toBe(false)
  })

  it('写入已存在的键不会让 size 增长', () => {
    const cache = new LruCache<string, number>(2)
    cache.set('k', 1)
    cache.set('k', 2)

    expect(cache.size).toBe(1)
    expect(cache.get('k')).toBe(2)
  })

  it('淘汰与清空都会回调，便于释放资源', () => {
    const evicted: number[] = []
    const cache = new LruCache<number, string>(1, (key) => evicted.push(key))

    cache.set(1, 'a')
    cache.set(2, 'b') // 淘汰 1
    cache.clear() // 清掉 2

    expect(evicted).toEqual([1, 2])
    expect(cache.size).toBe(0)
  })

  it('容量非法时直接抛错，避免静默不设限', () => {
    expect(() => new LruCache<string, string>(0)).toThrow(RangeError)
    expect(() => new LruCache<string, string>(Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})
