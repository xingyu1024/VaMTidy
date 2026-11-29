import { join } from 'node:path'
import { app, shell } from 'electron'
import { CHANNEL, AppError, ERROR_CODE, type AppVersions, type ReleaseInfo } from '@vamtidy/contracts'
import { handle } from './router'
import { getStore, isAllowedKey } from '../store'
import { STORE_KEY } from '@vamtidy/contracts'
import { createLogger } from '../log'
import { getLogFilePath } from '../log'
import { assertHostAllowed } from '../net/whitelist'
import { getStartAnnouncements, getStartCarousel } from '../services/start/content'

const log = createLogger('AppService')

const UPDATE_API = 'https://api.github.com/repos/NaturalWhiteX/vamtidy-release/releases/latest'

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

  handle(CHANNEL.appGetCatalogItems, () => [])
  handle(CHANNEL.appGetFolderTree, () => [])
  handle(CHANNEL.appGetVarContent, () => [])
  handle(CHANNEL.appGetFilePrefs, () => [])
  handle(CHANNEL.appGetDirectoryItems, () => [])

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
  handle(CHANNEL.systemCheckAdmin, () => false)
  handle(CHANNEL.systemCheckNtfs, () => true)
  handle(CHANNEL.systemIsDarkMode, () => true)
  handle(CHANNEL.systemCheckVarExist, () => false)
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
    throw new AppError(ERROR_CODE.invalidArgument, `未声明的配置键：${key}`, '配置键必须在 contracts 中登记')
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
