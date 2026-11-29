import { existsSync } from 'node:fs'
import { symlink } from 'node:fs/promises'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { assertInsideAny } from '../util/path-guard'
import { getGameRoots } from '../store'
import { createLogger } from '../log'

const log = createLogger('SymlinkHandler')

/**
 * 依赖包的两种落位方式：
 *   - symlink：AddonPackages 下建指向源包的软链（省磁盘，需开发者模式/管理员）
 *   - copy：直接复制（兼容性好，占空间）
 * 原版用 elevate.exe 提权创建软链；本仓不打包第三方提权程序，
 * 失败时明确报权限错误并给出「改用复制」建议（D-08）。
 *
 * 回退到复制由调用方决定（走 `fs.copyFiles`），这里**不**提供隐式回退：
 * 早期版本有一个 `copyAsFallback`，在目标已存在时会 `writeFile(link, '')`
 * 把已有包清成 0 字节 —— 已删除，复制请直接用 fs 域的通道。
 */

/** 软链失败的常见原因 → 用户可执行的下一步。 */
export function symlinkFailureHint(code: string | undefined): string {
  switch (code) {
    case 'EPERM':
    case 'EACCES':
      return '当前账号无权创建软链：请开启 Windows 开发者模式，或以管理员身份运行；也可改用「复制文件」'
    case 'ENOENT':
      return '源文件不存在，或目标目录尚未创建'
    case 'EEXIST':
      return '目标位置已有同名文件'
    case 'ENOSYS':
    case 'ENOTSUP':
      return '当前文件系统不支持软链（如 FAT32/exFAT），请改用「复制文件」'
    default:
      return '软链创建失败，可改用「复制文件」'
  }
}

/** 创建文件软链，返回错误码而不是抛异常（调用方需要展示建议）。 */
export async function createFileSymlink(
  linkPath: string,
  targetPath: string
): Promise<{ ok: true } | { ok: false; code: string; hint: string }> {
  assertInsideAny(getGameRoots(), linkPath, '软链位置')
  try {
    await symlink(targetPath, linkPath, 'file')
    return { ok: true }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown'
    return { ok: false, code, hint: symlinkFailureHint(code) }
  }
}

export function registerSymlinkHandlers(): void {
  handle(CHANNEL.fsCreateSymlink, async (_e, linkPath: string, targetPath: string) => {
    const result = await createFileSymlink(linkPath, targetPath)
    if (result.ok) return { ok: true, mode: 'symlink' as const }
    if (result.code === 'EEXIST') {
      // 已存在视为成功（幂等），但要告诉调用方它本来就在
      return { ok: true, mode: 'symlink' as const, existed: true }
    }
    log.warn('软链创建失败', { linkPath, targetPath, code: result.code })
    return { ok: false, mode: 'symlink' as const, reason: result.code, hint: result.hint }
  })

  handle(CHANNEL.fsCreateFolderSymlink, async (_e, linkPath: string, targetPath: string) => {
    try {
      assertInsideAny(getGameRoots(), linkPath, '软链位置')
      await symlink(targetPath, linkPath, 'dir')
      return { ok: true, mode: 'symlink' as const }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'unknown'
      if (code === 'EEXIST') return { ok: true, mode: 'symlink' as const, existed: true }
      log.warn('目录软链创建失败', { linkPath, targetPath, code })
      return { ok: false, mode: 'symlink' as const, reason: code, hint: symlinkFailureHint(code) }
    }
  })

  log.info('symlink 通道已注册')
}

/** 供上层判断源包是否还在（软链断链检测用）。 */
export function symlinkTargetExists(targetPath: string): boolean {
  return existsSync(targetPath)
}
