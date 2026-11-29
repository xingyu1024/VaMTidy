import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'
import { makeZip } from './zip-fixture'

/**
 * P4 VAR 差异对比 E2E：真实 ZIP 字节 → node-stream-zip 中央目录 →
 * 清单缓存 → 纯函数 diff → 弹窗展示。批量通道经 window.api 直连验证。
 */

interface Fixture {
  app: ElectronApplication
  page: Page
  root: string
  cleanup: () => Promise<void>
}

async function launch(
  files: ReadonlyArray<{ path: string; content: Buffer | string }>
): Promise<Fixture> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-diff-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-diff-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  for (const file of files) {
    const target = join(root, file.path)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, file.content)
  }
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
  const browserWindow = await app.browserWindow(page)
  await browserWindow.evaluate((window) => window.setContentSize(1100, 600))

  return { app, page, root, cleanup: () => shutdownAndCleanup(app, [userDataDir, root]) }
}

async function openSweepAndScan(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/resources/sweep'
  })
  await expect(page).toHaveURL(/#\/resources\/sweep$/)
  await page.getByRole('button', { name: '开始清理', exact: true }).first().click()
  await expect(page.locator('.sweep__morph').first()).toBeVisible()
}

test('冲突组对比：仅B有/仅A有/有修改/未变化 计数与筛选、交换正确', async () => {
  const fixture = await launch([
    {
      path: 'AddonPackages/Acme.Diff.1.var',
      content: makeZip([
        { name: 'meta.json', content: '{"name":"Acme.Diff"}' },
        { name: 'Custom/only-a.json', content: '{"a":1}' },
        { name: 'Custom/changed.json', content: '{"v":1}' }
      ])
    },
    {
      path: 'AddonPackages/Nested/Acme.Diff.2.var',
      content: makeZip([
        { name: 'meta.json', content: '{"name":"Acme.Diff"}' },
        { name: 'Custom/only-b.json', content: '{"b":2}' },
        { name: 'Custom/changed.json', content: '{"v":22}' }
      ])
    }
  ])

  try {
    await openSweepAndScan(fixture.page)
    const group = fixture.page.locator('.sweep__morph').filter({ hasText: 'Acme.Diff' })
    await group.getByRole('button', { name: '对比', exact: true }).click()

    const modal = fixture.page.locator('.var-diff')
    await expect(modal.locator('.var-diff__summary')).toBeVisible()
    // 组内文件顺序不保证（保留项在前），显式指定 A/B 后再断言方向
    await modal.locator('.var-diff__picker .n-base-selection').nth(0).click()
    await fixture.page.locator('.n-base-select-menu').last()
      .locator('.n-base-select-option').filter({ hasText: 'Acme.Diff.1.var' }).click()
    await modal.locator('.var-diff__picker .n-base-selection').nth(1).click()
    await fixture.page.locator('.n-base-select-menu').last()
      .locator('.n-base-select-option').filter({ hasText: 'Acme.Diff.2.var' }).click()
    await expect(modal.locator('.var-diff__stat--added')).toContainText('1')
    await expect(modal.locator('.var-diff__stat--removed')).toContainText('1')
    await expect(modal.locator('.var-diff__stat--modified')).toContainText('1')
    await expect(modal.locator('.var-diff__stat').last()).toContainText('1')
    await expect(modal.locator('.var-diff__table')).toContainText('Custom/only-b.json')
    await expect(modal.locator('.var-diff__table')).toContainText('Custom/only-a.json')
    await expect(modal.locator('.var-diff__table')).toContainText('Custom/changed.json')

    // 筛选「仅A有」只剩 removed 条目
    await modal.locator('.var-diff__filter .n-base-selection').click()
    await fixture.page.locator('.n-base-select-menu').last()
      .locator('.n-base-select-option').filter({ hasText: '仅A有' }).click()
    await expect(modal.locator('.var-diff__table')).toContainText('Custom/only-a.json')
    await expect(modal.locator('.var-diff__table')).not.toContainText('Custom/only-b.json')

    // 交换 A/B 后，「仅A有」筛选下应变成原来的 B 侧独有文件
    await modal.getByRole('button', { name: '交换 A/B', exact: true }).click()
    await expect(modal.locator('.var-diff__table')).toContainText('Custom/only-b.json')
    await expect(modal.locator('.var-diff__table')).not.toContainText('Custom/only-a.json')

    await modal.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(modal).toHaveCount(0)
  } finally {
    await fixture.cleanup()
  }
})

test('内容条目一致但打包不同：提示差异来自 ZIP 打包方式', async () => {
  const entries = [
    { name: 'meta.json', content: '{"name":"Acme.Same"}' },
    { name: 'Custom/scene.json', content: '{"scene":true}' }
  ]
  const fixture = await launch([
    { path: 'AddonPackages/Acme.Same.1.var', content: makeZip(entries, 0x6000) },
    { path: 'AddonPackages/Nested/Acme.Same.2.var', content: makeZip(entries, 0x7000) }
  ])

  try {
    await openSweepAndScan(fixture.page)
    const group = fixture.page.locator('.sweep__morph').filter({ hasText: 'Acme.Same' })
    await group.getByRole('button', { name: '对比', exact: true }).click()

    const modal = fixture.page.locator('.var-diff')
    await expect(modal.locator('.var-diff__summary')).toBeVisible()
    await expect(modal.locator('.var-diff__stat--added')).toContainText('0')
    await expect(modal.locator('.var-diff__stat--removed')).toContainText('0')
    await expect(modal.locator('.var-diff__stat--modified')).toContainText('0')
    await expect(modal.locator('.n-alert')).toContainText('差异可能来自 ZIP 打包方式')
    await expect(modal.locator('.var-diff__table')).toHaveCount(0)
  } finally {
    await fixture.cleanup()
  }
})

test('批量通道：结果形状对齐契约，空列表返回 invalid_argument', async () => {
  const fixture = await launch([
    {
      path: 'AddonPackages/Acme.Batch.1.var',
      content: makeZip([{ name: 'meta.json', content: '{"a":1}' }])
    },
    {
      path: 'AddonPackages/Acme.Batch.2.var',
      content: makeZip([
        { name: 'meta.json', content: '{"a":1}' },
        { name: 'Custom/extra.json', content: '{}' }
      ])
    }
  ])

  try {
    const pathA = join(fixture.root, 'AddonPackages/Acme.Batch.1.var')
    const pathB = join(fixture.root, 'AddonPackages/Acme.Batch.2.var')
    const batch = (await fixture.page.evaluate(async ([a, b]) => {
      const w = window as unknown as {
        api: { capsule: { varDiffEntriesBatch: (p: [string, string][]) => Promise<unknown> } }
      }
      return await w.api.capsule.varDiffEntriesBatch([
        [a, b],
        [a, a]
      ])
    }, [pathA, pathB])) as { ok: boolean; data?: Array<Record<string, unknown>> }
    expect(batch.ok).toBe(true)
    expect(batch.data).toHaveLength(2)
    expect(batch.data?.[0]).toMatchObject({
      totalA: 1,
      totalB: 2,
      summary: { addedCount: 1, removedCount: 0, modifiedCount: 0, unchangedCount: 1 }
    })
    expect(batch.data?.[1]).toMatchObject({
      summary: { addedCount: 0, removedCount: 0, modifiedCount: 0, unchangedCount: 1 }
    })

    const empty = (await fixture.page.evaluate(async () => {
      const w = window as unknown as { api: { capsule: { varDiffEntriesBatch: (p: [string, string][]) => Promise<unknown> } } }
      return await w.api.capsule.varDiffEntriesBatch([])
    })) as { ok: boolean; error?: { code: string; message: string } }
    expect(empty.ok).toBe(false)
    expect(empty.error?.code).toBe('invalid_argument')
    expect(empty.error?.message).toBe('批量对比列表为空')
  } finally {
    await fixture.cleanup()
  }
})