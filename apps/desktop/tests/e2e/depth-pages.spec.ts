import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup, switchToVarGridView } from './helpers'

const EMPTY_ZIP = (() => {
  const b = Buffer.alloc(22)
  b.writeUInt32LE(0x06054b50, 0)
  return b
})()

/** 在页面内读取 CollectionDatabase 的两个标注表（Playwright 会序列化函数体）。 */
async function readAnnotationStores(): Promise<{
  annotations: Record<string, unknown>[]
  definitions: Record<string, unknown>[]
}> {
  const opened = Promise.withResolvers<IDBDatabase>()
  const request = indexedDB.open('CollectionDatabase')
  request.onsuccess = () => opened.resolve(request.result)
  request.onerror = () => opened.reject(request.error)
  const database = await opened.promise
  const read = async (store: string): Promise<Record<string, unknown>[]> => {
    const rows = Promise.withResolvers<Record<string, unknown>[]>()
    const transaction = database.transaction(store, 'readonly')
    const cursor = transaction.objectStore(store).getAll()
    cursor.onsuccess = () => rows.resolve(cursor.result as Record<string, unknown>[])
    cursor.onerror = () => rows.reject(cursor.error)
    return rows.promise
  }
  const annotations = await read('varAnnotationTable')
  const definitions = await read('tagDefinitionTable')
  database.close()
  return { annotations, definitions }
}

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
    await switchToVarGridView(page)
    const tree = page.locator('.var-page__tree-item')
    await expect(tree.filter({ hasText: 'CreatorA' })).toBeVisible()
    // 全部目录 = 2 个 VAR
    await expect(page.locator('.var-card')).toHaveCount(2)
    await tree.filter({ hasText: 'CreatorA' }).click()
    await expect(page.locator('.var-card')).toHaveCount(1)
    await expect(page.locator('.var-card__name')).toHaveText(/Acme\.Tree/)
    await tree.filter({ hasText: '[全部]' }).click()
    await expect(page.locator('.var-card')).toHaveCount(2)
  } finally {
    await cleanup()
  }
})

test('合集成员：Var 页加入合集，详情展示并可移除', async () => {
  const { page, cleanup } = await launch(true)
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(2)
    const first = page.locator('.var-card').first()
    const filename = await first.getAttribute('title')
    expect(filename).toBeTruthy()
    // 点卡片现在打开右侧详情抽屉（U24）；勾选仍靠左上角勾选框
    await first.locator('.var-card__check .n-checkbox').click()
    // 勾选后工具条的批量按钮组可用（不依赖具体文案）
    await expect(page.getByRole('button', { name: '加入合集' })).toBeEnabled()

    await page.getByRole('button', { name: '加入合集' }).click()
    const picker = page.locator('.n-modal').filter({ hasText: '加入合集' })
    await expect(picker).toBeVisible()
    await picker.getByPlaceholder('合集名称').fill('成员合集')
    await picker.getByRole('button', { name: '新建', exact: true }).click()
    await expect(
      picker
        .locator('.collection-picker__row')
        .filter({ hasText: '成员合集' })
        .locator('.n-checkbox')
    ).toHaveClass(/n-checkbox--checked/)
    await picker.getByRole('button', { name: '确定' }).click()
    await expect(picker).toBeHidden()
    await expect(page.getByText(/已新增/)).toBeVisible()

    await openRoute(page, 'resources/collection')
    // 原版是分组卡堆叠；首启种子有「系统内置 / 示例合集」两组，新建合集落在首个用户分组「示例合集」
    const demoGroup = page.locator('.collection-group').filter({ hasText: '示例合集' })
    await expect(
      demoGroup.locator('.collection-card__name').filter({ hasText: '成员合集' })
    ).toBeVisible()
    await demoGroup.locator('.collection-card').filter({ hasText: '成员合集' }).click()
    // 点卡片进入详情子视图（不是弹窗）
    const detail = page.locator('.collection-detail-view')
    await expect(detail).toBeVisible()
    await expect(
      detail.locator('.collection-detail__file, .collection-detail__card-name').first()
    ).toHaveText(filename as string)
    await detail
      .locator('.collection-detail__toolbar')
      .getByRole('button', { name: '批量移除' })
      .isVisible()

    // 原版工具卡批量标签 / 批量评分：选中成员后写 varAnnotationTable + tagDefinitionTable
    await detail.locator('.collection-detail__card-check .n-checkbox').first().click()
    await detail.getByRole('button', { name: '批量评分' }).click()
    const ratingModal = page.locator('.n-modal').filter({ hasText: '批量评分' })
    await expect(ratingModal).toBeVisible()
    await ratingModal.locator('.n-rate__item').nth(3).click()
    await ratingModal.getByRole('button', { name: '保存', exact: true }).click()
    await expect(ratingModal).toBeHidden()

    await detail.getByRole('button', { name: '批量标签' }).click()
    const tagModal = page.locator('.n-modal').filter({ hasText: '批量设置标签' })
    await expect(tagModal).toBeVisible()
    const tagInput = tagModal.getByPlaceholder('输入标签后回车')
    await tagInput.fill('合集标签')
    await tagInput.press('Enter')
    await tagModal.getByRole('button', { name: '保存', exact: true }).click()
    await expect(tagModal).toBeHidden()

    const annotation = await page.evaluate(readAnnotationStores)
    expect(annotation.annotations).toHaveLength(1)
    expect(annotation.annotations[0]).toMatchObject({ filename, rating: 4 })
    expect(annotation.definitions.map((row) => row.name)).toEqual(['合集标签'])

    await detail
      .locator('.collection-detail__card-remove, .collection-detail__action-col button')
      .first()
      .click()
    await expect(
      detail.locator('.collection-detail__file, .collection-detail__card-name')
    ).toHaveCount(0)
    await expect(detail).toContainText('合集中还没有 VAR')
  } finally {
    await cleanup()
  }
})

test('合集分组：新建分组/合集、批量改组、批量删除', async () => {
  const { page, cleanup } = await launch(false)
  try {
    await openRoute(page, 'resources/collection')
    // 新建自定义分组：工具栏「新建」下拉里的第二项
    await page
      .locator('.collection-page__toolbar')
      .getByRole('button', { name: /^新建$/ })
      .click()
    await page.locator('.n-dropdown-option').filter({ hasText: '新建分组' }).click()
    await page.getByPlaceholder('分组名称').fill('我的分组')
    await page.getByRole('button', { name: '创建' }).click()
    const myGroup = page.locator('.collection-group').filter({ hasText: '我的分组' })
    await expect(myGroup).toBeVisible()
    // 在该分组卡里新建合集
    await myGroup.getByRole('button', { name: '新建合集' }).click()
    await page.getByPlaceholder('输入合集名称').fill('合集1')
    await page.locator('.n-modal').getByRole('button', { name: '创建' }).click()
    await expect(myGroup.locator('.collection-card__name')).toHaveText('合集1')
    // 选中并批量改组到「示例合集」
    await myGroup.locator('.collection-card .n-checkbox').click()
    await page.getByRole('button', { name: '批量修改分组' }).click()
    await page.locator('.n-modal .n-base-selection').click()
    await page.locator('.n-base-select-option').filter({ hasText: '示例合集' }).click()
    await page.getByRole('button', { name: '保存' }).click()
    // 原分组（我的分组）应空
    await expect(myGroup.locator('.collection-card')).toHaveCount(0)
    // 示例合集卡里可见合集1，选中删除（只删它，种子合集保留）
    const demoGroup2 = page.locator('.collection-group').filter({ hasText: '示例合集' })
    await expect(
      demoGroup2.locator('.collection-card__name').filter({ hasText: '合集1' })
    ).toBeVisible()
    await demoGroup2
      .locator('.collection-card')
      .filter({ hasText: '合集1' })
      .locator('.n-checkbox')
      .click()
    await page.getByRole('button', { name: '批量删除' }).click()
    await expect(
      demoGroup2.locator('.collection-card__name').filter({ hasText: '合集1' })
    ).toHaveCount(0)
    await expect(demoGroup2.locator('.collection-card')).toHaveCount(3)
  } finally {
    await cleanup()
  }
})

test('VAR 标注：抽屉「编辑」打开标注弹窗，评分/标签/描述落库', async () => {
  const { page, cleanup } = await launch(true)
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await page.locator('.var-card').first().click()
    const drawer = page.locator('.n-drawer')
    await expect(drawer).toBeVisible()
    await drawer.getByRole('button', { name: '编辑', exact: true }).click()

    const modal = page.locator('.n-modal').filter({ hasText: 'VAR 标注详情' })
    await expect(modal).toBeVisible()
    // 点第 4 颗星 → 评分 4
    await modal.locator('.n-rate__item').nth(3).click()
    const tagInput = modal.getByPlaceholder('输入标签后回车')
    await tagInput.fill('测试标签')
    await tagInput.press('Enter')
    await modal.getByPlaceholder('描述..').fill('标注备注')
    await modal.getByRole('button', { name: '保存', exact: true }).click()
    await expect(modal).toBeHidden()

    const saved = await page.evaluate(readAnnotationStores)
    expect(saved.annotations).toHaveLength(1)
    expect(saved.annotations[0]).toMatchObject({
      rating: 4,
      description: '标注备注'
    })
    expect((saved.annotations[0].tags as string[]).length).toBe(1)
    expect(saved.definitions.map((row) => row.name)).toEqual(['测试标签'])

    // 重开弹窗回显已保存内容
    await drawer.getByRole('button', { name: '编辑', exact: true }).click()
    const again = page.locator('.n-modal').filter({ hasText: 'VAR 标注详情' })
    await expect(again).toBeVisible()
    await expect(again.getByPlaceholder('描述..')).toHaveValue('标注备注')
    await expect(again.locator('.n-rate__item--active')).toHaveCount(4)
  } finally {
    await cleanup()
  }
})
