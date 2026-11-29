/**
 * 错误契约 — 三段式（code / message / hint）。
 *
 * 与 1.2.2 的差异：原版把内部错误压成公共文案以隐藏实现细节（部分经混淆），
 * 本仓改为显式错误码，便于 UI 分支与测试断言。映射关系见
 * docs/parity/deviations.md D-04。
 */

export const ERROR_CODE = {
  /** 参数形状不合法（preload 白名单校验或 main handler 校验失败） */
  invalidArgument: 'invalid_argument',
  /** 目标路径不在允许的库根/临时目录内 */
  pathOutsideRoot: 'path_outside_root',
  /** 路径不存在 */
  notFound: 'not_found',
  /** 同名文件已存在且策略不允许覆盖 */
  alreadyExists: 'already_exists',
  /** 文件被占用（Windows 常见：EBUSY/EPERM） */
  fileBusy: 'file_busy',
  /** 磁盘空间不足 */
  diskFull: 'disk_full',
  /** 权限不足（含需要管理员的软链创建） */
  permissionDenied: 'permission_denied',
  /** 操作被用户或上层取消 */
  aborted: 'aborted',
  /** 文件格式不受支持或内容损坏 */
  badFormat: 'bad_format',
  /** 网络请求失败（超时、DNS、非 2xx） */
  networkFailed: 'network_failed',
  /** 目标主机不在白名单 */
  hostNotAllowed: 'host_not_allowed',
  /** 功能在当前构建中未实现（合规豁免项） */
  notImplemented: 'not_implemented',
  /** 未预期内部错误 */
  internal: 'internal'
} as const

export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE]

export interface AppErrorShape {
  code: ErrorCode
  message: string
  /** 面向用户的可执行建议，可缺省 */
  hint?: string
}

/** IPC 统一信封。成功与失败都走同一形状，避免 renderer 依赖异常字符串。 */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: AppErrorShape }

export class AppError extends Error {
  readonly code: ErrorCode
  readonly hint?: string

  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message)
    this.name = 'AppError'
    this.code = code
    if (hint !== undefined) this.hint = hint
  }

  toShape(): AppErrorShape {
    return this.hint === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, hint: this.hint }
  }
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err
  const message = err instanceof Error ? err.message : String(err)
  return new AppError(ERROR_CODE.internal, message)
}

/** 把 handler 的返回值包装成 IpcResult，异常转成错误形状（不向渲染层抛裸异常）。 */
export async function wrapResult<T>(fn: () => Promise<T> | T): Promise<IpcResult<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (err) {
    return { ok: false, error: toAppError(err).toShape() }
  }
}
