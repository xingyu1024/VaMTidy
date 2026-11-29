import { ipcMain } from 'electron'
import { CHANNEL, type ChannelName, type IpcResult, wrapResult } from '@vamtidy/contracts'
import { createLogger } from '../log'

const log = createLogger('IpcRouter')

const registered = new Set<string>()

/**
 * 注册一个通道。全仓唯一允许出现 ipcMain.handle 的地方。
 *
 * - 自动包 IpcResult 信封：handler 抛出的 AppError 被转成 `{ ok:false, error }`，
 *   渲染层永远不需要 catch 裸异常；
 * - 重复注册直接抛错，避免启动期两条路径抢同一通道；
 * - 非契约通道名在编译期即被拒绝。
 */
export function handle<T>(
  channel: ChannelName,
  handler: (event: unknown, ...args: never[]) => Promise<T> | T
): void {
  if (registered.has(channel)) {
    throw new Error(`IPC 通道重复注册：${channel}`)
  }
  registered.add(channel)
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<unknown>> => {
    return wrapResult(() => handler(event, ...(args as never[])))
  })
}

/** 启动期自检：契约声明的通道是否全部落地（用于开发模式警告）。 */
export function reportRegistrationGaps(): { missing: string[]; extra: string[] } {
  const expected = Object.values(CHANNEL) as string[]
  const missing = expected.filter((c) => !registered.has(c))
  const expectedSet = new Set(expected)
  const extra = [...registered].filter((c) => !expectedSet.has(c))
  if (missing.length > 0) {
    log.warn(`尚未实现的通道 ${missing.length} 条`, missing)
  }
  return { missing, extra }
}

export function registeredChannels(): string[] {
  return [...registered].sort()
}

/** 仅供测试：清空注册表（不解除 ipcMain 绑定）。 */
export function __resetRegistryForTest(): void {
  registered.clear()
}
