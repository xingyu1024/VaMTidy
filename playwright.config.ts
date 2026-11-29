import { defineConfig } from '@playwright/test'

/**
 * Electron E2E：用 Playwright 直接启动构建产物（先 `pnpm build`）。
 *
 * workers:1 —— Electron 应用共享 userData，多实例会互相污染。
 *
 * 超时口径的教训：Electron 在部分 Windows 环境（带实时防护的杀软、
 * 或首次冷启动）上 `app.close()` 会拖几十秒——实测**空白 Electron 应用**
 * 也要 76 秒才退出。因此断言超时与退出超时必须分开：
 *   - `timeout`：单条用例的断言预算，保持 30s，超出就是真的功能问题；
 *   - `teardown` / `actionTimeout`：留足退出余量，避免把「关得慢」
 *     误判成「功能坏」。用 `expect` 的显式 `timeout` 控制界面断言，
 *     不靠全局 timeout 兜底。
 */
export default defineConfig({
  testDir: './apps/desktop/tests/e2e',
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    actionTimeout: 10_000
  }
})
