import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeAppBounded, shutdownAndCleanup } from './helpers'

/**
 * 安全与持久化回归（本次 review 的 P0 三项）。
 *
 * 这几条都是「源码读起来没问题、运行时却失效」的类型，只有真起一个 Electron
 * 才能验证，因此放在 E2E 而不是单测。
 */

interface Launched {
  app: ElectronApplication
  page: Page
  userDataDir: string
  root: string
  cleanup: () => Promise<void>
}

async function launch(config: Record<string, unknown> = {}): Promise<Launched> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-security-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-security-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN',
      ...config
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
    userDataDir,
    root,
    cleanup: async () => {
      await shutdownAndCleanup(app, [userDataDir, root])
    }
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await page.waitForTimeout(400)
}

test('渲染层拿不到 electron / ipcRenderer / process.env', async () => {
  const { page, cleanup } = await launch()
  try {
    const surface = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      return {
        electron: typeof w.electron,
        hasApi: typeof w.api === 'object' && w.api !== null,
        apiKeys: w.api ? Object.keys(w.api as Record<string, unknown>) : []
      }
    })

    expect(surface.electron, 'window.electron 必须不存在（含完整 ipcRenderer）').toBe('undefined')
    expect(surface.hasApi, 'window.api 必须存在').toBe(true)
    expect(surface.apiKeys).not.toContain('ipcRenderer')
    expect(surface.apiKeys).not.toContain('process')
    expect(surface.apiKeys).not.toContain('require')
  } finally {
    await cleanup()
  }
})

test('主色选择落盘并在重启后保留', async () => {
  const { app, page, userDataDir, cleanup } = await launch()
  try {
    await openRoute(page, 'more/theme')
    const swatches = page.locator('.swatch')
    await expect(swatches.first()).toBeVisible()
    await swatches.nth(1).click()
    await page.waitForTimeout(500)

    const stored = JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8'))
    expect(stored['ui.primaryColor'], '主色必须写进 config.json').toMatch(/^#[0-9A-F]{6}$/)

    // 重启后 CSS 变量应恢复为该主色
    // 重启前先关掉当前实例（限时，不阻塞）
    await closeAppBounded(app)
    const relaunch = await electron.launch({
      args: ['.', `--user-data-dir=${userDataDir}`],
      env: { ...process.env, NODE_ENV: 'test' }
    })
    try {
      const nextPage = await relaunch.firstWindow()
      await nextPage.waitForLoadState('domcontentloaded')
      await nextPage.waitForTimeout(800)
      const applied = await nextPage.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--vt-primary').trim()
      )
      expect(applied).toBeTruthy()
      expect(applied.toLowerCase()).toBe(String(stored['ui.primaryColor']).toLowerCase())
    } finally {
      await closeAppBounded(relaunch)
    }
  } finally {
    await cleanup()
  }
})

test('文件移动：目标生成且源消失', async () => {
  const { page, root, cleanup } = await launch()
  try {
    const from = join(root, 'AddonPackages', 'Acme.MoveMe.1.var')
    writeFileSync(from, 'payload')
    const to = join(root, 'AddonPackages', 'Acme.Moved.2.var')

    // 这里调的是 preload 的裸 `window.api`，返回 IpcResult 信封；
    // 渲染层源码里的 `api`（renderer/src/api）会拆封。
    const result = await page.evaluate(
      async ({ from, to }) => {
        const w = window as unknown as {
          api: {
            fs: {
              moveFiles: (
                items: { from: string; to: string }[]
              ) => Promise<{ ok: boolean; data?: unknown; error?: unknown }>
            }
          }
        }
        return w.api.fs.moveFiles([{ from, to }])
      },
      { from, to }
    )

    expect(result.ok, `移动失败：${JSON.stringify(result.error)}`).toBe(true)
    expect(result.data).toMatchObject({ done: 1, aborted: false, failed: [] })
    expect(existsSync(to), '目标文件应存在').toBe(true)
    expect(existsSync(from), '源文件应消失').toBe(false)
    expect(readFileSync(to, 'utf8')).toBe('payload')
  } finally {
    await cleanup()
  }
})

test('复制批次可被真正中断，未处理项计入 skipped', async () => {
  const { page, root, cleanup } = await launch()
  try {
    // 3 MB 文件 + 分块复制，足以在中途打断
    const source = join(root, 'AddonPackages', 'Acme.Big.1.var')
    writeFileSync(source, Buffer.alloc(3 * 1024 * 1024, 7))
    const items = Array.from({ length: 6 }, (_, index) => ({
      from: source,
      to: join(root, 'AddonPackages', `Acme.Copy${index}.1.var`)
    }))

    const result = await page.evaluate(async (items) => {
      const w = window as unknown as {
        api: { fs: Record<string, unknown> }
      }
      const bridge = w.api.fs
      const start = (bridge.copyFiles as (i: unknown) => Promise<unknown>)(items)
      await new Promise((resolve) => setTimeout(resolve, 15))
      const abort =
        typeof bridge.copyFilesAbort === 'function'
          ? (bridge.copyFilesAbort as () => Promise<unknown>)()
          : null
      return { started: await start, abort: await abort, hadAbort: abort !== null }
    }, items)

    expect(result.hadAbort, 'preload 必须桥接 copyFilesAbort').toBe(true)
    const payload = result.started as {
      ok: boolean
      data?: { done: number; skipped: number; aborted: boolean }
    }
    expect(payload.ok).toBe(true)
    expect(payload.data?.aborted, '批次应报告已中断').toBe(true)
    expect((payload.data?.done ?? 0) + (payload.data?.skipped ?? 0)).toBe(items.length)
  } finally {
    await cleanup()
  }
})

test('CSP 生效：内联脚本被拦截，内联样式仍可用', async () => {
  const { page, cleanup } = await launch()
  try {
    const result = await page.evaluate(async () => {
      const violations: string[] = []
      const onViolation = (event: Event): void => {
        violations.push((event as SecurityPolicyViolationEvent).effectiveDirective ?? 'unknown')
      }
      document.addEventListener('securitypolicyviolation', onViolation)

      // 内联样式必须可写（Naive UI 依赖 CSS-in-JS）
      const style = document.createElement('style')
      style.textContent = '.csp-probe{color:red}'
      let styleOk = true
      try {
        document.head.appendChild(style)
      } catch {
        styleOk = false
      }

      // 内联脚本必须被 CSP 拦下
      const script = document.createElement('script')
      script.textContent = 'window.__cspInlineRan = true'
      document.head.appendChild(script)

      // 事件是异步派的，等一轮宏任务
      await new Promise((resolve) => setTimeout(resolve, 0))
      document.removeEventListener('securitypolicyviolation', onViolation)

      const w = window as unknown as Record<string, unknown>
      return { styleOk, inlineRan: w.__cspInlineRan === true, violations }
    })

    expect(result.styleOk).toBe(true)
    expect(result.inlineRan, '内联脚本必须被 CSP 拦截').toBe(false)
    expect(result.violations.join(',')).toContain('script-src')
  } finally {
    await cleanup()
  }
})

test('页面已启用 CSP，且不是只声明 style-src 的空壳', async () => {
  const { page, cleanup } = await launch()
  try {
    const csp = await page.evaluate(() => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]')
      return meta?.getAttribute('content') ?? ''
    })
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toMatch(/frame-src https:\/\/hub\.virtamate\.com/)
    expect(csp).not.toContain('unsafe-eval')
  } finally {
    await cleanup()
  }
})
