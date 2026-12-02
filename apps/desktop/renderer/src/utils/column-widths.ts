import { ref, watch, type Ref } from 'vue'

/**
 * 表格列宽拖拽记忆（O-5）。
 *
 * naive-ui 的 `resizable: true` 只把宽度存在组件内部的 ref 里：
 * 切换页面/刷新就丢，用户每次都得重拖。这里把 `onUnstableColumnResize`
 * 收到的宽度按 `storageKey` 落 localStorage，重新进入页面时回填。
 *
 * 不持久化到 electron-store：列宽是纯 UI 偏好，且 localStorage 已经承载
 * 其它页面级 UI 状态（见 SweepPage 的体积偏好）。
 */
export interface ColumnWidthsHandle {
  /** key → 宽度（px） */
  widths: Ref<Record<string, number>>
  /**
   * 传给 NDataTable 的 `onUnstableColumnResize`。
   * naive-ui 的签名是 `(resizedWidth, limitedWidth, column, getColumnWidth)`，
   * 真正要落盘的是**限制后**的宽度（`limitedWidth`），否则下一次进入页面
   * 会用越界的原始宽度覆盖 minWidth/maxWidth。
   */
  onColumnResize: (
    resizedWidth: number,
    limitedWidth: number,
    column: { key?: unknown }
  ) => void
  /** 把已保存的宽度写回列定义（只改有记录的列）。 */
  applyWidths: <T extends { key?: unknown; width?: number | string }>(columns: T[]) => T[]
}

export function useColumnWidths(storageKey: string): ColumnWidthsHandle {
  const widths = ref<Record<string, number>>({})

  try {
    const raw = localStorage.getItem(storageKey)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'object' && parsed !== null) {
        const next: Record<string, number> = {}
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
            next[key] = Math.round(value)
          }
        }
        widths.value = next
      }
    }
  } catch {
    // 坏数据当作没有记忆
  }

  watch(
    widths,
    (value) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(value))
      } catch {
        // 配额满/隐私模式：不影响表格本身
      }
    },
    { deep: true }
  )

  function onColumnResize(
    _resizedWidth: number,
    limitedWidth: number,
    column: { key?: unknown }
  ): void {
    const key = column.key
    if (typeof key !== 'string' && typeof key !== 'number') return
    if (!Number.isFinite(limitedWidth) || limitedWidth <= 0) return
    widths.value = { ...widths.value, [String(key)]: Math.round(limitedWidth) }
  }

  function applyWidths<T extends { key?: unknown; width?: number | string }>(columns: T[]): T[] {
    return columns.map((column) => {
      const key = column.key
      if (typeof key !== 'string' && typeof key !== 'number') return column
      const saved = widths.value[String(key)]
      if (saved === undefined) return column
      return { ...column, width: saved }
    })
  }

  return { widths, onColumnResize, applyWidths }
}
