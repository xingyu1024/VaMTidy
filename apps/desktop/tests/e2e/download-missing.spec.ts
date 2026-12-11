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
import { makeZip } from './zip-fixture'

/**
 * 下载页「检索缺失依赖」标签（对齐 1.2.2 `MissingDependencies`）。
 *
 * 覆盖这轮的实现要点：
 * - 进页面默认扫描范围 = **全部**库目录（原版 `AddonLibraryService.getAll`）；
 * - 扫描结果只保留有缺失依赖的包，按缺失数量降序；
 * - 行内「查看详情」弹出单包缺失清单，可复制/导出；
 * - 选中后「操作选中」下拉出现；「发送到下载模块」跳回包依赖标签。
 */

const MISSING_META = JSON.stringify({
  packageName: 'One',
  creatorName: 'Acme',
  contentList: ['Scene'],
  dependencies: { 'Ghost.A.1': '/Custom/Scene/x.json' }
})

const SATISFIED_META = JSON.stringify({
  packageName: 'Two',
  creatorName: 'Acme',
  contentList: ['Scene'],
  dependencies: { 'Dep.Base.1': '/Custom/Scene/y.json' }
})

const DEP_META = JSON.stringify({ packageName: 'Base', creatorName: 'Dep', contentList: ['Scene'] })

async function launch(): Promise<{
  app: ElectronApplication
  page: Page
  root: string
  cleanup: () => Promise<void>
}> {
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-missing-e2e-'))
  const packages = join(root, 'AddonPackages', 'Alpha')
  mkdirSync(packages, { recursive: true })
  writeFileSync(
    join(packages, 'Acme.One.1.var'),
    makeZip([{ name: 'meta.json', content: MISSING_META }])
  )
  writeFileSync(
    join(packages, 'Acme.Two.1.var'),
    makeZip([{ name: 'meta.json', content: SATISFIED_META }])
  )
  writeFileSync(
    join(packages, 'Dep.Base.1.var'),
    makeZip([{ name: 'meta.json', content: DEP_META }])
  )

  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-missing-e2e-data-'))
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
  return {
    app,
    page,
    root,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, root])
  }
}

/** 深链 `?tab=missing` 必须直接落到「检索缺失依赖」（原版同形跳转链接）。 */
test('下载页深链 ?tab=missing 落到检索缺失依赖标签', async () => {
  const { page, cleanup } = await launch()
  try {
    await page.evaluate(() => {
      window.location.hash = '#/resources/download?tab=missing'
    })
    await expect(page.locator('.missing-deps__toolbar')).toBeVisible({ timeout: 15_000 })
    // 默认扫描范围 = 全部库目录 → 1
    await expect(page.locator('.missing-deps__scope-num')).toHaveText('1')
    // 未扫描时结果卡就是原版大空态
    await expect(page.locator('.missing-deps__empty-title')).toHaveText(
      '点击"开始扫描"来查找缺失依赖的包'
    )
  } finally {
    await cleanup()
  }
})

test('扫描只列出有缺失依赖的包，并可查看单包清单与发送到下载模块', async () => {
  const { page, cleanup } = await launch()
  try {
    // 等启动同步把三个包写进索引
    await expect(page.locator('.app-bottom__count')).not.toHaveText('0', { timeout: 30_000 })
    await page.evaluate(() => {
      window.location.hash = '#/resources/download?tab=missing'
    })

    await page.getByRole('button', { name: '开始扫描' }).click()
    await expect(page.locator('.missing-dep-item')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.locator('.missing-dep-item__name')).toHaveText('Acme.One.1.var')
    await expect(page.locator('.missing-dep-item__count')).toHaveText('1')
    // 筛选类型下拉与目录树就位（原版工具条）
    await expect(page.locator('.missing-deps__category-select')).toBeVisible()
    await expect(page.locator('.missing-deps__folder-select')).toBeVisible()

    // 单包缺失清单弹窗：标题带包名，正文列出依赖
    await page.getByRole('button', { name: '查看详情' }).click()
    const modal = page.locator('.n-modal').filter({ hasText: '缺失依赖 — Acme.One.1.var' })
    await expect(modal).toBeVisible()
    await expect(modal).toContainText('Ghost.A.1')
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()

    // 勾选后批量操作下拉出现（原版「操作选中 (N)」）
    await page.locator('.missing-dep-item__check').click()
    await expect(page.getByRole('button', { name: /操作选中 \(1\)/ })).toBeVisible()

    // 发送到下载模块 → 确认 → 跳回包依赖标签
    await page.getByRole('button', { name: /操作选中 \(1\)/ }).click()
    await page.getByText('发送到下载模块', { exact: true }).click()
    const confirm = page.locator('.n-modal').filter({ hasText: '即将跳转到下载模块' })
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: '前往下载' }).click()
    await expect(page).toHaveURL(/#\/resources\/download\?tab=var/, { timeout: 10_000 })
    // 分析结果显示这一个缺失依赖
    await expect(page.locator('.download__dep-name')).toHaveText(['Ghost.A.1'], { timeout: 20_000 })
  } finally {
    await cleanup()
  }
})
