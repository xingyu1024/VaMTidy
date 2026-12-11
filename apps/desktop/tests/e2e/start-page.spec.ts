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

interface StartFixture {
  app: ElectronApplication
  page: Page
  root: string
  secondRoot: string
  cleanup: () => Promise<void>
}

async function launchStart(
  options: {
    withRoot?: boolean
    withLaunchFile?: boolean
    seedFolders?: boolean
    theme?: 'dark' | 'light'
    size?: { width: number; height: number }
    clock?: boolean
    reducedMotion?: boolean
  } = {}
): Promise<StartFixture> {
  const withRoot = options.withRoot ?? true
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-start-e2e-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'vamtidy-start-fixture-'))
  const root = withRoot ? join(fixtureDir, 'VAM') : ''
  const secondRoot = withRoot ? join(fixtureDir, 'VAM-Two') : ''

  if (root) {
    for (const directory of ['AddonPackages', 'Saves/screenshots', 'Custom']) {
      mkdirSync(join(root, directory), { recursive: true })
    }
    mkdirSync(join(fixtureDir, 'zh-CN', 'Text'), { recursive: true })
    if (options.withLaunchFile !== false) {
      writeFileSync(join(root, 'VaM (Desktop Mode).bat'), '@echo off\r\nexit /b 0\r\n')
      writeFileSync(join(root, 'VaM (OpenVR).bat'), '@echo off\r\nexit /b 0\r\n')
      writeFileSync(join(root, 'VaM (Config).bat'), '@echo off\r\nexit /b 0\r\n')
    }
  }
  if (secondRoot) {
    mkdirSync(join(secondRoot, 'Saves'), { recursive: true })
    writeFileSync(join(secondRoot, 'VaM.exe'), '')
  }

  const commonFolders =
    options.seedFolders && root
      ? {
          [root]: [
            { id: 'addon', label: 'AddonPackages', path: join(root, 'AddonPackages') },
            { id: 'screens', label: '截图目录', path: join(root, 'Saves', 'screenshots') },
            { id: 'saves', label: 'Saves', path: join(root, 'Saves') },
            { id: 'custom', label: 'Custom', path: join(root, 'Custom') }
          ]
        }
      : {}

  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      ...(root
        ? {
            'app.gameRoots': [root, secondRoot],
            'app.activeGameRoot': root,
            'start.commonFolders': commonFolders
          }
        : {}),
      'ui.theme': options.theme ?? 'light',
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
  if (options.size) {
    const browserWindow = await app.browserWindow(page)
    await browserWindow.evaluate(
      (window, size) => window.setContentSize(size.width, size.height),
      options.size
    )
  }
  await page.emulateMedia({ reducedMotion: options.reducedMotion ? 'reduce' : 'no-preference' })
  if (options.clock) {
    await page.clock.install()
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
  }
  await page.evaluate(() => {
    window.location.hash = '#/launch/start'
  })
  await expect(page.locator('.start')).toBeVisible()

  return {
    app,
    page,
    root,
    secondRoot,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, fixtureDir])
  }
}

test('开始页呈现双栏内容、常用文件夹和真实启动目标', async () => {
  const fixture = await launchStart({ seedFolders: true })
  try {
    const { page, root } = fixture
    await expect(page.locator('.start__hero')).toBeVisible()
    await expect(page.locator('.start__announcements')).toBeVisible()
    await expect(page.locator('.start__folder-card')).toHaveCount(4)
    await expect(page.locator('.start__launch-target')).toContainText('VaM (Desktop Mode).bat')
    await expect(page.locator('.start__launch-target')).toContainText(root)
    await expect(page.locator('.start__launch')).toBeEnabled()

    await page.locator('.start__launch').click()
    await expect(page.getByText('已请求启动 VaM')).toBeVisible()
    await page.locator('.app-header').getByRole('button', { name: '启动游戏' }).click()
    await expect(page.getByText('已请求启动 VaM')).toBeVisible()
  } finally {
    await fixture.cleanup()
  }
})

test('快速添加五个实测目录并在重启后保留', async () => {
  const fixture = await launchStart()
  try {
    const { page } = fixture
    await page.getByRole('button', { name: '快速添加', exact: true }).click()
    await expect(page.locator('.start__folder-card')).toHaveCount(5)
    await expect(page.locator('.start__folder-card').filter({ hasText: '截图目录' })).toContainText(
      'screenshots'
    )
    await expect(page.locator('.start__folder-card').filter({ hasText: '翻译文本' })).toContainText(
      'zh-CN'
    )

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.locator('.start__folder-card')).toHaveCount(5)
  } finally {
    await fixture.cleanup()
  }
})

test('切换库根会同步常用文件夹与启动目标，启动设置可打开', async () => {
  const fixture = await launchStart({ seedFolders: true })
  try {
    const { page, secondRoot } = fixture
    await page.locator('.game-manage-bar__select').click()
    await page.locator('.n-base-select-option').filter({ hasText: 'VAM-Two' }).click()
    await expect(page.locator('.game-manage-bar__path')).toContainText(secondRoot)
    await expect(page.locator('.start__launch-target')).toContainText('VaM.exe')
    await expect(page.locator('.start__folder-card')).toHaveCount(0)

    await page.getByRole('button', { name: '启动设置' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByRole('dialog')).toContainText('VaM.exe')
  } finally {
    await fixture.cleanup()
  }
})

test('启动设置按原版单选文件，选点即存并让启动目标跟随', async () => {
  const fixture = await launchStart()
  try {
    const { page } = fixture
    await expect(page.locator('.start__launch-target')).toContainText('VaM (Desktop Mode).bat')

    await page.getByRole('button', { name: '启动设置' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    // 原版结构：标题 + 两块说明 + 三颗内置 radio + 两颗默认按钮（无 footer）
    await expect(dialog).toContainText('选择启动文件')
    await expect(dialog).toContainText('自定义启动文件')
    await expect(dialog).toContainText('暂无内容')
    await expect(dialog.locator('.n-radio')).toHaveCount(3)
    await expect(dialog.getByRole('button', { name: '打开 VaM (Config).bat' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '手动添加启动文件' })).toBeVisible()

    await dialog.locator('.n-radio').filter({ hasText: 'VaM (OpenVR).bat' }).click()
    await expect(page.locator('.start__launch-target')).toContainText('VaM (OpenVR).bat')

    // 选点即存：关掉再开仍是同一选择
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: '启动设置' }).click()
    await expect(page.getByRole('dialog').locator('.n-radio--checked')).toContainText(
      'VaM (OpenVR).bat'
    )
  } finally {
    await fixture.cleanup()
  }
})

test('本地轮播可切换，公告阅读状态刷新并持久化', async () => {
  const fixture = await launchStart()
  try {
    const { page } = fixture
    await expect(page.locator('.hero-dots button')).toHaveCount(2)
    await page.getByRole('button', { name: '下一张' }).click()
    await expect(page.locator('.hero-slide--active')).toContainText('常用目录，一键即达')

    await expect(page.locator('.announcements__badge')).toHaveText('2')
    await page.getByRole('button', { name: /开始页已焕新/ }).click()
    await expect(page).toHaveURL(/#\/more\/about$/)
    await page.evaluate(() => {
      window.location.hash = '#/launch/start'
    })
    await expect(page.locator('.announcements__badge')).toHaveText('1')
    await page.reload()
    await expect(page.locator('.announcements__badge')).toHaveText('1')
  } finally {
    await fixture.cleanup()
  }
})

test('轮播在悬停和键盘聚焦时暂停，离开后恢复', async () => {
  const fixture = await launchStart({ clock: true })
  try {
    const { page } = fixture
    const activeSlide = page.locator('.hero-slide--active')
    await expect(page.locator('.hero-dots button')).toHaveCount(2)
    await page.locator('.start__hero').hover()
    await page.clock.runFor(7500)
    await expect(activeSlide).toContainText('从整理资源开始')

    await page.locator('.start__top').hover()
    await page.clock.runFor(7500)
    await expect(activeSlide).toContainText('常用目录，一键即达')

    const previous = page.getByRole('button', { name: '上一张' })
    await previous.click()
    await previous.focus()
    await page.clock.runFor(7500)
    await expect(activeSlide).toContainText('从整理资源开始')
  } finally {
    await fixture.cleanup()
  }
})

test('减少动画偏好关闭轮播自动播放但保留手动切换', async () => {
  const fixture = await launchStart({ clock: true, reducedMotion: true })
  try {
    const { page } = fixture
    const activeSlide = page.locator('.hero-slide--active')
    await expect(page.locator('.hero-dots button')).toHaveCount(2)
    await page.clock.runFor(7500)
    await expect(activeSlide).toContainText('从整理资源开始')

    await page.getByRole('button', { name: '下一张' }).click()
    await expect(activeSlide).toContainText('常用目录，一键即达')
  } finally {
    await fixture.cleanup()
  }
})

test('开始页在最小与大窗口下五个常用文件夹完整首屏且无滚动条', async () => {
  const sizes = [
    { width: 1100, height: 600 },
    { width: 1600, height: 900 }
  ]
  for (const theme of ['dark', 'light'] as const) {
    for (const size of sizes) {
      const fixture = await launchStart({ theme, size })
      try {
        const { page } = fixture
        await page.getByRole('button', { name: '快速添加', exact: true }).click()
        await expect(page.locator('.start__folder-card')).toHaveCount(5)

        const layout = await page.evaluate(() => {
          const selectors = ['.start', '.start__content', '.folders__grid', '.announcements__list']
          const overflow = selectors.map((selector) => {
            const element = document.querySelector(selector) as HTMLElement
            return {
              selector,
              x: element.scrollWidth - element.clientWidth,
              y: element.scrollHeight - element.clientHeight
            }
          })
          const actionbar = document.querySelector('.start__actionbar')!.getBoundingClientRect()
          const lastFolder = document
            .querySelector('.start__folder-card:last-child')!
            .getBoundingClientRect()
          return { overflow, actionbarTop: actionbar.top, lastFolderBottom: lastFolder.bottom }
        })
        for (const item of layout.overflow) {
          expect(
            item.x,
            `${theme} ${size.width}x${size.height} ${item.selector} 不应横向溢出`
          ).toBeLessThanOrEqual(1)
          expect(
            item.y,
            `${theme} ${size.width}x${size.height} ${item.selector} 不应纵向溢出`
          ).toBeLessThanOrEqual(1)
        }
        expect(layout.lastFolderBottom).toBeLessThan(layout.actionbarTop)
        await expect(page.locator('.start__folder-card').last()).toBeInViewport()
        await expect(page.locator('.start__launch')).toBeInViewport()
        await page.screenshot({
          path: `test-results/start-no-scroll-${theme}-${size.width}x${size.height}.png`
        })
      } finally {
        await fixture.cleanup()
      }
    }
  }
})

test('无库根时说明原因并提供直达配置入口', async () => {
  const fixture = await launchStart({ withRoot: false, size: { width: 1100, height: 600 } })
  try {
    const { page } = fixture
    await expect(page.locator('.start__launch')).toBeDisabled()
    await expect(page.locator('.start__launch-status')).toContainText('尚未配置 VaM 库目录')
    await page.screenshot({ path: 'test-results/start-no-root-1100x600.png' })
    await page.locator('.start__launch-status').getByRole('button', { name: '配置库目录' }).click()
    await expect(page).toHaveURL(/#\/resources\/libraryDir$/)
  } finally {
    await fixture.cleanup()
  }
})

test('缺少启动文件时禁用启动并提供直达设置入口', async () => {
  const fixture = await launchStart({ withLaunchFile: false, size: { width: 1100, height: 600 } })
  try {
    const { page } = fixture
    await expect(page.locator('.start__launch')).toBeDisabled()
    await expect(page.locator('.start__launch-status')).toContainText('未找到可启动的 VaM 程序')
    await page.screenshot({ path: 'test-results/start-missing-launch-1100x600.png' })
    await page
      .locator('.start__launch-status')
      .getByRole('button', { name: '选择启动文件' })
      .click()
    await expect(page.getByRole('dialog')).toBeVisible()
  } finally {
    await fixture.cleanup()
  }
})

test('文件夹空态提供快速添加主操作', async () => {
  const fixture = await launchStart({ size: { width: 1100, height: 600 } })
  try {
    const { page } = fixture
    const empty = page.locator('.start__folder-empty')
    await expect(empty).toBeVisible()
    await page.screenshot({ path: 'test-results/start-folders-empty-1100x600.png' })
    await empty.getByRole('button', { name: '快速添加常用目录' }).click()
    await expect(page.locator('.start__folder-card')).toHaveCount(5)
  } finally {
    await fixture.cleanup()
  }
})
