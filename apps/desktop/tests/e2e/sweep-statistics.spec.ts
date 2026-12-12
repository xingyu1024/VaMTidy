import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

interface Fixture {
  app: ElectronApplication
  page: Page
  root: string
  userDataDir: string
  cleanup: () => Promise<void>
}

async function launch(
  files: ReadonlyArray<{ path: string; content?: string }> = [],
  theme: 'dark' | 'light' = 'dark'
): Promise<Fixture> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-sweep-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-sweep-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  for (const file of files) {
    const target = join(root, file.path)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, file.content ?? '')
  }
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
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
  await browserWindow.evaluate((window) => window.setContentSize(1100, 600))

  return {
    app,
    page,
    root,
    userDataDir,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, root])
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await expect(page).toHaveURL(new RegExp(`#/${route}$`))
}

async function confirmDeletion(page: Page): Promise<void> {
  await page.getByRole('button', { name: '删除所选', exact: true }).click()
  const dialog = page.locator('.n-dialog')
  // D-67：删除进回收站且可恢复，确认文案不再是「不可撤销」
  await expect(dialog).toContainText('移至回收站')
  await dialog.getByRole('button', { name: '删除', exact: true }).click()
}

test('递归扫描识别重复，切换保留项后仅删除组内其他文件', async () => {
  const fixture = await launch(
    [
      { path: 'AddonPackages/Acme.Package.2.var', content: 'same' },
      { path: 'AddonPackages/Nested/Acme.Package.10.latest.var', content: 'same' },
      { path: 'AddonPackages/Beta.Conflict.1.var', content: 'one' },
      { path: 'AddonPackages/Nested/Beta.Conflict.2.var', content: 'different-size' }
    ],
    'light'
  )

  try {
    await openRoute(fixture.page, 'resources/sweep')
    await fixture.page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    const groups = fixture.page.locator('.sweep__morph')
    await expect(groups).toHaveCount(2)
    await expect(groups.filter({ hasText: 'Acme.Package' })).toContainText('内容相同')
    await expect(groups.filter({ hasText: 'Beta.Conflict' })).toContainText('内容冲突')

    const acme = groups.filter({ hasText: 'Acme.Package' })
    await acme.locator('.sweep__morph-main').click()
    const newest = acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.10.latest.var' })
    const older = acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.2.var' })
    // D-68：逐文件勾选（1.2.2 DeleteBatch），不再有保留项单选 / 组级 checkbox
    await older.locator('.n-checkbox').click()
    await expect(older.locator('.n-checkbox')).toHaveClass(/n-checkbox--checked/)
    await expect(newest.locator('.n-checkbox')).not.toHaveClass(/n-checkbox--checked/)

    await expect(fixture.page.locator('.sweep__summary')).toContainText('将删除 1 个文件')
    await confirmDeletion(fixture.page)
    await expect(groups).toHaveCount(1)
    expect(existsSync(join(fixture.root, 'AddonPackages/Acme.Package.2.var'))).toBe(false)
    expect(existsSync(join(fixture.root, 'AddonPackages/Nested/Acme.Package.10.latest.var'))).toBe(
      true
    )

    const overflow = await fixture.page.locator('.app-content').evaluate((element) => ({
      x: element.scrollWidth - element.clientWidth,
      y: getComputedStyle(element).overflowY
    }))
    expect(overflow.x).toBeLessThanOrEqual(1)
    expect(['hidden', 'clip']).toContain(overflow.y)
    await expect(fixture.page.locator('html')).toHaveAttribute('data-theme', 'light')
  } finally {
    await fixture.cleanup()
  }
})

test('自动选择按保存目录改写保留项并勾选组（A5）', async () => {
  const fixture = await launch([
    { path: 'AddonPackages/Acme.Package.2.var', content: 'same' },
    { path: 'AddonPackages/_keep/Acme.Package.10.var', content: 'same' }
  ])
  try {
    const { page, root } = fixture
    await openRoute(page, 'resources/sweep')
    await page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    const groups = page.locator('.sweep__morph')
    await expect(groups).toHaveCount(1)

    const acme = groups.filter({ hasText: 'Acme.Package' })
    await acme.locator('.sweep__morph-main').click()

    // 添加保存目录 `_keep`，跑自动选择（U23 起收在「选择规则」弹窗里）
    const saveDir = join(root, 'AddonPackages', '_keep')
    await page.getByRole('button', { name: '选择规则' }).click()
    const rules = page.locator('.n-modal').filter({ hasText: '选择规则' })
    const saveSection = rules.getByText('保存目录（优先保留）')
    const saveInput = saveSection.locator('..').locator('input')
    await saveInput.fill(saveDir)
    await saveSection.locator('..').getByRole('button', { name: '添加' }).click()
    await rules.getByRole('button', { name: '自动选择保留项' }).click()

    // 自动选择保留保存目录里的那份，只勾选其余待删文件
    const kept = acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.10.var' })
    const doomed = acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.2.var' })
    await expect(kept.locator('.n-checkbox')).not.toHaveClass(/n-checkbox--checked/)
    await expect(doomed.locator('.n-checkbox')).toHaveClass(/n-checkbox--checked/)
    await expect(page.locator('.sweep__summary')).toContainText('将删除 1 个文件')

    // 偏好落 localStorage：重新进入页面后保存目录还在（打开规则弹窗核对）
    await openRoute(page, 'resources/varfile')
    await openRoute(page, 'resources/sweep')
    await page.getByRole('button', { name: '选择规则' }).click()
    await expect(
      page.locator('.n-modal .sweep__dir-path').filter({ hasText: '_keep' })
    ).toHaveCount(1)
  } finally {
    await fixture.cleanup()
  }
})

test('批量删除逐项返回结果并从扫描缓存移除', async () => {
  const fixture = await launch([
    { path: 'AddonPackages/Acme.First.1.var', content: 'first' },
    { path: 'AddonPackages/Acme.First.2.var', content: 'first' },
    { path: 'AddonPackages/Beta.Second.1.var', content: 'second' },
    { path: 'AddonPackages/Beta.Second.2.var', content: 'second' }
  ])

  try {
    await openRoute(fixture.page, 'resources/sweep')
    await fixture.page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    const groups = fixture.page.locator('.sweep__morph')
    await expect(groups).toHaveCount(2)
    const acmeGroup = groups.filter({ hasText: 'Acme.First' })
    await acmeGroup.locator('.sweep__morph-main').click()
    await acmeGroup
      .locator('.sweep__occ')
      .filter({ hasText: 'Acme.First.1.var' })
      .locator('.n-checkbox')
      .click()
    const betaGroup = groups.filter({ hasText: 'Beta.Second' })
    await betaGroup.locator('.sweep__morph-main').click()
    await betaGroup
      .locator('.sweep__occ')
      .filter({ hasText: 'Beta.Second.1.var' })
      .locator('.n-checkbox')
      .click()
    await expect(fixture.page.locator('.sweep__summary')).toContainText('将删除 2 个文件')

    const firstPath = join(fixture.root, 'AddonPackages/Beta.Second.1.var')
    await confirmDeletion(fixture.page)

    // D-67：进回收站而不是永久删除；两个文件都应成功
    await expect(
      fixture.page.locator('.n-message').filter({ hasText: '已将 2 个文件移至回收站' })
    ).toBeVisible()
    expect(existsSync(firstPath)).toBe(false)
    expect(existsSync(join(fixture.root, 'AddonPackages/Beta.Second.2.var'))).toBe(true)
    expect(existsSync(join(fixture.root, 'AddonPackages/Acme.First.1.var'))).toBe(false)
    // 每组各删一份后不再构成重复组
    await expect(groups.filter({ hasText: 'Beta.Second' })).toHaveCount(0)
    await expect(groups.filter({ hasText: 'Acme.First' })).toHaveCount(0)
  } finally {
    await fixture.cleanup()
  }
})

test('扫描可取消且取消后不发布部分结果', async () => {
  const fixture = await launch()
  try {
    for (let index = 0; index < 120; index += 1) {
      mkdirSync(join(fixture.root, 'AddonPackages', `Folder${index}`), { recursive: true })
    }
    await openRoute(fixture.page, 'resources/sweep')
    const scanButton = fixture.page.getByRole('button', { name: '开始扫描', exact: true }).first()
    await scanButton.click()
    const progress = fixture.page.locator('.task-progress')
    await expect(progress).toBeVisible()
    await progress.getByRole('button', { name: '停止扫描', exact: true }).click()
    await expect(progress).toHaveCount(0)
    await expect(scanButton).not.toHaveClass(/n-button--loading/)
    await expect(fixture.page.locator('.sweep__morph')).toHaveCount(0)
    await expect(fixture.page.locator('.sweep__empty-hero')).toContainText(
      '点击「开始扫描」来查找重复包'
    )
  } finally {
    await fixture.cleanup()
  }
})

test('统计页复用扫描结果并随清理更新真实指标', async () => {
  const fixture = await launch([
    { path: 'AddonPackages/Acme.Package.1.var', content: '1234567890' },
    { path: 'AddonPackages/Nested/Acme.Package.2.var', content: '1234567890' },
    { path: 'AddonPackages/Beta.Other.1.var', content: '12345' }
  ])

  try {
    await openRoute(fixture.page, 'launch/dataStatistics')
    const kpis = fixture.page.locator('.stats__kpi')
    await expect(kpis).toHaveCount(3)
    await expect(kpis.filter({ hasText: '总资源包数' })).toContainText('3')
    // 非 zip 夹具全部解析失败：健康度环中心显示异常数与占比，分解出「解析失败」
    await expect(fixture.page.locator('.stats__gauge-count')).toContainText('3')
    await expect(fixture.page.locator('.stats__break-row')).toContainText('解析失败')

    // 资源分析标签页：作者排行、多版本包表、热门依赖卡都在（原版四卡）
    await fixture.page.locator('.stats__tabs .n-tabs-tab').filter({ hasText: '资源分析' }).click()
    await expect(fixture.page.locator('.stats__rank-list')).toContainText('Acme')
    await expect(fixture.page.locator('.stats__version-list')).toContainText('Acme.Package')
    await expect(fixture.page.locator('.stats__version-list')).toContainText('2')
    await expect(fixture.page.getByText('热门依赖 TOP 15', { exact: true })).toBeVisible()

    await openRoute(fixture.page, 'resources/sweep')
    await fixture.page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    const acme = fixture.page.locator('.sweep__morph').filter({ hasText: 'Acme.Package' })
    await expect(acme).toBeVisible()
    await acme.locator('.sweep__morph-main').click()
    // 只删一份：删光整组会触发「删除后会缺失依赖包」保护（同名包剩余 0 份）
    await acme.locator('.sweep__occ .n-checkbox').first().click()
    await expect(fixture.page.locator('.sweep__summary')).toContainText('将删除 1 个文件')
    await confirmDeletion(fixture.page)
    await expect(acme).toHaveCount(0)

    await openRoute(fixture.page, 'launch/dataStatistics')
    await expect(kpis.filter({ hasText: '总资源包数' })).toContainText('2')
    await expect(fixture.page.locator('.stats__gauge-count')).toContainText('2')
  } finally {
    await fixture.cleanup()
  }
})

test('变形页扫描含变形的包并查看明细（A6）', async () => {
  const fixture = await launch()
  try {
    const { page } = fixture
    const { writeFileSync: write } = await import('node:fs')
    const { makeZip } = await import('./zip-fixture')
    write(
      join(fixture.root, 'AddonPackages', 'Acme.Morphs.1.var'),
      makeZip([
        { name: 'meta.json', content: '{}' },
        {
          name: 'Custom/Atom/Person/Morphs/female/Face.vmi',
          content: JSON.stringify({ id: 'Face', displayName: 'Face' })
        },
        { name: 'Custom/Atom/Person/Morphs/female/Face.vmb', content: 'bin' },
        {
          name: 'Custom/Atom/Person/Morphs/male/Jaw.vmi',
          content: JSON.stringify({ id: 'Jaw' })
        }
      ])
    )
    // 含变形 + 服饰的包：不是纯变形包
    write(
      join(fixture.root, 'AddonPackages', 'Beta.Mixed.1.var'),
      makeZip([
        { name: 'meta.json', content: '{}' },
        { name: 'Custom/Atom/Person/Morphs/female/Extra.vmi', content: '{}' },
        { name: 'Custom/Clothing/Female/Beta/Dress/tex.png', content: 'png' }
      ])
    )
    // 不含变形的包：不该出现
    write(
      join(fixture.root, 'AddonPackages', 'Gamma.Plain.1.var'),
      makeZip([{ name: 'meta.json', content: '{}' }])
    )

    await openRoute(page, 'resources/sweep')
    await page.locator('.sweep__tabs .n-tabs-tab').filter({ hasText: '整理变形' }).click()
    // 阈值最小值 1；测试数据量小，需要把默认 300 调低
    await page.locator('.morph-sweep__threshold input').fill('1')
    await page.locator('.morph-sweep__threshold input').press('Enter')
    await page
      .locator('.morph-sweep__pane')
      .first()
      .getByRole('button', { name: '开始扫描' })
      .click()

    const rows = page.locator('.morph-row')
    await expect(rows).toHaveCount(2, { timeout: 20_000 })

    // 纯变形包有标记；混合包没有
    await expect(rows.filter({ hasText: 'Acme.Morphs.1.var' })).toContainText('纯 Morph 包')
    await expect(rows.filter({ hasText: 'Beta.Mixed.1.var' })).not.toContainText('纯 Morph 包')

    // 「查看变形」打开明细弹窗；成对 .vmi/.vmb 只列一条
    const acme = rows.filter({ hasText: 'Acme.Morphs.1.var' })
    await acme.getByRole('button', { name: '查看变形' }).click()
    const detail = page.locator('.n-modal').filter({ hasText: '变形明细 - Acme.Morphs.1.var' })
    await expect(detail).toBeVisible()
    await expect(detail.locator('.morph-item')).toHaveCount(2)
    await expect(detail.locator('.morph-item').filter({ hasText: 'Face' })).toContainText('女性')
    await expect(detail.locator('.morph-item').filter({ hasText: 'Jaw' })).toContainText('男性')
  } finally {
    await fixture.cleanup()
  }
})

test('趋势洞察：按 meta.json 创建时间画增长并列出最近动态', async () => {
  const fixture = await launch([
    { path: 'AddonPackages/Acme.A.1.var', content: 'a' },
    { path: 'AddonPackages/Beta.B.1.var', content: 'b' }
  ])
  try {
    const { page } = fixture
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs .n-tabs-tab').filter({ hasText: '趋势洞察' }).click()
    await expect(page.locator('.stats__chart')).toBeVisible()
    await expect(page.locator('.stats__timeline')).toContainText('Acme.A.1')

    // 新增包后重新进页：索引同步把新包写进库，最近动态出现它
    const { writeFileSync: write } = await import('node:fs')
    write(join(fixture.root, 'AddonPackages', 'Gamma.C.1.var'), 'c')
    // 等文件监听把新包写进索引，否则统计页读到的是写入前的库
    await expect(page.locator('.app-bottom__count')).toHaveText('3', { timeout: 30_000 })
    await openRoute(page, 'resources/sweep')
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs .n-tabs-tab').filter({ hasText: '趋势洞察' }).click()
    await expect(page.locator('.stats__timeline')).toContainText('Gamma.C.1')
  } finally {
    await fixture.cleanup()
  }
})

test('评分标注：打分后重载仍在（B5）', async () => {
  const fixture = await launch([
    { path: 'AddonPackages/Acme.Rated.1.var', content: 'a' },
    { path: 'AddonPackages/Beta.Other.1.var', content: 'b' }
  ])
  try {
    const { page } = fixture
    await openRoute(page, 'resources/sweep')
    await page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs .n-tabs-tab').filter({ hasText: '评分标注' }).click()
    await expect(page.locator('.stats__rating-layout')).toContainText('未评分')

    // 直接写一条评分记录（UI 的星级控件在表格行里，逐星点击在 E2E 里不稳定）
    await page.evaluate(async () => {
      const request = indexedDB.open('CollectionDatabase')
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const transaction = database.transaction('varAnnotationTable', 'readwrite')
      transaction.objectStore('varAnnotationTable').put({
        filename: 'Acme.Rated.1.var',
        rating: 4,
        updatedAt: Date.now()
      })
      await new Promise<void>((resolve) => {
        transaction.oncomplete = () => resolve()
      })
      database.close()
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs .n-tabs-tab').filter({ hasText: '评分标注' }).click()
    await expect(page.locator('.stats__rating-layout')).toContainText('已评分')
    await expect(page.locator('.stats__rating-layout .stats__ring-total')).toContainText('1')
    await expect(page.locator('.stats__rating-layout .stats__legend-card').nth(1)).toContainText(
      '1'
    )
  } finally {
    await fixture.cleanup()
  }
})
