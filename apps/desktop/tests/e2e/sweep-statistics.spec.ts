import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  await expect(dialog).toContainText('此操作不可撤销')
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
    await expect(newest).toHaveAttribute('aria-pressed', 'true')
    await older.click()
    await expect(older).toHaveAttribute('aria-pressed', 'true')
    await expect(newest).toHaveAttribute('aria-pressed', 'false')

    await acme.locator('.sweep__morph-check').click()
    await expect(fixture.page.locator('.sweep__summary')).toContainText('将删除 1 个文件')
    await confirmDeletion(fixture.page)
    await expect(groups).toHaveCount(1)
    expect(existsSync(join(fixture.root, 'AddonPackages/Acme.Package.2.var'))).toBe(true)
    expect(existsSync(join(fixture.root, 'AddonPackages/Nested/Acme.Package.10.latest.var'))).toBe(
      false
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

    // 先手动把保留项设成不在保存目录里的那份，确认自动选择会改回来
    const acme = groups.filter({ hasText: 'Acme.Package' })
    await acme.locator('.sweep__morph-main').click()
    await acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.2.var' }).click()

    // 添加保存目录 `_keep`，跑自动选择（U23 起收在「选择规则」弹窗里）
    const saveDir = join(root, 'AddonPackages', '_keep')
    await page.getByRole('button', { name: '选择规则' }).click()
    const rules = page.locator('.n-modal').filter({ hasText: '选择规则' })
    const saveSection = rules.getByText('保存目录（优先保留）')
    const saveInput = saveSection.locator('..').locator('input')
    await saveInput.fill(saveDir)
    await saveSection.locator('..').getByRole('button', { name: '添加' }).click()
    await rules.getByRole('button', { name: '自动选择保留项' }).click()

    // 保留项变成保存目录里的那份，并且组被勾选
    await expect(
      acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.10.var' })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      acme.locator('.sweep__occ').filter({ hasText: 'Acme.Package.2.var' })
    ).toHaveAttribute('aria-pressed', 'false')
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

test('批量删除逐项返回结果，失败项保留在扫描缓存中', async () => {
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
    const checkboxes = groups.locator('.sweep__morph-check')
    await checkboxes.nth(0).click()
    await checkboxes.nth(1).click()

    const failedPath = join(fixture.root, 'AddonPackages/Beta.Second.1.var')
    rmSync(failedPath)
    mkdirSync(failedPath)
    await confirmDeletion(fixture.page)

    await expect(
      fixture.page.locator('.n-message').filter({ hasText: '已删除 1 个文件，1 个文件删除失败' })
    ).toBeVisible()
    expect(existsSync(failedPath)).toBe(true)
    expect(existsSync(join(fixture.root, 'AddonPackages/Beta.Second.2.var'))).toBe(true)
    expect(existsSync(join(fixture.root, 'AddonPackages/Acme.First.1.var'))).toBe(false)
    await expect(groups.filter({ hasText: 'Beta.Second' })).toHaveCount(1)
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
    await expect(fixture.page.locator('.stats__progress')).toHaveCount(0)
    const kpis = fixture.page.locator('.stats__kpi')
    await expect(kpis.filter({ hasText: 'VAR 总数' })).toContainText('3')
    // 创作者数 / 重复占用 / 健康分口径从 KPI 行移入概况卡补充行（原版 3 个 KPI）
    await expect(fixture.page.locator('.stats__creators')).toContainText('2')
    await expect(fixture.page.locator('.stats__duplicate')).toContainText('10B')
    await expect(fixture.page.locator('.stats__health-copy')).toContainText('不代表依赖完整性')

    // 资源分析标签页：作者排行与多版本包表
    await fixture.page.getByRole('tab', { name: '资源分析' }).click()
    await expect(fixture.page.locator('.stats__rank-list')).toContainText('Acme')
    await expect(fixture.page.locator('.stats__version-list')).toContainText('2 / 1')

    await openRoute(fixture.page, 'resources/sweep')
    await fixture.page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    const acme = fixture.page.locator('.sweep__morph').filter({ hasText: 'Acme.Package' })
    await expect(acme).toBeVisible()
    await acme.locator('.sweep__morph-check').click()
    await confirmDeletion(fixture.page)
    await expect(acme).toHaveCount(0)

    await openRoute(fixture.page, 'launch/dataStatistics')
    await expect(fixture.page.locator('.stats__progress')).toHaveCount(0)
    await expect(kpis.filter({ hasText: 'VAR 总数' })).toContainText('2')
    await expect(fixture.page.locator('.stats__duplicate')).toContainText('0 B')
  } finally {
    await fixture.cleanup()
  }
})

test('变形页扫描含变形的包并展开条目（A6）', async () => {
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
    // U23：变形标签的扫描按钮与原版一致，文案「开始扫描」；阈值默认 300，测试数据量小需置 0
    await page.locator('.sweep__threshold input').fill('0')
    await page.locator('.sweep__threshold input').press('Enter')
    await page.getByRole('button', { name: '开始扫描' }).click()

    const rows = page.locator('.sweep__morph')
    await expect(rows).toHaveCount(2)

    // 纯变形包有标记；混合包没有
    await expect(rows.filter({ hasText: 'Acme.Morphs.1.var' })).toContainText('纯变形包')
    await expect(rows.filter({ hasText: 'Beta.Mixed.1.var' })).not.toContainText('纯变形包')

    // 展开后能看到条目与性别标签；成对 .vmi/.vmb 只列一条
    const acme = rows.filter({ hasText: 'Acme.Morphs.1.var' })
    await acme.locator('.sweep__morph-main').click()
    await expect(acme.locator('.sweep__occ')).toHaveCount(2)
    await expect(acme.locator('.sweep__occ').filter({ hasText: 'Face' })).toContainText('female')
    await expect(acme.locator('.sweep__occ').filter({ hasText: 'Jaw' })).toContainText('male')
  } finally {
    await fixture.cleanup()
  }
})

test('趋势洞察：扫描两次得到两个快照点；重复扫描不新增（B5）', async () => {
  const fixture = await launch([
    { path: 'AddonPackages/Acme.A.1.var', content: 'a' },
    { path: 'AddonPackages/Beta.B.1.var', content: 'b' }
  ])
  try {
    const { page } = fixture
    await openRoute(page, 'resources/sweep')
    await page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    await expect(page.locator('.sweep__scanbar')).toBeVisible()

    // 第 1 次扫描已写快照
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs').getByRole('tab', { name: '趋势洞察' }).click()
    await expect(page.locator('.stats__trend')).toBeVisible()
    await expect(page.locator('.stats__trend-svg')).toBeVisible()

    // 内容不变时再扫一次：不新增点
    const rowsBefore = await page.locator('.stats__table tbody tr').count()
    await openRoute(page, 'resources/sweep')
    await page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs').getByRole('tab', { name: '趋势洞察' }).click()
    await expect(page.locator('.stats__table tbody tr')).toHaveCount(rowsBefore)

    // 加一个包再扫：新增点，且变化量显示
    const { writeFileSync: write } = await import('node:fs')
    write(join(fixture.root, 'AddonPackages', 'Gamma.C.1.var'), 'c')
    await openRoute(page, 'resources/sweep')
    await page.getByRole('button', { name: '开始扫描', exact: true }).first().click()
    await openRoute(page, 'launch/dataStatistics')
    await page.locator('.stats__tabs').getByRole('tab', { name: '趋势洞察' }).click()
    await expect(page.locator('.stats__table tbody tr')).toHaveCount(rowsBefore + 1)
    await expect(page.locator('.stats__trend-delta')).toContainText('包数变化')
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
    await page.locator('.stats__tabs').getByRole('tab', { name: '评分标注' }).click()
    await expect(page.locator('.stats__empty')).toContainText('还没有给任何包打过分')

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
    await page.locator('.stats__tabs').getByRole('tab', { name: '评分标注' }).click()
    await expect(page.locator('.stats__rating-summary')).toContainText('已评分 1 个')
    await expect(page.locator('.stats__table')).toContainText('Acme.Rated.1.var')
  } finally {
    await fixture.cleanup()
  }
})
