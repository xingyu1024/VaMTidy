import { describe, expect, it, vi } from 'vitest'
import type { VarManifest } from '@vamtidy/vam-formats'
import { ERROR_CODE } from '@vamtidy/contracts'
import { VarDiffService } from '../../main/services/diff'

/**
 * VAR 差异服务（capability-design.md §3.3/§3.4）：
 * - 单组：校验 .var → 取两侧清单 → 纯函数 diff → 汇总形状。
 * - 批量：非空且 ≤500 组；组间并发 3；单组失败返回 { error } 占位；
 *   进度回调按完成序递增；AbortSignal 取消不产生部分结果。
 */

function manifest(filePath: string, entries: VarManifest['entries'], fileSize = 100): VarManifest {
  return { filePath, fileSize, fileMtimeMs: 0, entries, builtAt: 0 }
}

function source(map: Record<string, VarManifest>): {
  get: (path: string) => Promise<VarManifest>
  calls: string[]
} {
  const calls: string[] = []
  return {
    calls,
    get: async (path: string) => {
      calls.push(path)
      const found = map[path]
      if (!found) throw new Error(`文件不存在：${path}`)
      return found
    }
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const A = 'C:/lib/Acme.Package.1.var'
const B = 'C:/lib/Acme.Package.2.var'

describe('VarDiffService 单组对比', () => {
  it('汇总形状与原版一致：total/fileSize/明细/summary', async () => {
    const service = new VarDiffService(
      source({
        [A]: manifest(
          A,
          [
            { path: 'same.json', size: 5, crc: 5 },
            { path: 'gone.json', size: 1, crc: 1 }
          ],
          1000
        ),
        [B]: manifest(
          B,
          [
            { path: 'same.json', size: 5, crc: 5 },
            { path: 'fresh.json', size: 3, crc: 3 }
          ],
          2000
        )
      })
    )
    const result = await service.diff(A, B)
    expect(result.totalA).toBe(2)
    expect(result.totalB).toBe(2)
    expect(result.fileSizeA).toBe(1000)
    expect(result.fileSizeB).toBe(2000)
    expect(result.unchanged).toBe(1)
    expect(result.added.map((x) => x.path)).toEqual(['fresh.json'])
    expect(result.removed.map((x) => x.path)).toEqual(['gone.json'])
    expect(result.modified).toEqual([])
    expect(result.summary).toEqual({
      addedCount: 1,
      removedCount: 1,
      modifiedCount: 0,
      unchangedCount: 1
    })
  })

  it('任一侧不是 .var 时抛 invalid_argument（与原版文案一致）', async () => {
    const service = new VarDiffService(source({}))
    await expect(service.diff(A, 'C:/lib/x.json')).rejects.toMatchObject({
      code: ERROR_CODE.invalidArgument,
      message: '仅支持对比 .var 文件'
    })
    await expect(service.diff('C:/lib/x.txt', B)).rejects.toMatchObject({
      code: ERROR_CODE.invalidArgument
    })
    await expect(service.diff(undefined as unknown as string, B)).rejects.toMatchObject({
      code: ERROR_CODE.invalidArgument
    })
  })

  it('.var 后缀大小写不敏感', async () => {
    const upper = 'C:/lib/Acme.Package.3.VAR'
    const service = new VarDiffService(
      source({ [A]: manifest(A, []), [upper]: manifest(upper, []) })
    )
    const result = await service.diff(A, upper)
    expect(result.summary.unchangedCount).toBe(0)
  })

  it('已取消的信号直接抛 aborted', async () => {
    const service = new VarDiffService(source({}))
    const controller = new AbortController()
    controller.abort()
    await expect(service.diff(A, B, controller.signal)).rejects.toMatchObject({
      code: ERROR_CODE.aborted
    })
  })
})

describe('VarDiffService 批量对比', () => {
  it('空列表与超过 500 组抛 invalid_argument（与原版文案一致）', async () => {
    const service = new VarDiffService(source({}))
    await expect(service.diffBatch([])).rejects.toMatchObject({
      code: ERROR_CODE.invalidArgument,
      message: '批量对比列表为空'
    })
    const pairs = Array.from({ length: 501 }, () => [A, B] as [string, string])
    await expect(service.diffBatch(pairs)).rejects.toMatchObject({
      code: ERROR_CODE.invalidArgument,
      message: '单次批量对比组数过多'
    })
  })

  it('单组失败返回 { error } 占位，其余组正常且顺序保持', async () => {
    const service = new VarDiffService(
      source({
        [A]: manifest(A, [{ path: 'a.json', size: 1, crc: 1 }]),
        [B]: manifest(B, [{ path: 'a.json', size: 1, crc: 1 }])
      })
    )
    const results = await service.diffBatch([
      [A, B],
      [A, 'C:/lib/missing.var'],
      [B, A]
    ])
    expect(results).toHaveLength(3)
    expect(results[0]).toMatchObject({ summary: { unchangedCount: 1 } })
    expect(results[1]).toMatchObject({ error: expect.stringContaining('missing.var') })
    expect(results[2]).toMatchObject({ summary: { unchangedCount: 1 } })
  })

  it('非法组形状按单组错误占位，不拖垮整批', async () => {
    const service = new VarDiffService(source({ [A]: manifest(A, []), [B]: manifest(B, []) }))
    const results = await service.diffBatch([
      [A, B],
      null as unknown as [string, string],
      [A] as unknown as [string, string]
    ])
    expect(results[0]).toMatchObject({ totalA: 0 })
    expect(results[1]).toHaveProperty('error')
    expect(results[2]).toHaveProperty('error')
  })

  it('组间并发不超过 3，且确实并行', async () => {
    const gate = deferred()
    let active = 0
    let maxActive = 0
    let started = 0
    const base = manifest(A, [])
    const service = new VarDiffService({
      get: async () => {
        started += 1
        active += 1
        maxActive = Math.max(maxActive, active)
        await gate.promise
        active -= 1
        return base
      }
    })
    const pairs = Array.from({ length: 4 }, () => [A, B] as [string, string])
    const pending = service.diffBatch(pairs)
    // 3 组 × 每组 2 侧清单 = 6 个并发读取
    await vi.waitFor(() => expect(started).toBe(6))
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toBe(6)
    gate.resolve()
    const results = await pending
    expect(results).toHaveLength(4)
    expect(maxActive).toBe(6)
  })

  it('进度回调按完成序递增到总数', async () => {
    const progress: [number, number][] = []
    const service = new VarDiffService(source({ [A]: manifest(A, []), [B]: manifest(B, []) }), {
      onProgress: (done, total) => progress.push([done, total])
    })
    await service.diffBatch([
      [A, B],
      [B, A],
      [A, A]
    ])
    expect(progress.map(([done]) => done)).toEqual([1, 2, 3])
    expect(progress.every(([, total]) => total === 3)).toBe(true)
  })

  it('取消后抛 aborted，不返回部分结果', async () => {
    const gate = deferred()
    const controller = new AbortController()
    const service = new VarDiffService({
      get: async () => {
        await gate.promise
        return manifest(A, [])
      }
    })
    const pending = service.diffBatch(
      [
        [A, B],
        [A, B],
        [A, B],
        [A, B]
      ],
      controller.signal
    )
    const assertion = expect(pending).rejects.toMatchObject({ code: ERROR_CODE.aborted })
    controller.abort()
    gate.resolve()
    await assertion
  })

  it('批量开始前已取消的信号直接抛 aborted', async () => {
    const service = new VarDiffService(source({}))
    const controller = new AbortController()
    controller.abort()
    await expect(service.diffBatch([[A, B]], controller.signal)).rejects.toMatchObject({
      code: ERROR_CODE.aborted
    })
  })
})
