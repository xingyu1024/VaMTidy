/**
 * VAR 文件页的跨页选择语义（1.2.2 `VarFilesExplorer` 实测）。
 *
 * 选择键是 `filepath`，作用范围是**当前筛选结果**而不是当前页：
 * - 全选：把筛选集并入已选（保留筛选集之外的已选）；
 * - 反选：筛选集内取反，筛选集之外原样保留；
 * - 取消选择：只移除筛选集内的已选（原版 `handleDeselectAll`）。
 */
export function selectAllInFilter(
  selected: ReadonlySet<string>,
  filtered: readonly string[]
): Set<string> {
  const next = new Set(selected)
  for (const path of filtered) next.add(path)
  return next
}

export function invertSelection(
  selected: ReadonlySet<string>,
  filtered: readonly string[]
): Set<string> {
  const inFilter = new Set(filtered)
  const next = new Set<string>()
  for (const path of selected) if (!inFilter.has(path)) next.add(path)
  for (const path of filtered) if (!selected.has(path)) next.add(path)
  return next
}

export function deselectInFilter(
  selected: ReadonlySet<string>,
  filtered: readonly string[]
): Set<string> {
  const inFilter = new Set(filtered)
  return new Set([...selected].filter((path) => !inFilter.has(path)))
}
