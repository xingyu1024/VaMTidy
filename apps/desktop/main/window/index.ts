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

/** 渲染层自身的入口 URL（dev 为 http://localhost:xxxx，打包为 file://）。 */
function isAppUrl(url: string, appOrigin: string | null): boolean {
  if (appOrigin && url.startsWith(appOrigin)) return true
  return url.startsWith('file://')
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
  options: { appOrigin?: string | null } = {}
): void {
  const appOrigin = options.appOrigin ?? null

  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, appOrigin)) return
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
      sandbox: false,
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
  installNavigationGuards(mainWindow.webContents, { appOrigin })

  // webview 自身的 webContents 也要装守卫（它不经主窗口的 will-navigate）。
  mainWindow.webContents.on('did-attach-webview', (_event, guest) => {
    installNavigationGuards(guest, { appOrigin: null })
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
