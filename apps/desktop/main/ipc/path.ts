import { basename, dirname, isAbsolute, join } from 'node:path'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('CommonHandler')

/**
 * 路径查询通道。
 *
 * 回归（P1）：早期用字符串切片手写 dirname/basename/join，与 `node:path`
 * 语义不一致——`"a/b/"` 的 basename 返回 `""`、`"F:\\x"` 的 dirname 返回 `"F:"`、
 * join 会破坏 UNC 前缀。这里直接用 node:path。
 *
 * 写操作的守卫不在这里：复制/移动/删除/软链各自过 `assertInsideAny`
 * （见 util/path-guard.ts 与 ipc/fs-write.ts）。
 */
export function registerPathHandlers(): void {
  handle(CHANNEL.pathGetDirname, (_e, p: string) => dirname(p))
  handle(CHANNEL.pathGetBasename, (_e, p: string) => basename(p))
  handle(CHANNEL.pathJoin, (_e, ...parts: string[]) => join(...parts.filter((part) => part !== '')))

  handle(CHANNEL.pathGetHomeDir, () => process.env.USERPROFILE ?? process.env.HOME ?? '')

  log.info('path 通道已注册（选择类由 dialog 模块补齐）')
}

export { isAbsolute }
