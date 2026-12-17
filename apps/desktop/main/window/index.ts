import { BrowserWindow, shell, type WebContents } from 'electron'
import { isHostAllowed } from '../net/whitelist'
import { createLogger } from '../log'

const log = createLogger('MainWindow')

const WINDOW_DEFAULTS = {
  width: 1200,
  height: 800,
  minWidth: 1100,
  minHeight: 600,
  backgroundColor: '#101014'
} as const

/** webview 只允许挂载 VaM Hub（hub 页在渲染层写死了同一个地址）。 */
const ALLOWED_WEBVIEW_ORIGINS: readonly string[] = ['https://hub.virtamate.com']

let mainWindow: BrowserWindow | null = null

/** 窗口标题：与 1.2.2 一致带版本号，预发布版加「（测试版）」。 */
export function getWindowTitle(version: string, isPrerelease: boolean): string {
  return `VaMTidy ${version}${isPrerelease ? '（测试版）' : ''}`
}

/**
 * 外链放行判定：只允许白名单主机（https）。
 *
 * 回归（P0）：此前 `setWindowOpenHandler` 对**任意** URL 直接
 * `shell.openExternal(url)`，`file:` / 自定义 scheme 也会交给系统处理，
 * 是一条可从渲染层直达系统的链路。
 */
export function isExternalUrlAllowed(url: string): boolean {
  return isHostAllowed(url)
}

function openExternalIfAllowed(url: string): void {
  if (!isExternalUrlAllowed(url)) {
    log.warn('已拦截非白名单外链', { url })
    return
  }
  void shell.openExternal(url)
}

/**
 * 渲染层自身的入口 URL（dev 为 `http://localhost:xxxx`，打包为 `file://`）。
 *
 * 回归（性能计划 S8 顺带修的真实缺陷）：原实现用 `url.startsWith(appOrigin)`。
 * 前缀比较会把 `http://localhost:5173.evil.com` 判成自身页面——虽然
 * `will-navigate` 之后再被外链白名单兜住，但这层判定本身不该是可绕过的。
 * 现在解析出 `origin` 做**相等**比较（`URL.origin` 天然不含路径与端口歧义）。
 *
 * `file://` 同理：只接受本应用自己的入口文件，不接受任意本地 HTML
 * （否则渲染层跳到一个被篡改的 `file://` 页面就脱离了 CSP 之外的约束）。
 */
function isAppUrl(url: string, appOrigin: string | null, entryFile: string | null): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol === 'file:') {
    if (!entryFile) return false
    // 归一化路径后逐字比较，避免 `entry.html?x`、`entry.html/../evil` 之类
    return decodeURIComponent(parsed.pathname).replace(/\\/g, '/') === entryFile.replace(/\\/g, '/')
  }
  if (!appOrigin) return false
  try {
    return parsed.origin === new URL(appOrigin).origin
  } catch {
    return false
  }
}

/**
 * 给窗口（含 webview 的 webContents）装上统一的导航守卫。
 *
 * - `will-navigate`：禁止离开应用自身页面；白名单外链转交系统浏览器；
 * - `setWindowOpenHandler`：一律 deny，白名单外链转交系统浏览器；
 * - `will-attach-webview`：只允许 Hub，并强制移除 preload / node 能力；
 * - 权限请求（摄像头、通知、地理位置…）一律拒绝。
 */
export function installNavigationGuards(
  contents: WebContents,
  options: { appOrigin?: string | null; entryFile?: string | null } = {}
): void {
  const appOrigin = options.appOrigin ?? null
  const entryFile = options.entryFile ?? null

  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, appOrigin, entryFile)) return
    event.preventDefault()
    openExternalIfAllowed(url)
  })

  contents.setWindowOpenHandler(({ url }) => {
    openExternalIfAllowed(url)
    return { action: 'deny' }
  })

  contents.on('will-attach-webview', (event, webPreferences, params) => {
    // 预加载脚本与 node 集成绝不下发给 webview，即使渲染层写了属性。
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true

    const src = params.src ?? ''
    let allowed: boolean
    try {
      allowed = ALLOWED_WEBVIEW_ORIGINS.includes(new URL(src).origin)
    } catch {
      allowed = false
    }
    if (!allowed) {
      log.warn('已拦截非白名单 webview', { src })
      event.preventDefault()
    }
  })

  contents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    log.warn('已拒绝权限请求', { permission })
    callback(false)
  })
}

function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * webview（Hub）专用守卫：放行 http(s) 站内/站间导航，拦截 file: 与自定义 scheme。
 *
 * 与 1.2.2 的差异只在「保留 file: 拦截」这一条——原版完全不加守卫。
 * `target=_blank` / `window.open` 一律 deny：原版靠主窗口的
 * `setWindowOpenHandler` 同样不新开窗口（实测点 `_blank` 链接不产生新 target）。
 */
export function installWebviewGuards(contents: WebContents): void {
  contents.on('will-navigate', (event, url) => {
    if (isHttpUrl(url)) return
    log.warn('已拦截 webview 导航', { url })
    event.preventDefault()
  })

  contents.setWindowOpenHandler(() => ({ action: 'deny' }))

  contents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    log.warn('已拒绝 webview 权限请求', { permission })
    callback(false)
  })
}

export function createMainWindow(options: {
  version: string
  isPrerelease: boolean
  preloadPath: string
  iconPath: string
  devUrl?: string
  rendererHtml: string
}): BrowserWindow {
  mainWindow = new BrowserWindow({
    ...WINDOW_DEFAULTS,
    show: false,
    autoHideMenuBar: true,
    title: getWindowTitle(options.version, options.isPrerelease),
    icon: options.iconPath,
    webPreferences: {
      preload: options.preloadPath,
      // preload 只用 electron 的 contextBridge/ipcRenderer + contracts（纯 JS），
      // 没有 Node 内置模块依赖，因此可以开沙箱：渲染进程被攻破后拿不到 Node 能力。
      sandbox: true,
      // hub 页用 webview 承载 VaM Hub；与原版一致
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    mainWindow?.setMenu(null)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 外链一律用系统浏览器打开，禁止应用内导航；仅白名单主机放行。
  const appOrigin = options.devUrl ? new URL(options.devUrl).origin : null
  // file:// 形态下只认这一个入口文件（见 isAppUrl 的注释）
  const entryFile = options.rendererHtml.replace(/\\/g, '/')
  installNavigationGuards(mainWindow.webContents, { appOrigin, entryFile })

  // webview（Hub）与 1.2.2 同口径：**不拦站内导航**。
  //
  // 这里曾复用 installNavigationGuards(guest, { appOrigin: null })，后果是
  // Hub 里每点一个链接都判成「离开应用」→ preventDefault + shell.openExternal，
  // 页面永远停在入口页、点击全部跳系统浏览器。原版主进程只给主窗口装了
  // setWindowOpenHandler，webview 自身没有任何 will-navigate 守卫（实测：
  // Hub → hub.virtamate.com/help/terms/ 留在 webview；→ example.com 也留在 webview）。
  //
  // 保留的约束只有一条：不允许 webview 跳到 file: / 自定义 scheme
  // （渲染层若被注入，这是唯一能把 guest 变成本地文件读取器的路径）。
  mainWindow.webContents.on('did-attach-webview', (_event, guest) => {
    installWebviewGuards(guest)
  })

  if (options.devUrl) {
    void mainWindow.loadURL(options.devUrl)
  } else {
    void mainWindow.loadFile(options.rendererHtml)
  }

  return mainWindow
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}
