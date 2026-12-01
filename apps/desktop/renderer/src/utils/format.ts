/**
 * 展示层格式化工具 —— 唯一实现。
 *
 * 背景（性能计划 S1/S2）：`formatBytes` 此前在 6 个 `.vue` 里各写一份，
 * `formatDate` / `formatTime` 各 2 份。副本之间的分歧已经在悄悄发生：
 * 统计页的 `formatBytes` 用 2 位小数、无空格、单位表到 TB，其余 5 处用
 * 1 位小数、带空格、到 GB。合并时**不能**直接取其中一个——那会改动统计页
 * 的既有显示（E2E 断言过它的文本）。所以差异保留成显式参数。
 */

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

export interface FormatBytesOptions {
  /** 小数位；`'auto'` 表示 B 不带小数、其余取 `digits`。 */
  digits?: number
  /** 数值与单位之间是否加空格。默认 true。 */
  space?: boolean
  /** 最大单位下标（默认到 GB = 3；统计页用到 TB = 4）。 */
  maxUnit?: number
}

/**
 * 字节数 → 人类可读。
 *
 * - 默认：`1.5 MB`（1 位小数、带空格、最大 GB）——与 5 个页面既有显示一致；
 * - 统计页：`{ digits: 2, space: false, maxUnit: 4 }` → `1.50MB`。
 */
export function formatBytes(bytes: number, options: FormatBytesOptions = {}): string {
  const { digits = 1, space = true, maxUnit = 3 } = options
  if (!bytes) return '0 B'
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    Math.min(maxUnit, BYTE_UNITS.length - 1)
  )
  const value = (bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : digits)
  return `${value}${space ? ' ' : ''}${BYTE_UNITS[exponent]}`
}

/**
 * 时间戳 → 日期。
 *
 * 两种既有形态：
 * - 预设页的信息卡片：同年只写「M月D日」，跨年写「YYYY年M月D日」；
 * - 按需启动页的「最近更新」：完整 `YYYY/MM/DD`。
 * 用 `style` 区分，避免为一个显示细节留下两份实现。
 */
export function formatDate(ms: number, style: 'compact' | 'full' = 'compact'): string {
  const date = new Date(ms)
  if (style === 'full') {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date)
  }
  const month = date.getMonth() + 1
  const day = date.getDate()
  return date.getFullYear() === new Date().getFullYear()
    ? `${month}月${day}日`
    : `${date.getFullYear()}年${month}月${day}日`
}
