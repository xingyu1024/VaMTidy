/**
 * 路径拼接 —— 渲染层唯一实现。
 *
 * 背景（性能计划 S3）：此前三种写法并存——`joinRoot()`（反斜杠）、
 * 模板串 `${root}\\AddonPackages`、以及 `api.path.join`（走一次 IPC）。
 *
 * 统一到这里的理由：Windows 下库根可能以 `/` 或 `\` 结尾，也可能已经是
 * 混合分隔符；且**不该为纯字符串操作付一次 IPC 往返**（`api.path.join` 是
 * 主进程调用）。主进程侧的 `path.join` 仍由它自己使用，这里只服务渲染层。
 */

/** 把分隔符统一成反斜杠并去掉尾部多余分隔符。 */
export function normalizeWindowsPath(input: string): string {
  return input.replace(/\//g, '\\').replace(/\\+$/, '')
}

/** Windows 路径等价判断：分隔符不敏感、大小写不敏感、忽略尾部分隔符。 */
export function sameWindowsPath(left: string, right: string): boolean {
  return normalizeWindowsPath(left).toLowerCase() === normalizeWindowsPath(right).toLowerCase()
}

/**
 * 在库根下拼路径。
 *
 * 分隔符固定用 `\`（VaM 是 Windows 程序，配置文件里也写反斜杠）。
 * 注意**不要**用它拼 `_:` 形式的包内路径，那种不是文件系统路径。
 */
export function joinRoot(root: string, ...rest: string[]): string {
  const base = normalizeWindowsPath(root)
  const parts = rest.flatMap((part) => part.split(/[\\/]+/).filter(Boolean))
  return [base, ...parts].join('\\')
}
