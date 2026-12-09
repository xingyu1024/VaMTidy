import { describe, expect, it, vi } from 'vitest'
import { applyClassifyMoves, type ClassifyApplyDeps } from '../../main/services/classify/apply'

function deps(overrides: Partial<ClassifyApplyDeps> = {}): ClassifyApplyDeps {
  return {
    exists: vi.fn(async () => false),
    ensureParent: vi.fn(async () => undefined),
    move: vi.fn(async () => undefined),
    ...overrides
  }
}

const A = {
  filePath: 'C:\\VaM\\AddonPackages\\a.var',
  to: 'C:\\VaM\\AddonPackages\\Clothing\\a.var'
}
const B = { filePath: 'C:\\VaM\\AddonPackages\\b.var', to: 'C:\\VaM\\AddonPackages\\Hair\\b.var' }

describe('分类执行（K-5）', () => {
  it('dryRun 只读探测，不移动也不建目录', async () => {
    const d = deps({
      exists: vi.fn(async (path: string) => path === A.filePath || path === B.filePath)
    })
    const result = await applyClassifyMoves([A, B], true, d)
    expect(result).toEqual({
      dryRun: true,
      total: 2,
      moved: 2,
      skipped: 0,
      failed: [],
      succeeded: [A, B]
    })
    expect(d.ensureParent).not.toHaveBeenCalled()
    expect(d.move).not.toHaveBeenCalled()
  })

  it('源缺失与目标已存在分别记 missing / conflict，绝不移除目标', async () => {
    const d = deps({
      exists: vi.fn(async (path: string) => path === A.filePath || path === A.to)
    })
    const result = await applyClassifyMoves([A, B], false, d)
    expect(result.moved).toBe(0)
    expect(result.failed).toEqual([
      { filePath: A.filePath, reason: 'conflict' },
      { filePath: B.filePath, reason: 'missing' }
    ])
    expect(d.move).not.toHaveBeenCalled()
  })

  it('真实执行先建父目录再移动，单个失败不影响其余', async () => {
    const d = deps({
      exists: vi.fn(async (path: string) => path === A.filePath || path === B.filePath),
      move: vi.fn(async (from: string) => {
        if (from === A.filePath) throw new Error('EBUSY')
      })
    })
    const result = await applyClassifyMoves([A, B], false, d)
    expect(result).toMatchObject({ moved: 1, skipped: 0, total: 2 })
    expect(result.failed).toEqual([{ filePath: A.filePath, reason: 'error', message: 'EBUSY' }])
    expect(d.ensureParent).toHaveBeenCalledWith(B.to)
    expect(d.move).toHaveBeenCalledWith(B.filePath, B.to)
  })

  it('多个源指向同一目标时只允许第一个，其余记 conflict', async () => {
    const d = deps({
      exists: vi.fn(async (path: string) => path === A.filePath || path === B.filePath)
    })
    const result = await applyClassifyMoves([A, { ...B, to: A.to }], true, d)
    expect(result.moved).toBe(1)
    expect(result.failed).toEqual([
      { filePath: B.filePath, reason: 'conflict', message: '多个源指向同一目标' }
    ])
  })

  it('源与目标相同直接跳过，不计失败', async () => {
    const d = deps()
    const result = await applyClassifyMoves([{ filePath: A.filePath, to: A.filePath }], false, d)
    expect(result).toMatchObject({ moved: 0, skipped: 1, failed: [] })
    expect(d.move).not.toHaveBeenCalled()
  })
})
