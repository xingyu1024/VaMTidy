import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { shutdownAndCleanup } from './helpers'

/**
 * VaM Hub 页几何回归。
 *
 * 两条真实缺陷都只有跑起来才看得见：
 * 1. 整页吃了外壳 24px 内边距 → 高度少 48px（原版 `.hub-page` 绝对定位铺满）；
 * 2. `.hub__webview { display: block }` 覆盖了 Electron `<webview>` 的默认
 *    display，内部 iframe 停在初始化尺寸（1024×150），Hub 页看起来又窄又扁。
 *
 * 因此这里断言壳内盒子、guest 视口与遮罩行为，而不是只查 DOM 存在。
 */

const HUB_URL = 'https://hub.virtamate.com/resources/?categorytype=free'

async function launch(): Promise<{
  app: ElectronApplication
  page: Page
  cleanup: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-hub-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-hub-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'light',
      'ui.locale': 'zh-CN'
    })
  )
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    window.location.hash = '#/launch/hub'
  })
  await page.waitForTimeout(600)
  return {
    app,
    page,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, root])
  }
}

test('Hub 页铺满内容区，guest 视口跟随，加载遮罩随后撤掉', async () => {
  test.setTimeout(90_000)
  const { app, page, cleanup } = await launch()
  try {
    // 加载遮罩先出现（原版 loading-overlay + 「加载数据中...」）
    await expect(page.locator('.hub__loading')).toBeVisible()
    await expect(page.locator('.hub__loading')).toContainText('加载数据中')

    const boxes = await page.evaluate(() => {
      const box = (sel: string): number[] => {
        const el = document.querySelector(sel)
        if (!el) return []
        const r = el.getBoundingClientRect()
        return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
      }
      return {
        content: box('.app-content'),
        hub: box('.hub'),
        header: box('.hub__toolbar'),
        view: box('.hub__view'),
        webview: box('.hub__webview'),
        display: getComputedStyle(document.querySelector('.hub__webview') as Element).display
      }
    })

    // 铺满：与内容区同原点同尺寸（原版 .hub-page 绝对定位）
    expect(boxes.hub).toEqual(boxes.content)
    // 头部 66px（padding 16 + 34 按钮行），其余给内容容器
    expect(boxes.header[3]).toBe(66)
    expect(boxes.view[2]).toBe(boxes.hub[2])
    expect(boxes.view[3]).toBe(boxes.hub[3] - 66)
    expect(boxes.webview).toEqual(boxes.view)
    // 不得覆盖 webview 的 display（否则内部 iframe 不跟随尺寸）
    expect(boxes.display).not.toBe('block')

    // 页面入口与持久分区同原版
    const tag = await page.evaluate(() => {
      const wv = document.querySelector('webview')
      return { src: wv?.getAttribute('src'), partition: wv?.getAttribute('partition') }
    })
    expect(tag.src).toBe(HUB_URL)
    expect(tag.partition).toBe('persist:hub')

    // guest 视口等于宿主盒子（这条就是「窄」的直接证据）
    const guest = await app.evaluate(async ({ webContents }) => {
      for (const wc of webContents.getAllWebContents()) {
        if (wc.getType() !== 'webview') continue
        const raw = await wc
          .executeJavaScript('JSON.stringify({ w: innerWidth, h: innerHeight })')
          .catch(() => null)
        return raw ? (JSON.parse(raw) as { w: number; h: number }) : null
      }
      return null
    })
    expect(guest).not.toBeNull()
    expect(guest!.w).toBe(boxes.webview[2])
    expect(guest!.h).toBe(boxes.webview[3])

    // 加载完成后遮罩撤掉
    await expect(page.locator('.hub__loading')).toHaveCount(0, { timeout: 30_000 })

    // 关键不变量：遮罩撤掉后，webview 区域内不能有任何其它元素参与命中测试。
    // 曾经的真实缺陷：透明遮罩留在 DOM 里（或 webview 被 z-index:-1 隐藏后没恢复），
    // guest 画得出来、真实鼠标却全部被上层 DOM 吃掉，表现为「网页看得见、点不动」。
    const blockers = await page.evaluate(() => {
      const wv = document.querySelector('webview') as HTMLElement
      const r = wv.getBoundingClientRect()
      const frame = wv.parentElement as HTMLElement
      const frameStyle = getComputedStyle(frame)
      const wvStyle = getComputedStyle(wv)
      const hits: string[] = []
      for (const fy of [0.05, 0.5, 0.95]) {
        for (const fx of [0.05, 0.5, 0.95]) {
          const el = document.elementFromPoint(
            Math.round(r.x + r.width * fx),
            Math.round(r.y + r.height * fy)
          )
          const covered = !el || (el !== wv && !wv.contains(el) && !frame.contains(el))
          if (covered) hits.push(`${fx},${fy}:${el?.tagName ?? 'null'}`)
        }
      }
      return {
        hits,
        frameZ: frameStyle.zIndex,
        framePe: frameStyle.pointerEvents,
        frameOpacity: frameStyle.opacity,
        wvDisplay: wvStyle.display
      }
    })
    expect(blockers.hits).toEqual([])
    expect(blockers.frameZ).not.toBe('-1')
    expect(blockers.framePe).toBe('auto')
    expect(blockers.frameOpacity).toBe('1')
    expect(blockers.wvDisplay).not.toBe('block')
  } finally {
    await cleanup()
  }
})

test('Hub 内点击链接留在 webview，不跳系统浏览器（与 1.2.2 同口径）', async () => {
  test.setTimeout(120_000)

  /**
   * 全本地验证导航策略。
   *
   * 不依赖 hub.virtamate.com / example.com：本机网络受限时外站加载不可预期，
   * 而本用例要验的是 Electron 侧的守卫（放行 http(s)、不外跳、不新开窗口），
   * 与站点是否可达无关。因此用两个端口的本地服务制造同源与跨源导航。
   */
  const html = `<!doctype html><html><body><a id="next" href="/same">same</a></body></html>`
  const listen = () =>
    new Promise<Server>((resolve) => {
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(html)
      })
      server.listen(0, '127.0.0.1', () => resolve(server))
    })
  const servers: Server[] = [await listen(), await listen()]
  const portOf = (server: Server) => (server.address() as AddressInfo).port
  const originA = `http://127.0.0.1:${portOf(servers[0])}`
  const originB = `http://127.0.0.1:${portOf(servers[1])}`

  const { app, page, cleanup } = await launch()
  try {
    // 等 guest 挂上
    const guestId = await (async () => {
      for (let i = 0; i < 60; i++) {
        const id = await app.evaluate(({ webContents }) => {
          for (const wc of webContents.getAllWebContents()) {
            if (wc.getType() === 'webview') return wc.id
          }
          return null
        })
        if (id) return id
        await page.waitForTimeout(500)
      }
      return null
    })()
    expect(guestId).not.toBeNull()

    // 记录 shell.openExternal：任何一次调用都是「跳系统浏览器」
    await app.evaluate(({ shell }) => {
      const state = globalThis as unknown as { __opened: string[] }
      state.__opened = []
      shell.openExternal = async () => {
        state.__opened.push('openExternal')
      }
    })

    /** 只读 URL，不执行 JS：executeJavaScript 会等 load，网络受限时会挂住。 */
    const guestUrl = () =>
      app.evaluate(
        ({ webContents }, id) => webContents.fromId(id)?.getURL() ?? null,
        guestId as number
      )
    /** 不 await：导航会销毁执行上下文。 */
    const guestRun = (code: string) =>
      app.evaluate(
        ({ webContents }, args) => {
          webContents
            .fromId(args.id)
            ?.executeJavaScript(args.code)
            .catch(() => {})
          return true
        },
        { id: guestId as number, code }
      )
    const waitForUrl = async (predicate: (url: string) => boolean) => {
      for (let i = 0; i < 80; i++) {
        const current = await guestUrl()
        if (current && predicate(current)) return current
        await page.waitForTimeout(250)
      }
      return null
    }

    // 让 guest 落到本地页（主进程 loadURL 不触发 will-navigate，等价于初次加载）
    await app.evaluate(
      ({ webContents }, args) => {
        webContents
          .fromId(args.id)
          ?.loadURL(args.url)
          .catch(() => {})
      },
      { id: guestId as number, url: `${originA}/first` }
    )
    expect(await waitForUrl((u) => u.startsWith(`${originA}/first`))).not.toBeNull()

    // 同源导航：留在 webview
    await guestRun("location.href = '/same'")
    expect(await waitForUrl((u) => u === `${originA}/same`)).not.toBeNull()

    // 跨源导航：同样留在 webview（原版实测 → example.com 仍在 webview 内）
    await guestRun(`location.href = '${originB}/other'`)
    expect(await waitForUrl((u) => u === `${originB}/other`)).not.toBeNull()

    // 全程没有把任何链接交给系统浏览器
    expect(
      await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
    ).toEqual([])

    // target=_blank 不新开窗口（原版同样不产生新 target）
    await guestRun(
      "(() => { const a = document.createElement('a'); a.href = '/blank'; a.target = '_blank'; a.textContent = 'x'; document.body.appendChild(a); a.click(); return 'clicked' })()"
    )
    await page.waitForTimeout(2000)
    const windows = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => w.webContents.getURL())
    )
    expect(windows).toHaveLength(1)
  } finally {
    await cleanup()
    for (const server of servers) server.close()
  }
})
