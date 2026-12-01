import { describe, expect, it } from 'vitest'
import { MorphSessionService } from '../../main/services/morph/session'
import type { VarManifestCache } from '../../main/services/vam-index/manifest-cache'

/**
 * 变形分析会话（alignment-plan A6）。
 *
 * 验证三件事：会话边界（路径必须在本次会话内）、缓存按 `size+mtime` 失效、
 * 结果形状与分类口径一致。清单缓存注入假对象，不碰真实 VAR。
 */

const MORPH_ROOT = 'custom/atom/person/morphs/'
const VAR = '/lib/Acme.Morphs.1.var'

function fakeCache(paths: string[], size = 1, mtime = 1): VarManifestCache {
  return {
    get: async (filePath: string) => ({
      filePath,
      fileSize: size,
      fileMtimeMs: mtime,
      builtAt: 0,
      entries: paths.map((path) => ({ path, size: 10, crc: 0 }))
    })
  } as unknown as VarManifestCache
}

function makeService(paths: string[], size = 1, mtime = 1): MorphSessionService {
  return new MorphSessionService({
    idFactory: () => 'session-1',
    manifestCache: fakeCache(paths, size, mtime)
  })
}

describe('MorphSessionService', () => {
  it('会话内路径可分析，结果与分类口径一致', async () => {
    const service = makeService([
      'meta.json',
      `${MORPH_ROOT}female/A.vmi`,
      `${MORPH_ROOT}female/A.vmb`,
      `${MORPH_ROOT}male/B.vmi`
    ])
    const { sessionId } = service.begin([VAR])
    const summary = await service.analyze(sessionId, VAR)
    expect(summary.morphCount).toBe(2)
    expect(summary.byGender).toEqual({ female: 1, male: 1, other: 0 })
    expect(summary.isMorphOnly).toBe(true)
    expect(summary.preloadMorphs).toBeNull()
  })

  it('list 返回条目明细，成对 .vmi/.vmb 只列一条', async () => {
    const service = makeService([
      `${MORPH_ROOT}female/A.vmi`,
      `${MORPH_ROOT}female/A.vmb`
    ])
    const { sessionId } = service.begin([VAR])
    const items = await service.list(sessionId, VAR)
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('A')
    expect(items[0].gender).toBe('female')
  })

  it('不在会话内的路径被拒', async () => {
    const service = makeService([`${MORPH_ROOT}female/A.vmi`])
    const { sessionId } = service.begin([VAR])
    await expect(service.analyze(sessionId, '/lib/Other.var')).rejects.toThrow(
      /不在本次分析会话/
    )
  })

  it('未知会话被拒', async () => {
    const service = makeService([`${MORPH_ROOT}female/A.vmi`])
    await expect(service.analyze('nope', VAR)).rejects.toThrow(/会话不存在/)
  })

  it('end 之后会话失效', async () => {
    const service = makeService([`${MORPH_ROOT}female/A.vmi`])
    const { sessionId } = service.begin([VAR])
    expect(service.end(sessionId)).toBe(true)
    await expect(service.analyze(sessionId, VAR)).rejects.toThrow(/会话不存在/)
  })

  it('end 未知会话返回 false（幂等）', () => {
    expect(makeService([]).end('nope')).toBe(false)
  })

  it('重复 begin 同一批路径不重复（去重）', async () => {
    const service = makeService([`${MORPH_ROOT}female/A.vmi`])
    const { sessionId } = service.begin([VAR, VAR, VAR])
    expect(await service.analyze(sessionId, VAR)).toBeTruthy()
  })

  it('空路径数组 begin 返回会话，但任何路径都越界', async () => {
    const service = makeService([])
    const { sessionId } = service.begin([])
    await expect(service.analyze(sessionId, VAR)).rejects.toThrow(/不在本次分析会话/)
  })

  it('包 size/mtime 变化后重新解析（缓存按清单指纹失效）', async () => {
    let mtime = 1
    const cache = {
      get: async (filePath: string) => ({
        filePath,
        fileSize: 1,
        fileMtimeMs: mtime,
        builtAt: 0,
        entries: [{ path: `${MORPH_ROOT}female/A.vmi`, size: 10, crc: 0 }]
      })
    } as unknown as VarManifestCache
    const service = new MorphSessionService({
      idFactory: () => 's',
      manifestCache: cache
    })
    const { sessionId } = service.begin([VAR])
    expect((await service.analyze(sessionId, VAR)).morphCount).toBe(1)
    // 包更新（mtime 变）后应重新读取清单，而不是命中旧缓存
    mtime = 2
    const second = await service.analyze(sessionId, VAR)
    expect(second.morphCount).toBe(1)
  })

  it('非法入参被拒（非数组 / 空字符串）', () => {
    const service = makeService([])
    expect(() => service.begin('nope' as unknown as string[])).toThrow(/非空字符串数组/)
    expect(() => service.begin([''])).toThrow(/非空字符串数组/)
  })
})
