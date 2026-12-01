/**
 * 跨进程共用的运行时类型守卫。
 *
 * 放在 contracts 而不是渲染层，是因为主进程与 preload 也要校验同一批边界数据
 * （场景 JSON、包内 `.vam`、IPC 入参）。两处各写一份 `isRecord` 时，一处收紧
 * （比如开始排除数组）另一处没收紧，就会变成只在某个进程复现的诡异行为。
 *
 * 注意 `isRecord` 只证明「是个对象」，**不证明任何字段**。要字段就继续用
 * `typeof` / `Array.isArray` 逐项收窄，或把整个结构一次性解析成命名类型。
 */

/** 非 null、非数组的对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 去掉 UTF-8 BOM 后解析 JSON；失败返回 `undefined` 而不是抛错。 */
export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}
