import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup, switchToVarGridView } from './helpers'
import { makeZip } from './zip-fixture'

/**
 * IndexedDB 落盘回归。
 *
 * 用户可见的验收点：`userData/IndexedDB/` 必须真的被创建，库名与版本与 1.2.2
 * 一致（`PackageDatabase` v5 / `CollectionDatabase` v4）。只断言「写进了某个变量」
 * 发现不了 Dexie 被 tree-shake 掉或 schema 拼错的情况。
 */

interface Launched {
  page: Page
  userDataDir: string
  root: string
  cleanup: () => Promise<void>
}

async function launch(varCount: number): Promise<Launched> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-idb-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-idb-root-'))
  const addon = join(root, 'AddonPackages')
  mkdirSync(addon, { recursive: true })
  for (let index = 0; index < varCount; index += 1) {
    const creator = `Creator${String(index).padStart(3, '0')}`
    writeFileSync(
      join(addon, `${creator}.Pack${index}.1.var`),
      makeZip([
        {
          name: 'meta.json',
          content: JSON.stringify({
            packageName: `Pack${index}`,
            creatorName: creator,
            contentList: ['Scene'],
            dependencies: {}
          })
        }
      ])
    )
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
  return { page, userDataDir, root, cleanup: () => shutdownAndCleanup(app, [userDataDir, root]) }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await page.waitForTimeout(600)
}

test('进 VAR 页后创建 IndexedDB，库名与版本对齐 1.2.2', async () => {
  const { page, userDataDir, cleanup } = await launch(3)
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(3, { timeout: 20_000 })

    const databases = await page.evaluate(async () => {
      const list = await indexedDB.databases()
      return list.map((entry) => ({ name: entry.name, version: entry.version }))
    })
    expect(databases.map((entry) => entry.name)).toContain('PackageDatabase')
    // Dexie 把声明版本乘 10 写进 IndexedDB，所以 v5 → IDB version 50。
    // 1.2.2 同样用 Dexie，两者的磁盘版本号因此同构。
    expect(databases.find((entry) => entry.name === 'PackageDatabase')?.version).toBe(50)

    // 磁盘目录真实存在（FileSystem 层的验收，不只看内存）
    expect(existsSync(join(userDataDir, 'IndexedDB'))).toBe(true)
  } finally {
    await cleanup()
  }
})

test('VAR 列表超过 500 个包时不再被截断', async () => {
  const { page, cleanup } = await launch(520)
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(20, { timeout: 90_000 })
    // 旧实现 files.slice(0, 500)，这里总数必须是 520（计数在头卡第二行，原版版式）
    await expect(page.locator('.var-page__count')).toContainText('520')
  } finally {
    await cleanup()
  }
})

test('底部状态条显示 Database 计数，启动同步后即为库内包数', async () => {
  const { page, cleanup } = await launch(7)
  try {
    // 不打开 VAR 页：与 1.2.2 一样，启动同步（startInitialPackageSync）就写库
    await expect(page.locator('.app-bottom__text').first()).toContainText('Database:')
    await expect(page.locator('.app-bottom__count')).toHaveText('7', { timeout: 40_000 })
    // 同步完成后不再显示「正在扫描」（1.2.2 的 backgroundTasks 段）
    await expect(page.locator('.app-bottom__inner')).not.toContainText('正在扫描')
  } finally {
    await cleanup()
  }
})

test('状态条「点击查看详情」打开后台扫描详情弹窗，可暂停/继续', async () => {
  // 3000 个包让同步持续数秒：暂停是行级操作，520 个包在修复句柄池卡顿后
  // 1 秒内就扫完，等弹窗打开时按钮已消失（原用例实际依赖了 30 s 的卡顿）。
  //
  // 这条用例独自要「造 3000 个 zip + 冷启动 + 扫完 3000 包」，完成断言已给到
  // 90 s；全局 45 s 只够前两步，慢机（实时防护/冷启动）上会在真正验证前超时，
  // 因此在用例内放宽总预算。
  test.setTimeout(180_000)
  const { page, root, cleanup } = await launch(3000)
  try {
    const link = page.locator('.app-bottom__link')
    await expect(link).toBeVisible({ timeout: 20_000 })
    await link.click()

    const modal = page.locator('.scan-detail-modal')
    await expect(modal).toBeVisible()
    await expect(modal).toContainText('后台扫描详情监控')
    await expect(modal).toContainText('遍历库目录')
    await expect(modal).toContainText('解析与索引')
    await expect(modal).toContainText(root)

    // 暂停后按钮切换为「继续扫描」，状态显示「已暂停」；继续后完成。
    await modal.getByRole('button', { name: '暂停扫描' }).click()
    await expect(modal).toContainText('已暂停')
    await expect(modal.getByRole('button', { name: '继续扫描' })).toBeVisible()
    await modal.getByRole('button', { name: '继续扫描' }).click()

    // 扫描结束后弹窗原地切到「完成」步骤，进度与摘要不能归零。
    await expect(modal).toContainText('空闲 / 完成', { timeout: 90_000 })
    await expect(modal).toContainText('3000 / 3000')
    // 详情表显示逐包日志（状态/文件/信息），不是静态占位表。
    await expect(modal).toContainText('文件')
    await expect(modal).toContainText('成功')
  } finally {
    await cleanup()
  }
})

test('索引分批提交：扫描中计数逐步增长而不是一直 0', async () => {
  // 60 个包刚好跨过一个批次（BATCH_SIZE=200 时不足一批，用 260 保证看到中途值）
  const { page, cleanup } = await launch(260)
  try {
    const count = page.locator('.app-bottom__count')
    // 关键回归：旧实现把全量解析攒到最后一次性提交，计数长时间停在 0
    await expect(count).not.toHaveText('0', { timeout: 25_000 })
    await expect(count).toHaveText('260', { timeout: 60_000 })
  } finally {
    await cleanup()
  }
})

test('合集分组落 CollectionDatabase，值可按表读回', async () => {
  const { page, cleanup } = await launch(0)
  try {
    await openRoute(page, 'resources/collection')
    // 「新建分组」收在工具栏「新建」下拉里（原版同款菜单）
    await page
      .locator('.collection-page__toolbar')
      .getByRole('button', { name: /^新建$/ })
      .click()
    await page.locator('.n-dropdown-option').filter({ hasText: '新建分组' }).click()
    await page.getByPlaceholder('分组名称').fill('IDB分组')
    await page.getByRole('button', { name: '创建' }).click()
    await expect(page.locator('.collection-group').filter({ hasText: 'IDB分组' })).toBeVisible()

    const names = await page.evaluate(async () => {
      const request = indexedDB.open('CollectionDatabase')
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const all = db
        .transaction('collectionGroupTable', 'readonly')
        .objectStore('collectionGroupTable')
        .getAll()
      const values = await new Promise<{ name: string; source: string }[]>((resolve, reject) => {
        all.onsuccess = () => resolve(all.result as { name: string; source: string }[])
        all.onerror = () => reject(all.error)
      })
      db.close()
      return values.map((row) => `${row.source}:${row.name}`)
    })
    expect(names).toContain('user:IDB分组')
    // 首启种子与 1.2.2 同形：一个 system 分组（系统内置）+ 一个 user 分组（示例合集）
    expect(names.filter((name) => name.startsWith('system:'))).toHaveLength(1)
    expect(names.filter((name) => name.startsWith('user:'))).toContain('user:示例合集')
  } finally {
    await cleanup()
  }
})
