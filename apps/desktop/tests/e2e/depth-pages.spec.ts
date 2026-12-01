import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

const EMPTY_ZIP = (() => {
  const b = Buffer.alloc(22)
  b.writeUInt32LE(0x06054b50, 0)
  return b
})()

async function launch(withVars: boolean): Promise<{ page: Page; cleanup: () => Promise<void> }> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-depth-e2e-'))
  const fakeRoot = mkdtempSync(join(tmpdir(), 'vamtidy-depth-root-'))
  if (withVars) {
    const addon = join(fakeRoot, 'AddonPackages')
    mkdirSync(join(addon, 'CreatorA'), { recursive: true })
    writeFileSync(join(addon, 'CreatorA', 'Acme.Tree.1.latest.var'), EMPTY_ZIP)
    writeFileSync(join(addon, 'Acme.Top.1.latest.var'), EMPTY_ZIP)
  }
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
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  return {
    page,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, fakeRoot])
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await page.waitForTimeout(600)
}

test('Var 文件目录树：点击子目录仅显示该目录 VAR，全部目录恢复', async () => {
  const { page, cleanup } = await launch(true)
  try {
    await openRoute(page, 'resources/varfile')
    const tree = page.locator('.var-page__tree-item')
    await expect(tree.filter({ hasText: 'CreatorA' })).toBeVisible()
    // 全部目录 = 2 个 VAR
    await expect(page.locator('.var-card')).toHaveCount(2)
    await tree.filter({ hasText: 'CreatorA' }).click()
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toHaveText(/Acme\.Tree/)
    await tree.filter({ hasText: '全部目录' }).click()
    await expect(page.locator('.var-card')).toHaveCount(2)
  } finally {
    await cleanup()
  }
})

test('合集成员：Var 页加入合集，详情展示并可移除', async () => {
  const { page, cleanup } = await launch(true)
  try {
    await openRoute(page, 'resources/varfile')
    await expect(page.locator('.var-card')).toHaveCount(2)
    const first = page.locator('.var-card').first()
    const filename = await first.getAttribute('title')
    expect(filename).toBeTruthy()
    await first.click()

    await page.getByRole('button', { name: '加入合集' }).click()
    const picker = page.locator('.n-modal').filter({ hasText: '加入合集' })
    await expect(picker).toBeVisible()
    await picker.getByPlaceholder('合集名称').fill('成员合集')
    await picker.getByRole('button', { name: '新建合集' }).click()
    await expect(
      picker.locator('.collection-picker__row').filter({ hasText: '成员合集' }).locator('.n-checkbox')
    ).toHaveClass(/n-checkbox--checked/)
    await picker.getByRole('button', { name: '确定' }).click()
    await expect(picker).toBeHidden()
    await expect(page.getByText(/已新增/)).toBeVisible()

    await openRoute(page, 'resources/collection')
    await page.locator('.collection-page__group').filter({ hasText: '未分组' }).click()
    await expect(page.locator('.collection-card__name')).toHaveText('成员合集')
    await page.locator('.collection-card').click()
    const detail = page.locator('.n-modal').filter({ hasText: '成员合集' })
    await expect(detail.locator('.collection-detail__file')).toHaveText(filename as string)
    await detail.getByRole('button', { name: '移除' }).click()
    await expect(detail.locator('.collection-detail__file')).toHaveCount(0)
    await expect(detail).toContainText('合集中还没有 VAR')
  } finally {
    await cleanup()
  }
})

test('合集分组：新建分组/合集、批量改组、批量删除', async () => {
  const { page, cleanup } = await launch(false)
  try {
    await openRoute(page, 'resources/collection')
    // 新建自定义分组
    await page.getByRole('button', { name: '新建分组' }).click()
    await page.getByPlaceholder('分组名称').fill('我的分组')
    await page.getByRole('button', { name: '确定' }).click()
    await expect(page.locator('.collection-page__group--active')).toHaveText(/我的分组/)
    // 在该分组新建合集
    await page.getByPlaceholder('合集名称').fill('合集1')
    await page.getByRole('button', { name: '新建合集' }).click()
    await expect(page.locator('.collection-card__name')).toHaveText('合集1')
    // 选中并批量改组到未分组
    await page.locator('.collection-card .n-checkbox').click()
    await page.getByRole('button', { name: '批量修改分组' }).click()
    await page.locator('.n-modal .n-base-selection').click()
    await page.locator('.n-base-select-option').filter({ hasText: '未分组' }).click()
    await page.getByRole('button', { name: '确定' }).click()
    // 当前分组（我的分组）应空
    await expect(page.locator('.collection-card')).toHaveCount(0)
    // 切到未分组可见合集1，选中删除
    await page.locator('.collection-page__group').filter({ hasText: '未分组' }).click()
    await expect(page.locator('.collection-card__name')).toHaveText('合集1')
    await page.locator('.collection-card .n-checkbox').click()
    await page.getByRole('button', { name: '批量删除' }).click()
    await expect(page.locator('.collection-card')).toHaveCount(0)
  } finally {
    await cleanup()
  }
})