import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

const MIN_WINDOW = { width: 1100, height: 600 }
const LARGE_WINDOW = { width: 1600, height: 900 }
const ROUTE_ROOT_SELECTOR: Readonly<Record<string, string>> = {
  'launch/start': '.start',
  'resources/varfile': '.var-page',
  'resources/clothing': '.clothing',
  'resources/preset': '.preset',
  'more/setting': '.setting-page',
  'more/theme': '.theme-page',
  'resources/libraryDir': '.library-page'
}
const PRIORITY_ROUTES = [
  'launch/start',
  'resources/varfile',
  'resources/clothing',
  'resources/preset'
] as const

async function launchApp(
  withRoot = true,
  options: {
    theme?: 'dark' | 'light' | 'auto'
    size?: { width: number; height: number }
    varCount?: number
  } = {}
): Promise<{
  app: ElectronApplication
  page: Page
  cleanup: () => Promise<void>
}> {
  const theme = options.theme ?? 'dark'
  const size = options.size ?? MIN_WINDOW
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-layout-e2e-'))
  const fakeRoot = withRoot ? mkdtempSync(join(tmpdir(), 'vamtidy-layout-root-')) : ''

  if (fakeRoot) {
    const addonDir = join(fakeRoot, 'AddonPackages')
    mkdirSync(addonDir, { recursive: true })
    const emptyZip = Buffer.alloc(22)
    emptyZip.writeUInt32LE(0x06054b50, 0)
    for (let index = 0; index < (options.varCount ?? 0); index += 1) {
      writeFileSync(join(addonDir, `Acme.LayoutTest${index}.1.latest.var`), emptyZip)
    }
  }
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      ...(fakeRoot ? { 'app.gameRoots': [fakeRoot], 'app.activeGameRoot': fakeRoot } : {}),
      'ui.theme': theme,
      'ui.locale': 'zh-CN'
    })
  )

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  const browserWindow = await app.browserWindow(page)
  await browserWindow.evaluate(
    (window, size) => window.setContentSize(size.width, size.height),
    size
  )

  return {
    app,
    page,
    cleanup: async () => {
      // 限时关闭：宿主机的 Electron 退出延迟不应让用例误判（见 helpers.ts）
      await shutdownAndCleanup(app, [userDataDir, fakeRoot])
    }
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await expect(page).toHaveURL(new RegExp(`#/${route}$`))
  await expect(page.locator(ROUTE_ROOT_SELECTOR[route])).toBeVisible()
}

test('优先页面在两种窗口尺寸和深浅主题下只保留页面内部滚动', async () => {
  test.setTimeout(60_000)
  for (const size of [MIN_WINDOW, LARGE_WINDOW]) {
    for (const theme of ['dark', 'light'] as const) {
      const { page, cleanup } = await launchApp(true, { size, theme })
      try {
        for (const route of PRIORITY_ROUTES) {
          await openRoute(page, route)
          const overflow = await page.locator('.app-content').evaluate((element) => ({
            x: element.scrollWidth - element.clientWidth,
            y: getComputedStyle(element).overflowY
          }))
          expect(
            overflow.x,
            `${theme} ${size.width}×${size.height} ${route} 不应横向溢出`
          ).toBeLessThanOrEqual(1)
          expect(
            ['hidden', 'clip'],
            `${theme} ${size.width}×${size.height} ${route} 不应产生外层滚动`
          ).toContain(overflow.y)
        }
      } finally {
        await cleanup()
      }
    }
  }
})

test('设置页在最小窗口下可访问恢复默认设置', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await openRoute(page, 'more/setting')
    const resetButton = page.getByRole('button', { name: '恢复默认设置' })
    await resetButton.scrollIntoViewIfNeeded()
    await expect(resetButton).toBeInViewport()
  } finally {
    await cleanup()
  }
})

test('主题页卡片在最小窗口下不裁切内容', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await openRoute(page, 'more/theme')
    const lastCard = page.locator('.theme-page__body > .settings-card').last()
    const clipping = await lastCard.evaluate(
      (element) => element.scrollHeight - element.clientHeight
    )
    expect(clipping).toBeLessThanOrEqual(1)
  } finally {
    await cleanup()
  }
})

test('无库根时资源操作禁用，空态提供前往库目录的入口', async () => {
  const { page, cleanup } = await launchApp(false)
  try {
    // Var 页「刷新索引」收进「···」菜单，改断言头卡「打开目录」；
    // 服饰页自研动作收进「更多」下拉（U28），改断言「扫描全部服装」。
    const actions = [
      { route: 'resources/varfile', selector: '.var-page__head button[aria-label="打开目录"]' },
      { route: 'resources/clothing', selector: '.clothing__scan-all' },
      { route: 'resources/preset', selector: '.preset__rescan' }
    ] as const

    for (const action of actions) {
      await openRoute(page, action.route)
      const button =
        action.route === 'resources/preset'
          ? page
              .locator(action.selector)
              .filter({ hasText: /扫描预设/ })
              .first()
          : page.locator(action.selector)
      await expect(button, `${action.route} 的库操作应禁用`).toBeDisabled()
      const libraryButton = page
        .locator('.app-content .empty-state')
        .getByRole('button', { name: /前往库目录|库目录/ })
      await expect(libraryButton, `${action.route} 的空态应提供库目录入口`).toBeVisible()
      await libraryButton.click()
      await expect(page).toHaveURL(/#\/resources\/libraryDir$/)
    }
  } finally {
    await cleanup()
  }
})

test('VAR 默认为图片视图，卡片数据可内部滚动并实际切换表格视图', async () => {
  const { page, cleanup } = await launchApp(true, { varCount: 24 })
  try {
    await openRoute(page, 'resources/varfile')
    // 1.2.2 `VarFilesExplorer:13326` 默认 `grid`：图片视图为主色选中态
    const cards = page.locator('.var-card')
    const listView = page.locator('.var-page__views button[aria-label="列表视图"]')
    const gridView = page.locator('.var-page__views button[aria-label="图片视图"]')
    await expect(gridView).toHaveAttribute('aria-pressed', 'true')
    await expect(cards).toHaveCount(20)
    await expect(page.locator('.n-data-table')).toHaveCount(0)
    await expect(page.locator('.var-info-card')).toHaveCount(0)

    // 卡片在 24 张时内部滚动，首尾都可见（20/页分页由下一页用例覆盖）
    await cards.last().scrollIntoViewIfNeeded()
    await expect(cards.last()).toBeInViewport()

    await listView.click()
    await expect(page.locator('.n-data-table')).toBeVisible()
    await expect(cards).toHaveCount(0)
    await page.locator('.var-page__views button[aria-label="图片视图"]').click()
    await expect(cards).toHaveCount(20)

    await page.locator('.var-page__pager .n-pagination-item').filter({ hasText: /^2$/ }).click()
    await expect(cards).toHaveCount(4)
  } finally {
    await cleanup()
  }
})

test('卡片与表格视图切换向辅助技术暴露当前状态', async () => {
  const { page, cleanup } = await launchApp()
  try {
    // Var 文件页：视图按钮在头卡，默认「图片视图」为主色选中态并显示文字；未选中仅图标
    await openRoute(page, 'resources/varfile')
    const varList = page.locator('.var-page__views button[aria-label="列表视图"]')
    const varGrid = page.locator('.var-page__views button[aria-label="图片视图"]')
    const varInfo = page.locator('.var-page__views button[aria-label="信息视图"]')
    await expect(varGrid).toHaveAttribute('aria-pressed', 'true')
    await expect(varGrid).toHaveText('图片视图')
    await expect(varList).toHaveAttribute('aria-pressed', 'false')
    await expect(varList).toHaveText('')
    await expect(varInfo).toHaveAttribute('aria-pressed', 'false')
    await expect(varInfo).toHaveText('')
    await varInfo.click()
    await expect(varInfo).toHaveAttribute('aria-pressed', 'true')
    await expect(varInfo).toHaveText('信息视图')
    await varGrid.click()
    await expect(varGrid).toHaveAttribute('aria-pressed', 'true')

    // 预设页：视图分段在头卡，列表按钮未选中时仅图标（aria-label 保留名称）
    await openRoute(page, 'resources/preset')
    const presetList = page.locator('.preset__views button[aria-label="列表视图"]')
    await expect(presetList).toHaveAttribute('aria-pressed', 'false')
    await presetList.click()
    await expect(presetList).toHaveAttribute('aria-pressed', 'true')

    // 服饰页：视图切换收在「更多」下拉里（U28）；下拉里保留「列表视图」项
    await openRoute(page, 'resources/clothing')
    await page.locator('.clothing__toolbar button').filter({ hasText: '更多' }).click()
    await expect(page.locator('.n-dropdown-option').filter({ hasText: '列表视图' })).toBeVisible()
    await page.keyboard.press('Escape')
  } finally {
    await cleanup()
  }
})

test('浅色主题的主色文字与填充前景满足 AA 对比度', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await openRoute(page, 'more/theme')
    // 明暗切换已移到顶栏太阳图标（对齐原版）：dark → light
    await page.getByRole('button', { name: '切换深浅色' }).click()
    const contrast = await page.evaluate(() => {
      const luminance = (hex: string): number => {
        const channels = [1, 3, 5].map((index) => {
          const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
        })
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
      }
      const ratio = (a: string, b: string): number => {
        const left = luminance(a)
        const right = luminance(b)
        return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
      }
      const style = getComputedStyle(document.documentElement)
      return {
        text: ratio(style.getPropertyValue('--vt-primary-text').trim(), '#FFFFFF'),
        foreground: ratio(
          style.getPropertyValue('--vt-primary').trim(),
          style.getPropertyValue('--vt-on-primary').trim()
        )
      }
    })
    expect(contrast.text).toBeGreaterThanOrEqual(4.5)
    expect(contrast.foreground).toBeGreaterThanOrEqual(4.5)
  } finally {
    await cleanup()
  }
})

test('顶栏明暗切换为 dark ↔ light 两态', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await openRoute(page, 'more/theme')
    const modeToggle = page.getByRole('button', { name: '切换深浅色' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    // 单次点击即切到浅色（D-73；原版 ToggleTheme 不循环 auto）
    await modeToggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await openRoute(page, 'more/setting')
    await expect(page.locator('.n-base-selection-label').first()).toHaveCSS(
      'background-color',
      'rgb(255, 255, 255)'
    )

    await modeToggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  } finally {
    await cleanup()
  }
})

test('跟随系统主题（ui.theme=auto）随系统偏好同步', async () => {
  const { page, cleanup } = await launchApp(false, { theme: 'auto' })
  try {
    await page.emulateMedia({ colorScheme: 'dark' })
    await openRoute(page, 'more/setting')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('.n-base-selection-label').first()).toHaveCSS(
      'background-color',
      'rgb(24, 24, 28)'
    )

    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('.n-base-selection-label').first()).toHaveCSS(
      'background-color',
      'rgb(255, 255, 255)'
    )
  } finally {
    await cleanup()
  }
})

test('减少动画偏好停用外壳过渡', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openRoute(page, 'launch/start')
    const duration = await page
      .locator('.app-sider')
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).transitionDuration))
    expect(duration).toBeLessThanOrEqual(0.001)
  } finally {
    await cleanup()
  }
})

test('关于页卡片不被纵向压缩，矮窗口下内容通过主体滚动可达', async () => {
  const { page, cleanup } = await launchApp(true, { size: MIN_WINDOW })
  try {
    await openRoute(page, 'more/about')
    const metrics = await page.locator('.about-page__body').evaluate((body) => {
      const featureCard = body.querySelector('.about-features')?.closest('.settings-card')
      return {
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        overflowY: getComputedStyle(body).overflowY,
        clipped:
          featureCard instanceof HTMLElement
            ? featureCard.offsetHeight < featureCard.scrollHeight
            : true
      }
    })
    expect(metrics.overflowY).toBe('auto')
    expect(metrics.clipped).toBe(false)
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight)

    const copyright = page.locator('.about-compliance--muted')
    await copyright.scrollIntoViewIfNeeded()
    await expect(copyright).toBeInViewport()
  } finally {
    await cleanup()
  }
})
