import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

async function launch(
  config: Record<string, unknown> = {},
  createRoot = true
): Promise<{
  app: ElectronApplication
  page: Page
  userDataDir: string
  root: string
  cleanup: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-deps-e2e-'))
  const root = createRoot ? mkdtempSync(join(tmpdir(), 'vamtidy-deps-root-')) : ''
  if (root) mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      ...(root ? { 'app.gameRoots': [root], 'app.activeGameRoot': root } : {}),
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN',
      ...config
    })
  )
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  return {
    app,
    page,
    userDataDir,
    root,
    cleanup: async () => {
      await shutdownAndCleanup(app, [userDataDir, root])
    }
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await expect(page).toHaveURL(new RegExp(`#/${route}$`))
}

test('依赖扫描三态设置可保存并在重启后保留', async () => {
  const { page, userDataDir, cleanup } = await launch({ 'dependencies.preciseMode': false })
  try {
    await openRoute(page, 'more/setting')
    const select = page.locator('.field--top .n-select')
    await expect(select.locator('.n-base-selection-label')).toContainText('自动（推荐）')

    await select.click()
    await page.locator('.n-base-select-option').filter({ hasText: '完整扫描' }).click()
    await expect(select.locator('.n-base-selection-label')).toContainText('完整扫描')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.locator('.n-message').filter({ hasText: '保存' })).toBeVisible()

    const stored = JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8'))
    expect(stored['dependencies.preciseMode']).toBe('full')

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await openRoute(page, 'more/setting')
    await expect(page.locator('.field--top .n-base-selection-label')).toContainText('完整扫描')
  } finally {
    await cleanup()
  }
})

test('预设页展示真实依赖比对并筛选缺失项', async () => {
  const { page, root, cleanup } = await launch()
  try {
    mkdirSync(join(root, 'Saves', 'Presets'), { recursive: true })
    mkdirSync(join(root, 'Saves', 'Scenes'), { recursive: true })
    writeFileSync(
      join(root, 'Saves', 'Presets', 'MissingLook.vap'),
      '{"atom":"Creator.Installed.latest:/x","atom":"Creator.Missing.2:/y"}'
    )
    writeFileSync(
      join(root, 'Saves', 'Scenes', 'CompleteScene.json'),
      '{"dependencies":{"Creator.SceneDep.min10":"/x"}}'
    )
    writeFileSync(join(root, 'AddonPackages', 'Creator.Installed.1.latest.var'), '')
    writeFileSync(join(root, 'AddonPackages', 'Creator.SceneDep.3.var'), '')

    await openRoute(page, 'resources/preset')
    const cards = page.locator('.preset__card')
    await expect(cards).toHaveCount(2)
    const missing = cards.filter({ hasText: 'MissingLook' })
    const complete = cards.filter({ hasText: 'CompleteScene' })
    await expect(missing).toContainText('缺 1')
    await expect(complete).not.toContainText('缺 1')

    await page.locator('.preset__toolbar .n-checkbox').click()
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('MissingLook')

    await page.locator('.preset__toolbar .n-checkbox').click()
    await page.locator('.preset__toolbar button').filter({ hasText: '列表视图' }).click()
    const table = page.locator('.preset__body .n-data-table')
    await expect(table).toBeVisible()
    await expect(table).toContainText('MissingLook')
    await expect(table).toContainText('CompleteScene')
    await expect(table).toContainText('完整')
  } finally {
    await cleanup()
  }
})

test('关闭依赖扫描时预设页显示未扫描而非完整', async () => {
  const { page, root, cleanup } = await launch({ 'dependencies.preciseMode': 'off' })
  try {
    mkdirSync(join(root, 'Saves', 'Presets'), { recursive: true })
    writeFileSync(
      join(root, 'Saves', 'Presets', 'Unscanned.vap'),
      '{"atom":"Creator.Missing.2:/y"}'
    )

    await openRoute(page, 'resources/preset')
    const card = page.locator('.preset__card')
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('未扫描')
    await expect(card).not.toContainText('缺 1')

    await page.locator('.preset__toolbar button').filter({ hasText: '列表视图' }).click()
    const table = page.locator('.preset__body .n-data-table')
    await expect(table).toContainText('未扫描')
    await expect(table).not.toContainText('完整')
  } finally {
    await cleanup()
  }
})

test('空库根显示预设空态并可重新扫描', async () => {
  const { page, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/preset')
    await expect(page.locator('.preset__body .empty-state')).toContainText('还没有扫描到预设')
    await page.locator('.preset__rescan').click()
    await expect(page.locator('.preset__body .empty-state')).toBeVisible()
    await expect(page.locator('.preset__rescan')).not.toHaveClass(/n-button--loading/)
  } finally {
    await cleanup()
  }
})
