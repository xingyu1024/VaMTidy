import { describe, expect, it, vi } from 'vitest'
import type { DepParseResult } from '@vamtidy/contracts'
import { DependencySessionService } from '../../main/services/deps/session'

const result: DepParseResult = {
  dependencies: [],
  mode: 'fallback',
  viaMeta: false,
  scannedEntries: 0,
  skipped: []
}

function setup(options: { maxSessions?: number; maxPaths?: number; ttlMs?: number } = {}) {
  let now = 0
  let id = 0
  const parser = { parse: vi.fn(async () => result) }
  const sessions = new DependencySessionService(parser, {
    ...options,
    now: () => now,
    idFactory: () => `session-${++id}`
  })
  return { sessions, parser, advance: (ms: number) => (now += ms) }
}

describe('依赖解析会话', () => {
  it('begin 去重路径，get 只允许访问本次集合', async () => {
    const { sessions, parser } = setup()
    const begun = await sessions.begin(['a.var', 'a.var', 'b.var'])

    expect(begun).toEqual({ sessionId: 'session-1', total: 2, mode: 'fallback' })
    await expect(sessions.get(begun.sessionId, 'a.var')).resolves.toEqual(result)
    expect(parser.parse).toHaveBeenCalledWith('a.var', 'fallback', undefined)
    await expect(sessions.get(begun.sessionId, 'other.var')).rejects.toThrow()
    await expect(sessions.end(begun.sessionId)).resolves.toEqual({ ok: true })
  })

  it('限制单会话路径数与活跃会话数', async () => {
    const { sessions } = setup({ maxSessions: 2, maxPaths: 2 })
    await sessions.begin(['a.var'])
    await sessions.begin(['b.var'])
    await expect(sessions.begin(['c.var'])).rejects.toThrow()
    await expect(sessions.begin(['x.var', 'y.var', 'z.var'])).rejects.toThrow()
  })

  it('空转超时后回收旧会话', async () => {
    const { sessions, advance } = setup({ ttlMs: 1000 })
    const old = await sessions.begin(['a.var'])
    advance(1001)
    const fresh = await sessions.begin(['b.var'])

    await expect(sessions.get(old.sessionId, 'a.var')).rejects.toThrow()
    await expect(sessions.get(fresh.sessionId, 'b.var')).resolves.toEqual(result)
  })
})
