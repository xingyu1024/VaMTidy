import { describe, expect, it } from 'vitest'
import { DiffBatchSessions } from '../../main/services/diff/sessions'

/**
 * 批量差异取消登记表：取消只影响同一 sessionId；旧批次的 finish
 * 不能删掉复用同一 id 的新批次。
 */
describe('DiffBatchSessions', () => {
  it('无 sessionId 时返回空句柄，不登记也不可取消', () => {
    const sessions = new DiffBatchSessions()
    const handle = sessions.begin()
    expect(handle.signal).toBeUndefined()
    expect(sessions.size).toBe(0)
    handle.finish()
    expect(sessions.size).toBe(0)
  })

  it('取消按 sessionId 找到控制器并 abort；finish 后释放', () => {
    const sessions = new DiffBatchSessions()
    const handle = sessions.begin('batch-1')
    expect(handle.signal?.aborted).toBe(false)
    expect(sessions.size).toBe(1)

    expect(sessions.cancel('batch-1')).toBe(true)
    expect(handle.signal?.aborted).toBe(true)

    handle.finish()
    expect(sessions.size).toBe(0)
    expect(sessions.cancel('batch-1')).toBe(false)
  })

  it('同一 id 复用启动新批次时，旧 finish 不删除新控制器', () => {
    const sessions = new DiffBatchSessions()
    const first = sessions.begin('same')
    const second = sessions.begin('same')

    first.finish()
    expect(sessions.size).toBe(1)
    expect(sessions.cancel('same')).toBe(true)
    expect(second.signal?.aborted).toBe(true)
    expect(first.signal?.aborted).toBe(false)
  })
})
