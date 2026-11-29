import type { ElectronApplication } from '@playwright/test'
import { rmSync } from 'node:fs'

/**
 * E2E 生命周期工具。
 *
 * 关闭策略：Electron 在部分 Windows 环境（实时防护、首次冷启动）上
 * `app.close()` 会拖几十秒——实测**空白 Electron 应用**也要 76 秒退出，
 * 与本仓代码无关。若在 `finally` 里裸等 `app.close()`，会把宿主机延迟
 * 变成「worker teardown 超时」，进而误判相邻用例失败。
 *
 * 因此统一：发出 close → 最多等 5 秒 → 超时强杀进程。
 */

const CLOSE_GRACE_MS = 5000

export async function closeAppBounded(app: ElectronApplication): Promise<void> {
  const settled = app.close().then(
    () => true,
    () => true
  )
  const timedOut = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), CLOSE_GRACE_MS)
    timer.unref?.()
  })
  const graceful = await Promise.race([settled, timedOut])
  if (graceful) return
  try {
    const pid = app.process()?.pid
    if (pid) process.kill(pid, 'SIGKILL')
  } catch {
    // 已退出或权限不足：Playwright 收尾会清理
  }
}

/**
 * 删除临时目录。被强杀的进程可能短暂持有句柄（Windows 上表现为 EPERM），
 * 重试几次后放弃 —— 系统最终会回收，不值得让用例失败。
 */
export function removeDirBestEffort(dir: string): void {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 0 })
      return
    } catch {
      // 等进程真正退出后再试
    }
  }
}

/** 关闭应用 + 清目录，给所有 spec 的 cleanup 提供统一实现。 */
export async function shutdownAndCleanup(
  app: ElectronApplication,
  dirs: readonly string[]
): Promise<void> {
  await closeAppBounded(app)
  await new Promise((resolve) => setTimeout(resolve, 300))
  for (const dir of dirs) {
    if (dir) removeDirBestEffort(dir)
  }
}
