import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  syncPackageLibrary: vi.fn(),
  syncDependencies: vi.fn()
}))

vi.mock('../../renderer/src/db/repositories', () => ({
  syncPackageLibrary: mocks.syncPackageLibrary,
  syncDependencies: mocks.syncDependencies
}))

import {
  cancelLibrarySync,
  isDependencySyncPaused,
  isLibrarySyncPaused,
  pauseDependencySync,
  pauseLibrarySync,
  resumeDependencySync,
  resumeLibrarySync,
  syncDependenciesInBackground,
  syncLibraryOnce
} from '../../renderer/src/db/library-sync'

const summary = {
  total: 1,
  added: 1,
  updated: 0,
  removed: 0,
  failed: 0,
  skipped: 0
}

/** 暂停闸门：暂停后批次边界挂起，恢复/取消后放行。 */
describe('library sync pause gate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('暂停扫描后 gate 挂起，恢复后放行', async () => {
    let gate: (() => Promise<void>) | undefined
    let resolveSync!: (value: typeof summary) => void
    mocks.syncPackageLibrary.mockImplementation(
      (
        _root: string,
        options: { pause?: () => Promise<void> }
      ): Promise<typeof summary> => {
        gate = options.pause
        return new Promise((resolve) => (resolveSync = resolve))
      }
    )

    const pending = syncLibraryOnce('C:/VaM/pause-resume')
    expect(gate).toBeDefined()
    expect(pauseLibrarySync('C:/VaM/pause-resume')).toBe(true)
    expect(isLibrarySyncPaused('C:/VaM/pause-resume')).toBe(true)

    let passed = false
    const waiting = gate!().then(() => {
      passed = true
    })
    await Promise.resolve()
    expect(passed).toBe(false)

    expect(resumeLibrarySync('C:/VaM/pause-resume')).toBe(true)
    await waiting
    expect(passed).toBe(true)
    expect(isLibrarySyncPaused('C:/VaM/pause-resume')).toBe(false)

    resolveSync(summary)
    await pending
  })

  it('暂停中取消会放行闸门，避免 abort 后永久挂起', async () => {
    let gate: (() => Promise<void>) | undefined
    let resolveSync!: (value: typeof summary) => void
    mocks.syncPackageLibrary.mockImplementation(
      (
        _root: string,
        options: { pause?: () => Promise<void> }
      ): Promise<typeof summary> => {
        gate = options.pause
        return new Promise((resolve) => (resolveSync = resolve))
      }
    )

    const pending = syncLibraryOnce('C:/VaM/pause-cancel')
    expect(pauseLibrarySync('C:/VaM/pause-cancel')).toBe(true)
    const waiting = gate!()

    expect(cancelLibrarySync('C:/VaM/pause-cancel')).toBe(true)
    await waiting
    expect(isLibrarySyncPaused('C:/VaM/pause-cancel')).toBe(false)

    resolveSync(summary)
    await pending
  })

  it('依赖补齐也支持暂停/恢复', async () => {
    let gate: (() => Promise<void>) | undefined
    let resolveDeps!: (value: number) => void
    mocks.syncDependencies.mockImplementation(
      (
        _root: string,
        options: { pause?: () => Promise<void> }
      ): Promise<number> => {
        gate = options.pause
        return new Promise((resolve) => (resolveDeps = resolve))
      }
    )

    const pending = syncDependenciesInBackground('C:/VaM/deps-pause')
    expect(gate).toBeDefined()
    expect(pauseDependencySync('C:/VaM/deps-pause')).toBe(true)
    expect(isDependencySyncPaused('C:/VaM/deps-pause')).toBe(true)

    let passed = false
    const waiting = gate!().then(() => {
      passed = true
    })
    await Promise.resolve()
    expect(passed).toBe(false)

    expect(resumeDependencySync('C:/VaM/deps-pause')).toBe(true)
    await waiting
    expect(passed).toBe(true)

    resolveDeps(1)
    await pending
    expect(isDependencySyncPaused('C:/VaM/deps-pause')).toBe(false)
  })
})
