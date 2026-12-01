import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAppStore } from '../../renderer/src/stores/app'

/**
 * 状态条任务列表（1.2.2 的 `backgroundTasks`）。
 *
 * 关键语义：
 * - 同 id 原位更新，不新增行；
 * - 省略 status/progress 时保留旧值（进度回调只带 message 不会把状态打回 running）；
 * - timestamp 每次更新；
 * - 成功任务移除、失败任务保留。
 */
describe('appStore.backgroundTasks', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('同 id 更新时保留旧 progress/status，并刷新 timestamp', () => {
    const store = useAppStore()
    store.addOrUpdateBackgroundTask({
      id: 'package-sync',
      title: '库索引同步',
      message: '准备扫描…',
      status: 'running',
      progress: { current: 0, total: 10 }
    })
    vi.setSystemTime(new Date('2026-12-01T10:00:01Z'))
    store.addOrUpdateBackgroundTask({
      id: 'package-sync',
      title: '库索引同步',
      message: '正在扫描 3/10',
      status: 'running'
    })

    expect(store.backgroundTasks).toHaveLength(1)
    expect(store.backgroundTasks[0]).toMatchObject({
      message: '正在扫描 3/10',
      progress: { current: 0, total: 10 },
      status: 'running',
      timestamp: Date.parse('2026-12-01T10:00:01Z')
    })
  })

  it('updateBackgroundTask 只改指定字段；未知 id 静默忽略', () => {
    const store = useAppStore()
    store.addOrUpdateBackgroundTask({
      id: 'package-sync',
      title: '库索引同步',
      message: '准备扫描…',
      status: 'running'
    })
    store.updateBackgroundTask('missing', { message: '不会创建' })
    store.updateBackgroundTask('package-sync', { message: '正在扫描 1/2' })

    expect(store.backgroundTasks).toHaveLength(1)
    expect(store.backgroundTasks[0]).toMatchObject({
      title: '库索引同步',
      message: '正在扫描 1/2',
      status: 'running'
    })
  })

  it('详情弹窗开关可读写', () => {
    const store = useAppStore()
    expect(store.showScanDetailModal).toBe(false)
    store.setShowScanDetailModal(true)
    expect(store.showScanDetailModal).toBe(true)
  })

  it('remove 按 id 删除，clear 清空', () => {
    const store = useAppStore()
    store.addOrUpdateBackgroundTask({ id: 'a', title: 'A', message: '1', status: 'running' })
    store.addOrUpdateBackgroundTask({ id: 'b', title: 'B', message: '2', status: 'error' })

    store.removeBackgroundTask('a')
    expect(store.backgroundTasks.map((task) => task.id)).toEqual(['b'])

    store.clearBackgroundTasks()
    expect(store.backgroundTasks).toEqual([])
  })
})
