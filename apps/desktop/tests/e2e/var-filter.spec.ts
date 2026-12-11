import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup, switchToVarGridView } from './helpers'
import { makeZip } from './zip-fixture'

/**
 * Var 页富筛选（D-24）：合集 / 收藏 / 隐藏 / 异常 / 内容类型。
 *
 * 用真实 meta.json 造 3 个包（Clothing / Scene / 坏包），再写 .fav / .hide
 * 旁车，确保筛选读的是 `PackageDatabase` 与 `AddonPackagesFilePrefs` 的真实数据。
 */

const EMPTY_ZIP = (() => {
  const b = Buffer.alloc(22)
  b.writeUInt32LE(0x06054b50, 0)
  return b
})()

async function launch(): Promise<{
  app: Awaited<ReturnType<typeof electron.launch>>
  page: Page
  root: string
  cleanup: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-filter-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-filter-root-'))
  const addon = join(root, 'AddonPackages')
  mkdirSync(addon, { recursive: true })
  writeFileSync(
    join(addon, 'CreatorA.Clothing.1.var'),
    makeZip([
      {
        name: 'meta.json',
        content: JSON.stringify({
          packageName: 'Clothing',
          creatorName: 'CreatorA',
          contentList: ['Clothing'],
          dependencies: {}
        })
      },
      // 展示分类由包内条目路径判定（原版口径）：`Custom/Clothing/**` → 服饰
      { name: 'Custom/Clothing/Item/item.vam', content: 'x' }
    ])
  )
  writeFileSync(
    join(addon, 'CreatorB.Scene.1.var'),
    makeZip([
      {
        name: 'meta.json',
        content: JSON.stringify({
          packageName: 'Scene',
          creatorName: 'CreatorB',
          contentList: ['Scene'],
          dependencies: {}
        })
      },
      { name: 'Saves/scene/Demo.json', content: '{}' }
    ])
  )
  writeFileSync(join(addon, 'CreatorC.Broken.1.var'), EMPTY_ZIP)
  const prefs = join(root, 'AddonPackagesFilePrefs')
  mkdirSync(prefs, { recursive: true })
  writeFileSync(join(prefs, 'CreatorA.Clothing.1.var.fav'), '')
  writeFileSync(join(prefs, 'CreatorB.Scene.1.var.hide'), '')
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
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
  return { app, page, root, cleanup: () => shutdownAndCleanup(app, [userDataDir, root]) }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await page.waitForTimeout(600)
}

async function openAdvanced(page: Page): Promise<ReturnType<Page['locator']>> {
  await page.getByRole('button', { name: /高级筛选/ }).click()
  const modal = page.locator('.n-modal').filter({ hasText: '高级筛选' })
  await expect(modal).toBeVisible()
  return modal
}

/**
 * 原版高级筛选没有 footer（改动即时生效），关窗只能点右上 ×。
 * 先按 Escape 收起可能展开的下拉，再点 × 关掉卡片。
 */
async function closeAdvanced(page: Page): Promise<void> {
  const modal = page.locator('.n-modal').filter({ hasText: '高级筛选' })
  // 第一次 Escape 收起展开的下拉，第二次才关弹窗；弹窗已关就不要再按。
  for (let attempt = 0; attempt < 3 && (await modal.isVisible()); attempt += 1) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
  }
  await expect(modal).toBeHidden()
}

async function selectOption(
  page: Page,
  trigger: ReturnType<Page['locator']>,
  label: string
): Promise<void> {
  await trigger.click()
  await page.locator('.n-base-select-option').filter({ hasText: label }).click()
}

test('Var 富筛选：收藏/隐藏/异常/类型/合集叠加生效', async () => {
  const { page, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(3, { timeout: 20_000 })
    await page.waitForTimeout(500)

    // 原版高级筛选：筛选类型 / 排除类型 / 用户偏好（收藏·隐藏·文件状态），即时生效、无 footer。
    // 收藏筛选
    let modal = await openAdvanced(page)
    await selectOption(
      page,
      modal.locator('.var-filter-form__pref .n-base-selection').nth(0),
      '已收藏'
    )
    await closeAdvanced(page)
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toContainText('Clothing')

    // 清除全部筛选
    await page.getByRole('button', { name: '清除全部筛选' }).click()
    await expect(page.locator('.var-card')).toHaveCount(3)

    // 隐藏筛选
    modal = await openAdvanced(page)
    await selectOption(
      page,
      modal.locator('.var-filter-form__pref .n-base-selection').nth(1),
      '已隐藏'
    )
    await closeAdvanced(page)
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toContainText('Scene')
    await page.getByRole('button', { name: '清除全部筛选' }).click()

    // 异常包筛选（用户偏好第三列「文件状态」）
    modal = await openAdvanced(page)
    await selectOption(
      page,
      modal.locator('.var-filter-form__pref .n-base-selection').nth(2),
      '仅异常'
    )
    await closeAdvanced(page)
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toContainText('Broken')
    await page.getByRole('button', { name: '清除全部筛选' }).click()

    // 筛选类型 = 原版 7 项展示分类（外观/服饰/发型/场景/插件/姿势/资产，无「其他」）
    modal = await openAdvanced(page)
    const typeSelect = modal.locator('.var-filter-form__field .n-base-selection').nth(0)
    await typeSelect.click()
    await expect(page.locator('.n-base-select-option')).toHaveText([
      '外观',
      '服饰',
      '发型',
      '场景',
      '插件',
      '姿势',
      '资产'
    ])
    await page
      .locator('.n-base-select-option')
      .filter({ hasText: /^服饰$/ })
      .click()
    await page.keyboard.press('Escape')
    // 多选取并集：服饰 + 场景 → 两个包
    await selectOption(
      page,
      modal.locator('.var-filter-form__field .n-base-selection').nth(0),
      '场景'
    )
    await closeAdvanced(page)
    await expect(page.locator('.var-card')).toHaveCount(2)
    // 排除类型：排除服饰后只剩场景
    modal = await openAdvanced(page)
    await selectOption(
      page,
      modal.locator('.var-filter-form__field .n-base-selection').nth(1),
      '服饰'
    )
    await closeAdvanced(page)
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toContainText('Scene')
    await page.getByRole('button', { name: '清除全部筛选' }).click()

    // 加入合集后按合集筛选
    // U24：点卡片打开详情抽屉，勾选走左上勾选框
    await page
      .locator('.var-card')
      .filter({ hasText: 'Clothing' })
      .locator('.var-card__check .n-checkbox')
      .click()
    await page.getByRole('button', { name: '加入合集' }).click()
    const picker = page.locator('.n-modal').filter({ hasText: '加入合集' })
    await picker.getByPlaceholder('合集名称').fill('筛选合集')
    await picker.getByRole('button', { name: '新建', exact: true }).click()
    await picker.getByRole('button', { name: '确定' }).click()
    await expect(picker).toBeHidden()
    await selectOption(
      page,
      page.locator('.var-page__collection-filter .n-base-selection'),
      '示例合集 / 筛选合集'
    )
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toContainText('Clothing')

    // 导出入口与依赖选项可见；不点确认，避免打开原生目录选择器。
    await expect(page.getByRole('button', { name: '从预设选择' })).toBeVisible()
    await page.locator('.var-card').first().locator('.var-card__check .n-checkbox').click()
    await page.getByRole('button', { name: '导出' }).click()
    const exportModal = page.locator('.n-modal').filter({ hasText: '导出所选包' })
    await expect(exportModal).toBeVisible()
    await expect(exportModal).toContainText('带上依赖')
    await exportModal.getByRole('button', { name: '取消' }).click()
    await expect(exportModal).toBeHidden()
  } finally {
    await cleanup()
  }
})

test('导出：主进程弹目录选择器，复制选中 VAR 到库外目录', async () => {
  const { app, page, root, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(3, { timeout: 20_000 })
    const clothing = page.locator('.var-card').filter({ hasText: 'Clothing' })
    await clothing.locator('.var-card__check .n-checkbox').click()
    // 勾选生效后再开导出弹窗（否则导出按钮仍禁用，弹窗不会出现）
    await expect(clothing.locator('.var-card__check .n-checkbox')).toHaveClass(
      /n-checkbox--checked/
    )

    const exportDir = mkdtempSync(join(tmpdir(), 'vamtidy-export-'))
    await app.evaluate(({ dialog }, target) => {
      const dialogApi = dialog as unknown as {
        showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>
      }
      dialogApi.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, exportDir)

    await page.getByRole('button', { name: '导出' }).click()
    const modal = page.locator('.n-modal').filter({ hasText: '导出所选包' })
    await expect(modal).toBeVisible()
    // 原版导出弹窗自带「目标路径 + 选择...」，先选目录再开始复制
    await modal.getByRole('button', { name: '选择...' }).click()
    await expect(modal.getByPlaceholder('请选择目标文件夹...')).toHaveValue(exportDir)
    await modal.getByRole('button', { name: '开始复制' }).click()
    await expect(modal).toBeHidden()
    await expect(page.getByText('已导出 1 个 VAR')).toBeVisible()

    const exported = join(exportDir, 'CreatorA.Clothing.1.var')
    expect(existsSync(exported)).toBe(true)
    expect(existsSync(join(root, 'AddonPackages', 'CreatorA.Clothing.1.var'))).toBe(true)
  } finally {
    await cleanup()
  }
})
