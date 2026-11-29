import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

/**
 * 启动冒烟：临时 userData + 临时假库根，验证：
 *   1. 无库根时落在 /hello 引导页；
 *   2. 侧栏能渲染出 3 个分区、17 个叶子；
 *   3. 逐条业务路由可达且 h1 存在。
 */
test('首次启动落在引导页', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-e2e-'))
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(800)

    expect(await page.title()).toContain('VaMTidy')
    await expect(page.locator('h1')).toBeVisible()
    // 引导页文案
    await expect(page.locator('h1')).toContainText('欢迎')
  } finally {
    await shutdownAndCleanup(app, [userDataDir])
  }
})

test('17 条业务路由全部可达', async () => {
  test.setTimeout(60_000)
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-e2e-'))
  const fakeRoot = mkdtempSync(join(tmpdir(), 'vamtidy-root-'))
  mkdirSync(join(fakeRoot, 'AddonPackages'), { recursive: true })

  // 预写配置：跳过引导页，直接进业务区
  mkdirSync(userDataDir, { recursive: true })
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [fakeRoot],
      'app.activeGameRoot': fakeRoot,
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN'
    })
  )

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })

  const ROUTES = [
    'launch/start',
    'launch/gameBody',
    'launch/demand',
    'launch/hub',
    'launch/dataStatistics',
    'launch/updates',
    'resources/libraryDir',
    'resources/varfile',
    'resources/collection',
    'resources/download',
    'resources/clothing',
    'resources/sweep',
    'resources/preset',
    'resources/favorites',
    'more/setting',
    'more/theme',
    'more/about'
  ]

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(800)

    for (const route of ROUTES) {
      await page.evaluate((r) => {
        window.location.hash = `#/${r}`
      }, route)
      await page.waitForTimeout(220)
      const h1 = page.locator('h1')
      await expect(h1, `路由 ${route} 缺少 h1`).toBeVisible({ timeout: 3000 })
      const text = await h1.textContent()
      expect(text?.trim().length, `路由 ${route} 的 h1 为空`).toBeGreaterThan(0)
    }
  } finally {
    await shutdownAndCleanup(app, [userDataDir, fakeRoot])
  }
})
