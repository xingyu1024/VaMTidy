import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdir } from 'node:fs/promises'
import { app, nativeTheme, shell } from 'electron'
import {
  CHANNEL,
  AppError,
  ERROR_CODE,
  type AppVersions,
  type ReleaseInfo
} from '@vamtidy/contracts'
import { handle } from './router'
import { getStore, isAllowedKey } from '../store'
import { STORE_KEY } from '@vamtidy/contracts'
import { createLogger } from '../log'
import { getLogFilePath } from '../log'
import { assertHostAllowed } from '../net/whitelist'
import { getStartAnnouncements, getStartCarousel } from '../services/start/content'

const log = createLogger('AppService')

const UPDATE_API = 'https://api.github.com/repos/NaturalWhiteX/vamtidy-release/releases/latest'

const execFileAsync = promisify(execFile)

/**
 * NTFS 探测结果按盘符缓存（性能计划 P7）。
 * `ntfsProbes` 让并发请求共享同一次探测，避免同一盘符被同时探三次。
 */
const ntfsCache = new Map<string, boolean>()
const ntfsProbes = new Map<string, Promise<boolean>>()

/** 管理员探测结果（进程内缓存；权限不会中途变化，重复探测纯属浪费）。 */
let adminCache: boolean | null | undefined
const adminProbe = new Map<string, Promise<boolean | null>>()

function cacheAdmin(value: boolean): boolean {
  adminCache = value
  return value
}

/**
 * 应用元信息、配置存储、系统能力。
 *
 * 说明：原版把配置读写也放在 `c:*` 之外的裸通道（set-local / get-local…）里，
 * 且带一个敏感键黑名单。本仓改为正向白名单（isAllowedKey），语义更严，
 * 见 deviations D-06。
 */
export function registerAppHandlers(): void {
  handle(CHANNEL.appGetVersion, (): AppVersions => ({
    app: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }))

  handle(CHANNEL.appGetHostname, () => app.getName())
  handle(CHANNEL.appGetDeviceCode, () => 'local-device')
  handle(CHANNEL.appDeviceLogin, () => ({ signedIn: true, source: 'local' }))
  handle(CHANNEL.appCheckVersionValid, () => true)
  handle(CHANNEL.appGetAnnouncementList, () => {
    getStore().set(STORE_KEY.announcementLastFetch, Date.now())
    return getStartAnnouncements()
  })
  handle(CHANNEL.appGetCarouselList, () => getStartCarousel())

  handle(CHANNEL.appCheckNewVersion, async (): Promise<ReleaseInfo | null> => {
    const url = assertHostAllowed(UPDATE_API)
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'vamtidy' }
      })
      if (!res.ok) {
        throw new AppError(ERROR_CODE.networkFailed, `更新检查失败：HTTP ${res.status}`)
      }
      const json = (await res.json()) as {
        tag_name?: string
        name?: string
        body?: string
        published_at?: string
        html_url?: string
      }
      const current = app.getVersion()
      const latest = (json.tag_name ?? '').replace(/^v/, '')
      getStore().set(STORE_KEY.lastUpdateCheck, Date.now())
      return {
        version: latest,
        name: json.name ?? latest,
        notes: json.body ?? '',
        publishedAt: json.published_at ?? '',
        url: json.html_url ?? '',
        isNewer: compareVersions(latest, current) > 0
      }
    } catch (err) {
      log.warn('更新检查失败', err)
      throw err
    }
  })

  handle(CHANNEL.appQuit, () => {
    app.quit()
    return true
  })
  handle(CHANNEL.appOpenDevTools, () => true)
  handle(CHANNEL.appOpenLogsFolder, async () => {
    await shell.openPath(join(getLogFilePath(), '..'))
    return true
  })

  // ── 系统能力 ──────────────────────────────────────────────────
  /**
   * 管理员判定（1.2.2 的 `system.checkAdmin`）。
   *
   * 原版实测两次探测：先 PowerShell 读 `WindowsPrincipal.IsInRole(Administrator)`，
   * 失败则回退 `fltmc.exe`（status 0 → 是，5 → 否）。
   *
   * 回归（alignment-plan C3）：早前这里恒返回 `false`，于是「按需启动」的
   * 环境检查**永远报管理员未启用**——用户看到的是一条假结论。
   *
   * 返回值语义保留原版的三态：`true` 确定是管理员、`false` 确定不是、
   * `null` 探测失败（无法判断，UI 应显示「未知」而不是「未启用」）。
   */
  handle(CHANNEL.systemCheckAdmin, async (): Promise<boolean | null> => {
    if (process.platform !== 'win32') return null

    const cached = adminCache
    if (cached !== undefined) return cached

    const pending = adminProbe.get('admin')
    if (pending) return pending

    const probe = (async (): Promise<boolean | null> => {
      const script =
        '[bool]([Security.Principal.WindowsPrincipal]' +
        '[Security.Principal.WindowsIdentity]::GetCurrent())' +
        '.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
      try {
        const { stdout } = await execFileAsync('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          script
        ])
        const text = String(stdout).trim().toLowerCase()
        if (text === 'true') return cacheAdmin(true)
        if (text === 'false') return cacheAdmin(false)
      } catch {
        // PowerShell 不可用（策略禁止 / 被裁剪）：落到 fltmc 回退
      }
      try {
        await execFileAsync('fltmc.exe', [])
        return cacheAdmin(true)
      } catch (error) {
        // fltmc 以 5 退出 = 明确不是管理员；其它失败说明探测本身不可用
        const code = (error as { code?: number | string }).code
        if (code === 5) return cacheAdmin(false)
        return null
      }
    })()

    adminProbe.set('admin', probe)
    try {
      return await probe
    } finally {
      adminProbe.delete('admin')
    }
  })
  // 1.2.2 的判定：`[System.IO.DriveInfo]::new(<drive>).DriveFormat` 是否 ntfs
  // （软链/硬链前提）。这里同语义，但把盘符作为参数传入，不拼接命令行，
  // 避免路径里的引号注入。
  //
  // 回归（性能计划 P7）：早期用 `execFileSync`，实测单次 318 ms 全程阻塞主进程
  // 事件循环（IPC / 重绘 / 文件监听全部停摆）。改异步 `execFile` + 按盘符缓存后，
  // 同一盘符只探一次，且探测期间不挡事件循环。
  handle(CHANNEL.systemCheckNtfs, async (_e, path: unknown) => {
    if (typeof path !== 'string' || !path || process.platform !== 'win32') return false
    const drive = path.slice(0, 2).toUpperCase()
    if (!/^[A-Z]:$/.test(drive)) return false
    const cached = ntfsCache.get(drive)
    if (cached !== undefined) return cached

    const pending = ntfsProbes.get(drive)
    if (pending) return pending

    const probe = (async (): Promise<boolean> => {
      try {
        const script = `[System.IO.DriveInfo]::new('${drive}').DriveFormat`
        const { stdout } = await execFileAsync('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          script
        ])
        const ok = String(stdout).trim().toLowerCase() === 'ntfs'
        ntfsCache.set(drive, ok)
        return ok
      } catch {
        // 探测失败不缓存：可能是暂时性错误，下次再试
        return false
      } finally {
        ntfsProbes.delete(drive)
      }
    })()
    ntfsProbes.set(drive, probe)
    return probe
  })
  // 1.2.2 读系统深浅色偏好；恒 true 会让浅色主题在系统浅色时也走深色分支。
  handle(CHANNEL.systemIsDarkMode, () => nativeTheme.shouldUseDarkColors)

  /**
   * 「这个目录里有没有 VAR 包」（1.2.2 的 `system.checkVarExist`）。
   *
   * 回归（alignment-plan C4）：早前恒 `false`，于是依赖它的入口永远认为
   * 「没有包」。这里改成真的读目录，只数一层 `.var`（与原版语义一致：
   * 它问的是「是不是一个 VaM 安装目录」，不是「整库有没有包」）。
   */
  handle(CHANNEL.systemCheckVarExist, async (_e, dir: unknown): Promise<boolean> => {
    if (typeof dir !== 'string' || !dir) return false
    const addonDir = join(dir, 'AddonPackages')
    try {
      const entries = await readdir(addonDir, { withFileTypes: true })
      return entries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.var'))
    } catch {
      return false
    }
  })
  handle(CHANNEL.systemConsoleLog, (_e, ...args: unknown[]) => {
    log.info('[renderer]', args)
    return true
  })
  handle(CHANNEL.systemOpenUrl, async (_e, url: string) => {
    assertHostAllowed(url)
    await shell.openExternal(url)
    return true
  })
  handle(CHANNEL.systemOpenUrls, async (_e, urls: string[]) => {
    for (const url of urls) assertHostAllowed(url)
    for (const url of urls) await shell.openExternal(url)
    return true
  })

  // ── 配置存储（白名单键） ──────────────────────────────────────
  handle(CHANNEL.storeSet, (_e, key: string, value: unknown) => {
    assertKey(key)
    getStore().set(key as never, value as never)
    return true
  })
  handle(CHANNEL.storeSetObject, (_e, key: string, value: unknown) => {
    assertKey(key)
    getStore().set(key as never, value as never)
    return true
  })
  handle(CHANNEL.storeGet, (_e, key: string) => {
    assertKey(key)
    return getStore().get(key as never)
  })
  handle(CHANNEL.storeGetObject, (_e, key: string) => {
    assertKey(key)
    return getStore().get(key as never)
  })
  handle(CHANNEL.storeDelete, (_e, key: string) => {
    assertKey(key)
    getStore().delete(key as never)
    return true
  })
  handle(CHANNEL.storeKeys, () => Object.values(STORE_KEY))

  log.info('app 通道已注册')
}

function assertKey(key: string): void {
  if (!isAllowedKey(key)) {
    throw new AppError(
      ERROR_CODE.invalidArgument,
      `未声明的配置键：${key}`,
      '配置键必须在 contracts 中登记'
    )
  }
}

/** 语义化版本比较，仅比较点分段数字。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const left = pa[i] ?? 0
    const right = pb[i] ?? 0
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}
