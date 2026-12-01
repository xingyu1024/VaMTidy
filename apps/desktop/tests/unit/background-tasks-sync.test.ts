import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const mocks = vi.hoisted(() => ({
  syncLibraryOnce: vi.fn(),
  syncDependenciesInBackground: vi.fn(),
  cancelLibrarySync: vi.fn(() => true),
  canCancelLibrarySync: vi.fn(() => false),
  pauseLibrarySync: vi.fn(() => true),
  resumeLibrarySync: vi.fn(() => true),
  pauseDependencySync: vi.fn(() => true),
  resumeDependencySync: vi.fn(() => true),
  countPackages: vi.fn(async () => 0)
}))

vi.mock('../../renderer/src/db/library-sync', () => ({
  syncLibraryOnce: mocks.syncLibraryOnce,
  syncDependenciesInBackground: mocks.syncDependenciesInBackground,
  cancelLibrarySync: mocks.cancelLibrarySync,
  canCancelLibrarySync: mocks.canCancelLibrarySync,
  pauseLibrarySync: mocks.pauseLibrarySync,
  resumeLibrarySync: mocks.resumeLibrarySync,
  pauseDependencySync: mocks.pauseDependencySync,
  resumeDependencySync: mocks.resumeDependencySync
}))

vi.mock('../../renderer/src/db/repositories', () => ({
  countPackages: mocks.countPackages
}))

import { useAppStore } from '../../renderer/src/stores/app'

const summary = {
  total: 2,
  added: 1,
  updated: 1,
  removed: 0,
  failed: 0,
  skipped: 0
}

/**
 * runLibrarySync / startLibrarySync 与状态条任务的接线：
 * 扫描中任务带进度，成功后移除，失败保留；依赖阶段复用同一个任务位。
 */
describe('library sync background task lifecycle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    mocks.countPackages.mockResolvedValue(0)
    mocks.canCancelLibrarySync.mockReturnValue(false)
    mocks.cancelLibrarySync.mockReturnValue(true)
    mocks.pauseLibrarySync.mockReturnValue(true)
    mocks.resumeLibrarySync.mockReturnValue(true)
    mocks.pauseDependencySync.mockReturnValue(true)
    mocks.resumeDependencySync.mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('扫描中把进度写进任务，成功后移除', async () => {
    const store = useAppStore()
    store.activeGameRoot = 'C:/VaM'
    let during: unknown
    mocks.syncLibraryOnce.mockImplementation(
      async (
        _root: string,
        _options: {
          force?: boolean
          onLog?: (entry: {
            status: 'success' | 'skip' | 'error'
            filename: string
            message: string
          }) => void
        },
        onProgress?: (progress: { done: number; total: number; current: string }) => void
      ) => {
        _options.onLog?.({ status: 'success', filename: 'a.var', message: '' })
        onProgress?.({ done: 1, total: 2, current: 'a.var' })
        during = store.backgroundTasks[0]
        return summary
      }
    )

    await store.runLibrarySync()

    expect(during).toMatchObject({
      id: 'package-sync',
      status: 'running',
      message: '正在扫描 1/2',
      progress: { current: 1, total: 2 }
    })
    expect(store.backgroundTasks).toEqual([])
    expect(store.lastLibrarySyncSummary).toEqual(summary)
    expect(store.scanLogs).toEqual([
      { status: 'success', filename: 'a.var', message: '' }
    ])
  })

  it('扫描阶段暂停/继续会调用 library-sync 并更新任务文案', async () => {
    const store = useAppStore()
    store.activeGameRoot = 'C:/VaM'
    mocks.syncLibraryOnce.mockImplementation(
      (
        _root: string,
        _options: { force?: boolean },
        onProgress?: (progress: { done: number; total: number; current: string }) => void
      ) => {
        onProgress?.({ done: 1, total: 2, current: 'a.var' })
        return new Promise((resolve) => setTimeout(() => resolve(summary), 50))
      }
    )

    const pending = store.runLibrarySync()
    store.pauseSync()

    expect(mocks.pauseLibrarySync).toHaveBeenCalledWith('C:/VaM')
    expect(store.syncState.paused).toBe(true)
    expect(store.backgroundTasks[0]?.message).toBe('扫描已暂停 1/2')

    store.resumeSync()
    expect(mocks.resumeLibrarySync).toHaveBeenCalledWith('C:/VaM')
    expect(store.syncState.paused).toBe(false)
    expect(store.backgroundTasks[0]?.message).toBe('正在扫描 1/2')

    await pending
  })

  it('依赖阶段暂停会走 pauseDependencySync', async () => {
    const store = useAppStore()
    store.activeGameRoot = 'C:/VaM'
    mocks.syncLibraryOnce.mockResolvedValue(summary)
    let resolveDeps!: (value: number) => void
    mocks.syncDependenciesInBackground.mockImplementation(
      async (
        _root: string,
        onProgress?: (progress: { done: number; total: number; current: string }) => void
      ) => {
        onProgress?.({ done: 1, total: 2, current: 'b.var' })
        return new Promise<number>((resolve) => (resolveDeps = resolve))
      }
    )

    const pending = store.startLibrarySync()
    await vi.waitFor(() => expect(store.syncState.phase).toBe('dependencies'))
    await vi.waitFor(() => expect(store.backgroundTasks[0]?.message).toBe('正在解析依赖 1/2'))

    store.pauseSync()
    expect(mocks.pauseDependencySync).toHaveBeenCalledWith('C:/VaM')
    expect(store.syncState.paused).toBe(true)
    expect(store.backgroundTasks[0]?.message).toBe('依赖解析已暂停 1/2')

    store.resumeSync()
    expect(mocks.resumeDependencySync).toHaveBeenCalledWith('C:/VaM')
    expect(store.syncState.paused).toBe(false)

    resolveDeps(0)
    await pending
  })

  it('旧批次收尾不会删掉新批次的状态条任务', async () => {
    const store = useAppStore()
    store.activeGameRoot = 'C:/VaM'
    let resolveFirst!: (value: typeof summary) => void
    let resolveSecond!: (value: typeof summary) => void
    mocks.syncLibraryOnce
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)))

    const first = store.runLibrarySync()
    const second = store.runLibrarySync()
    resolveFirst(summary)
    await first
    expect(store.backgroundTasks).toHaveLength(1)

    resolveSecond(summary)
    await second
    expect(store.backgroundTasks).toEqual([])
  })

  it('扫描失败时把任务标红并保留，异常继续抛给调用页', async () => {
    const store = useAppStore()
    store.activeGameRoot = 'C:/VaM'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.syncLibraryOnce.mockRejectedValue(new Error('boom'))

    await expect(store.runLibrarySync()).rejects.toThrow('boom')

    expect(store.backgroundTasks).toHaveLength(1)
    expect(store.backgroundTasks[0]).toMatchObject({
      id: 'package-sync',
      status: 'error',
      message: '索引同步失败'
    })
    expect(store.lastLibrarySyncSummary).toBeNull()
  })

  it('startLibrarySync 在扫描后复用任务位展示依赖进度，结束时移除', async () => {
    const store = useAppStore()
    store.activeGameRoot = 'C:/VaM'
    mocks.syncLibraryOnce.mockResolvedValue(summary)
    mocks.syncDependenciesInBackground.mockImplementation(
      async (
        _root: string,
        onProgress?: (progress: { done: number; total: number; current: string }) => void
      ) => {
        onProgress?.({ done: 2, total: 3, current: 'b.var' })
        expect(store.backgroundTasks[0]).toMatchObject({
          status: 'running',
          message: '正在解析依赖 2/3'
        })
        return 0
      }
    )

    await store.startLibrarySync()

    expect(store.backgroundTasks).toEqual([])
    expect(store.syncState.phase).toBe('idle')
  })
})
