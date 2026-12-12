import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

/** 1×1 JPEG；验证原版“同名 .jpg → JPEG data URL”语义。 */
const ONE_PIXEL_IMAGE = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==',
  'base64'
)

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
    const fullOption = page.locator('.dep-mode').filter({ hasText: '全开' })
    await expect(fullOption.locator('.n-radio')).toBeVisible()

    await fullOption.locator('.n-radio').click()
    await expect(fullOption.locator('.n-radio')).toHaveClass(/n-radio--checked/)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.locator('.n-message').filter({ hasText: '保存' })).toBeVisible()

    const stored = JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8'))
    expect(stored['dependencies.preciseMode']).toBe('full')

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await openRoute(page, 'more/setting')
    await expect(
      page.locator('.dep-mode').filter({ hasText: '全开' }).locator('.n-radio')
    ).toHaveClass(/n-radio--checked/)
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
    writeFileSync(join(root, 'Saves', 'Presets', 'MissingLook.jpg'), ONE_PIXEL_IMAGE)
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
    // 同名 .jpg 经主进程 nativeImage 转成 JPEG data URL 后显示在卡片上
    await expect(missing.locator('.preset__thumb-img')).toHaveAttribute(
      'src',
      /^data:image\/jpeg;base64,/
    )
    await expect(complete.locator('.preset__thumb-empty')).toBeVisible()

    await page.locator('.preset__only-missing').click()
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('MissingLook')

    await page.locator('.preset__only-missing').click()
    await page.locator('.preset__views button[aria-label="列表视图"]').click()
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

    await page.locator('.preset__views button[aria-label="列表视图"]').click()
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

test('O-10：缺失依赖悬停列出前 5 个并可查看完整清单', async () => {
  const { page, root, cleanup } = await launch()
  try {
    mkdirSync(join(root, 'Saves', 'Presets'), { recursive: true })
    // 7 个缺失依赖：浮层只列前 5 个，其余走「查看全部」
    const deps = Array.from({ length: 7 }, (_, i) => `Creator.Missing${i + 1}.1:/x`)
    // 依赖提取只认 `"dependencies"` 之后（或全文）的 `作者.包名.版本` 字面量
    writeFileSync(
      join(root, 'Saves', 'Presets', 'ManyMissing.vap'),
      JSON.stringify({
        atom: deps[0],
        dependencies: Object.fromEntries(deps.map((dep, i) => [`dep${i}`, dep]))
      })
    )

    await openRoute(page, 'resources/preset')
    const card = page.locator('.preset__card').filter({ hasText: 'ManyMissing' })
    await expect(card).toContainText('缺 7')

    // 依赖扫描完成后卡片列表会重建，先等首轮解析落定再悬停，
    // 否则浮层随卡片重渲染被卸载（element detached）。
    await page.waitForTimeout(800)
    await card.locator('.deps-missing').hover()
    const popover = page.locator('.n-popover').filter({ hasText: '缺失依赖 7 个' })
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(popover.locator('.deps-missing__row')).toHaveCount(5)
    await expect(popover).toContainText('Creator.Missing1.1')
    await expect(popover).toContainText('另有 2 个未显示')

    // 查看全部 → 弹窗列出完整清单
    await popover.getByRole('button', { name: '查看全部' }).click()
    const modal = page.locator('.n-modal').filter({ hasText: '缺失依赖清单' })
    await expect(modal).toBeVisible()
    await expect(modal.locator('.preset__missing-list li')).toHaveCount(7)
    await expect(modal).toContainText('Creator.Missing7.1')
  } finally {
    await cleanup()
  }
})
