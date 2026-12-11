import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'
import { makeZip } from './zip-fixture'

/**
 * A 组对齐回归（2026-12-09）：
 * - A-1 下载页「扫描范围」弹窗：多选库目录后按所选范围扫描；
 * - A-2 文件监听：外部拖入 `.var` 后自动重扫索引（原版 FileWatcherService）；
 * - A-3 预设导出目录布局：`presets-export/` 与 `presets-export/dependencies/`。
 */

async function launch(roots: string[]): Promise<{
  page: Page
  userDataDir: string
  cleanup: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-audit-e2e-'))
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      ...(roots.length > 0 ? { 'app.gameRoots': roots, 'app.activeGameRoot': roots[0] } : {}),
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
    userDataDir,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, ...roots])
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await expect(page).toHaveURL(new RegExp(`#/${route}$`))
}

function makeRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), `vamtidy-${prefix}-`))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  return root
}

function writeVar(root: string, name: string): void {
  writeFileSync(
    join(root, 'AddonPackages', name),
    makeZip([
      {
        name: 'meta.json',
        content: JSON.stringify({ packageName: 'Pkg', creatorName: 'Acme', contentList: ['Scene'] })
      }
    ])
  )
}

test('A-1 扫描范围弹窗可多选库目录，计数随勾选即时变化', async () => {
  const first = makeRoot('audit-root1')
  const second = makeRoot('audit-root2')
  const { page, cleanup } = await launch([first, second])
  try {
    await openRoute(page, 'resources/download')
    await page.getByRole('tab', { name: '检索缺失依赖' }).click()

    // 原版进页面即把全部库目录设为扫描范围（getAll），这里应显示 2
    const counter = page.locator('.missing-deps__scope-num')
    await expect(counter).toHaveText('2')

    // 点「扫描范围」必须真的弹出面板（此前按钮无绑定，点了没反应）
    await page.getByRole('button', { name: '扫描范围' }).click()
    const modal = page.locator('.n-modal').filter({ hasText: '扫描范围' })
    await expect(modal).toBeVisible()

    // 取消第一个库根 → 勾选即时写回，关闭窗口后计数为 1
    await modal.getByRole('checkbox').first().uncheck()
    await modal.getByRole('button', { name: '关闭窗口' }).click()
    await expect(modal).toBeHidden()
    await expect(counter).toHaveText('1')

    // 重新勾选 → 回到 2
    await page.getByRole('button', { name: '扫描范围' }).click()
    await modal.getByRole('checkbox').first().check()
    await modal.getByRole('button', { name: '关闭窗口' }).click()
    await expect(counter).toHaveText('2')
  } finally {
    await cleanup()
  }
})

test('A-2 外部新增 .var 后文件监听触发重扫索引', async () => {
  const root = makeRoot('audit-watch')
  const { page, cleanup } = await launch([root])
  try {
    // 启动同步结束（状态条不再显示「正在扫描」）后再制造外部变更
    await expect(page.locator('.app-bottom__inner')).not.toContainText('正在扫描', {
      timeout: 30_000
    })
    await expect(page.locator('.app-bottom__count')).toHaveText('0')

    // 模拟用户把包拖进 AddonPackages：不经过任何 UI
    writeVar(root, 'Acme.Live.1.var')

    // 监听 1s 节流 + 渲染层 2s 防抖 + 扫描时间
    await expect(page.locator('.app-bottom__count')).toHaveText('1', { timeout: 45_000 })
    expect(readdirSync(join(root, 'AddonPackages'))).toContain('Acme.Live.1.var')
  } finally {
    await cleanup()
  }
})

test('A-3 预设导出落到 presets-export（含缩略图）', async () => {
  const root = makeRoot('audit-preset')
  const presetDir = join(root, 'Custom', 'Atom', 'Person', 'Clothing')
  mkdirSync(presetDir, { recursive: true })
  writeFileSync(join(presetDir, 'P1.vap'), JSON.stringify({ storables: [] }))
  writeFileSync(join(presetDir, 'P1.jpg'), 'thumb')
  const exportDir = mkdtempSync(join(tmpdir(), 'vamtidy-audit-export-'))
  const { page, cleanup } = await launch([root])
  try {
    // 直接调 preload 通道（原生目录选择器在 E2E 里点不到）
    const result = await page.evaluate(
      async ([preset, target]) => {
        const api = (window as unknown as { api: Record<string, Record<string, unknown>> }).api
        const call = api.preset.copy as (paths: string[], dir: string) => Promise<unknown>
        return call([preset], target)
      },
      [join(presetDir, 'P1.vap'), exportDir] as const
    )
    expect(result).toMatchObject({ ok: true, data: { copied: 1, failed: 0 } })

    const files = readdirSync(join(exportDir, 'presets-export'))
    expect(files.sort()).toEqual(['P1.jpg', 'P1.vap'])
  } finally {
    await cleanup()
  }
})
