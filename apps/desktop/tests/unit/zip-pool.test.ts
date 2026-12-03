import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { ZipPool } from '../../main/services/vam-index/zip-pool'

class FakeZip {
  closed = 0

  constructor(readonly file: string) {}

  async entries(): Promise<Record<string, never>> {
    return {}
  }

  async entryData(): Promise<Buffer> {
    return Buffer.alloc(0)
  }

  async close(): Promise<void> {
    this.closed += 1
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ZIP 句柄池', () => {
  it('同一路径共享句柄并按引用计数释放', async () => {
    const opened: FakeZip[] = []
    const pool = new ZipPool({
      openZip: async (file) => {
        const zip = new FakeZip(file)
        opened.push(zip)
        return zip
      }
    })

    const first = await pool.acquire('a.var')
    const second = await pool.acquire('a.var')
    expect(first).not.toBe(second)
    expect(opened).toHaveLength(1)

    pool.release(first)
    expect(opened[0].closed).toBe(0)
    pool.release(second)
    expect(opened[0].closed).toBe(0)
    await pool.closeAll()
    expect(opened[0].closed).toBe(1)
  })

  it.skipIf(process.platform !== 'win32')('Windows 下大小写不同的路径共享句柄', async () => {
    const opened: FakeZip[] = []
    const pool = new ZipPool({
      openZip: async (file) => {
        const zip = new FakeZip(file)
        opened.push(zip)
        return zip
      }
    })

    const first = await pool.acquire('C:\\VaM\\A.var')
    const second = await pool.acquire('c:\\vam\\a.VAR')
    expect(first).not.toBe(second)
    expect(opened).toHaveLength(1)

    pool.release(first)
    pool.release(second)
    await pool.closeAll()
    expect(opened[0].closed).toBe(1)
  })

  it('池满时排队，释放后立即服务等待者', async () => {
    const opened: string[] = []
    const pool = new ZipPool({
      maxHandles: 1,
      idleMs: 60_000,
      openZip: async (file) => {
        opened.push(file)
        return new FakeZip(file)
      }
    })

    const first = await pool.acquire('a.var')
    const pending = pool.acquire('b.var')
    await Promise.resolve()
    expect(opened).toEqual([resolve('a.var')])

    pool.release(first)
    const second = await pending
    expect(second).toBeDefined()
    expect(opened).toEqual([resolve('a.var'), resolve('b.var')])
    pool.release(second)
    await pool.closeAll()
  })

  /**
   * 回归：顺序访问超过 maxHandles 时不能等 idleMs 定时器。
   * 之前 30 句柄 / 30 s 的配置下，80 包串行解析在第 31、61 包各卡 30 s。
   */
  it('池满时立即回收空闲句柄，不等到 idleMs', async () => {
    vi.useFakeTimers()
    const opened: FakeZip[] = []
    const pool = new ZipPool({
      maxHandles: 2,
      idleMs: 60_000,
      openZip: async (file) => {
        const zip = new FakeZip(file)
        opened.push(zip)
        return zip
      }
    })

    for (const name of ['a.var', 'b.var', 'c.var']) {
      const reader = await pool.acquire(name)
      pool.release(reader)
    }

    await vi.advanceTimersByTimeAsync(0)
    expect(opened).toHaveLength(3)
    expect(opened[0].closed).toBe(1)
    expect(opened[1].closed).toBe(0)
    await pool.closeAll()
  })

  it('等待中的 acquire 可取消', async () => {
    const pool = new ZipPool({
      maxHandles: 1,
      idleMs: 60_000,
      openZip: async (file) => new FakeZip(file)
    })
    const first = await pool.acquire('a.var')
    const controller = new AbortController()
    const pending = pool.acquire('b.var', controller.signal)
    controller.abort()

    await expect(pending).rejects.toThrow(/取消/)
    pool.release(first)
    await pool.closeAll()
  })

  it('引用归零后延迟关闭', async () => {
    vi.useFakeTimers()
    const zip = new FakeZip('a.var')
    const pool = new ZipPool({ idleMs: 2000, openZip: async () => zip })

    const reader = await pool.acquire('a.var')
    pool.release(reader)
    await vi.advanceTimersByTimeAsync(1999)
    expect(zip.closed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(zip.closed).toBe(1)
  })
})
