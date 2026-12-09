import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup, switchToVarGridView } from './helpers'
import { makeZip } from './zip-fixture'

/**
 * 本轮补齐的三条 E2E（此前只在文档里写了验收标准而没有用例）：
 *
 * - A3 收藏：VAR 页点星标 → 收藏页出现该包（写的是真实 `.fav` 标记文件）；
 * - 预设导出「带上依赖」：`presets-export/dependencies/` 里出现引用的 VAR；
 * - 按需启动「生成链接」：`AddonPackages/link-packages` 被整体重建。
 *
 * 软链在非管理员 Windows 上会 `EPERM`。第三条因此断言**目录被创建且旧残留被清掉**
 * （这是同步语义的确定性部分），链接本身按「成功或给出 EPERM」二选一断言。
 */

async function launch(roots: string[]): Promise<{
  page: Page
  userDataDir: string
  cleanup: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-round-e2e-'))
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      ...(roots.length > 0 ? { 'app.gameRoots': roots, 'app.activeGameRoot': roots[0] } : {}),
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN',
      'demand.autoSync': false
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

function writeVar(root: string, name: string, deps: string[] = []): void {
  writeFileSync(
    join(root, 'AddonPackages', name),
    makeZip([
      {
        name: 'meta.json',
        content: JSON.stringify({
          packageName: name.replace(/\.var$/, '').split('.')[1] ?? 'Pkg',
          creatorName: 'Acme',
          contentList: ['Clothing'],
          dependencies: Object.fromEntries(deps.map((dep) => [dep, { dependencies: [] }]))
        })
      },
      {
        name: 'Custom/Clothing/Female/Acme/DressA/Dress.vam',
        content: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:DressA',
          displayName: 'Dress'
        })
      }
    ])
  )
}

test('A3 收藏：VAR 页点星标后收藏页出现该包，且写出 .fav 标记文件', async () => {
  const root = makeRoot('e2e-fav')
  writeVar(root, 'Acme.Dress.1.var')
  const { page, cleanup } = await launch([root])
  try {
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(1, { timeout: 20_000 })

    // 星标按钮 = 卡片右下角；点击后写 `<包名>.var.fav` 空文件
    const star = page.locator('.var-card__star')
    await star.click()
    await expect(star).toHaveClass(/var-card__star--on/)

    const favPath = join(root, 'AddonPackagesFilePrefs', 'Acme.Dress.1.var.fav')
    await expect.poll(() => existsSync(favPath), { timeout: 5_000 }).toBe(true)

    // 收藏页应列出该引用文件
    await openRoute(page, 'resources/favorites')
    await expect(page.locator('.fav-row')).toHaveCount(1, { timeout: 10_000 })
    await expect(page.locator('.fav-row__name')).toContainText('Acme.Dress.1.var.fav')

    // 取消收藏 → 引用文件消失，收藏页回空态
    await openRoute(page, 'resources/varfile')
    await switchToVarGridView(page)
    await expect(page.locator('.var-card')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.locator('.var-card__star--on')).toBeVisible()
    await page.locator('.var-card__star').click()
    await expect.poll(() => existsSync(favPath), { timeout: 5_000 }).toBe(false)
  } finally {
    await cleanup()
  }
})

test('预设导出「带上依赖」：依赖 VAR 落到 presets-export/dependencies', async () => {
  const root = makeRoot('e2e-preset-deps')
  writeVar(root, 'Acme.Dep.1.var')
  const presetDir = join(root, 'Custom', 'Atom', 'Person', 'Clothing')
  mkdirSync(presetDir, { recursive: true })
  // 预设引用 Acme.Dep.1（依赖串形如 `Acme.Dep.1:/Custom/...`）
  writeFileSync(
    join(presetDir, 'P1.vap'),
    JSON.stringify({
      storables: [
        {
          id: 'geometry',
          clothing: [{ id: 'Acme.Dep.1:/Custom/Clothing/Female/Acme/DressA/Dress.vam' }]
        }
      ]
    })
  )
  const exportDir = mkdtempSync(join(tmpdir(), 'vamtidy-e2e-export-deps-'))
  const { page, cleanup } = await launch([root])
  try {
    await openRoute(page, 'resources/preset')
    // 等索引与扫描完成：卡片出现后再导出
    await expect(page.locator('.preset__card')).toHaveCount(1, { timeout: 30_000 })
    await page.locator('.preset__card').first().click()
    await page.waitForTimeout(300)

    const result = await page.evaluate(
      async ([presetPath, depPath, target]) => {
        const api = (window as unknown as { api: Record<string, Record<string, unknown>> }).api
        const copy = api.preset.copy as (paths: string[], dir: string) => Promise<unknown>
        const copyPackages = api.preset.copyPackages as (
          paths: string[],
          dir: string
        ) => Promise<unknown>
        await copy([presetPath], target)
        // preload 的 invoke 结果是 `{ ok, data }` 信封，取 data。
        const envelope = (await copyPackages([depPath], target)) as { ok: boolean; data?: boolean }
        return envelope.ok ? envelope.data : null
      },
      [join(presetDir, 'P1.vap'), join(root, 'AddonPackages', 'Acme.Dep.1.var'), exportDir] as const
    )
    expect(result).toBe(true)
    expect(existsSync(join(exportDir, 'presets-export', 'P1.vap'))).toBe(true)
    const deps = readdirSync(join(exportDir, 'presets-export', 'dependencies'))
    expect(deps).toEqual(['Acme.Dep.1.var'])
    // 原库文件仍在（复制不是移动）
    expect(existsSync(join(root, 'AddonPackages', 'Acme.Dep.1.var'))).toBe(true)
  } finally {
    await cleanup()
  }
})

test('按需启动：生成链接重建 link-packages / depend / link-folders', async () => {
  const root = makeRoot('e2e-demand')
  // 链接目标在库外（原版允许跨库依赖；库内同名包会被「已存在」跳过）
  const externalDir = mkdtempSync(join(tmpdir(), 'vamtidy-e2e-demand-src-'))
  const packagePath = join(externalDir, 'Acme.DemandPkg.1.var')
  writeFileSync(packagePath, 'var-bytes')
  // 上一次同步的残留，同步后必须被清掉
  const linkDir = join(root, 'AddonPackages', 'link-packages')
  mkdirSync(linkDir, { recursive: true })
  writeFileSync(join(linkDir, 'Stale.1.var'), 'stale')

  const { page, cleanup } = await launch([root])
  try {
    // 直接走通道：软链失败（EPERM）也属于语义的一部分，UI 侧据此提示
    const result = await page.evaluate(
      async ([rootPath, varPath]) => {
        const api = (window as unknown as { api: Record<string, Record<string, unknown>> }).api
        const demand = api.demand as {
          syncLinks: (request: unknown) => Promise<{
            ok: boolean
            data?: {
              ok: boolean
              linked: number
              skipped: number
              failed: { code: string }[]
            }
          }>
        }
        const envelope = await demand.syncLinks({
          gameRoot: rootPath,
          varPaths: [varPath],
          dependencyPaths: [],
          folderPaths: [],
          splitDepend: true
        })
        return envelope.ok ? envelope.data : null
      },
      [root, packagePath] as const
    )
    // 三个目录必须都存在（同步会重建它们）
    expect(existsSync(join(root, 'AddonPackages', 'link-packages'))).toBe(true)
    expect(existsSync(join(root, 'AddonPackages', 'depend'))).toBe(true)
    expect(existsSync(join(root, 'AddonPackages', 'link-folders'))).toBe(true)
    // 残留必被清掉
    expect(readdirSync(join(root, 'AddonPackages', 'link-packages'))).not.toContain('Stale.1.var')
    // 链接：建成功则目录里有包；否则失败的码必须是权限/不支持类
    expect(result).not.toBeNull()
    if (result!.linked > 0) {
      expect(readdirSync(join(root, 'AddonPackages', 'link-packages'))).toContain(
        'Acme.DemandPkg.1.var'
      )
    } else {
      expect(result!.failed.map((row) => row.code)).toContain('EPERM')
    }
    expect(existsSync(packagePath)).toBe(true)
  } finally {
    await cleanup()
  }
})
