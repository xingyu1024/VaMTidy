import { BrowserWindow, shell } from 'electron'
import { normalize, resolve } from 'node:path'
import {
  AppError,
  CHANNEL,
  ERROR_CODE,
  PUSH,
  STORE_KEY,
  type BrowserDownloadRequest,
  type DownloadBatchResult,
  type HubPackageInfo,
  type PushName
} from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'
import { getStore, getGameRoots } from '../store'
import { isInside } from '../util/path-guard'
import { assertHostAllowed } from '../net/whitelist'
import { BrowserBatchDownloader } from '../services/download/browser-batch'
import { fetchHubPackages } from '../services/download/hub'
import { DownloadQueue } from '../services/download/queue'

const log = createLogger('DownloadHandler')

/**
 * 下载域接线：调用语义对齐 1.2.2（见 services/download/*）。
 *
 * - `download.varFiles` 是进程内 HTTP 队列（真实进度推送）；
 * - `download.start` 是「外部浏览器批量打开」，只有批次/倒计时推送；
 * - `download.pause|resume|stop|skip` 只作用于浏览器批次（原版语义）；
 * - `download.cancel` 只作用于 HTTP 队列。
 */

function sendPush(channel: PushName, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function asStringArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value)) {
    throw new AppError(ERROR_CODE.invalidArgument, `${what} 必须是字符串数组`)
  }
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new AppError(ERROR_CODE.invalidArgument, `${what} 必须是字符串数组`)
    }
    out.push(item)
  }
  return out
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

/**
 * 依赖补全的下载目录（原版 `download-dependency-save-path`）。
 *
 * 原版允许用户把依赖下载到任意目录，不要求在库根内；这里保留同一语义，
 * 但把「库根之外」限定为**用户在依赖下载弹窗里亲自选定的目录**（存进配置键），
 * 避免渲染层任意写盘。库根内的目标（下载页的 AddonPackages）继续放行。
 */
function resolveDownloadDir(outputDir: string): string {
  const target = normalize(resolve(outputDir))
  for (const root of getGameRoots()) {
    if (isInside(root, target)) return target
  }
  const configured = String(getStore().get(STORE_KEY.downloadDependencySavePath) ?? '').trim()
  if (configured && isInside(configured, target)) return target
  throw new AppError(
    ERROR_CODE.pathOutsideRoot,
    `下载目录不在允许的目录内：${outputDir}`,
    '请选择 VaM 库根目录，或先在「补全依赖」里选择下载路径'
  )
}

let activeQueue: DownloadQueue | null = null
let browserBatch: BrowserBatchDownloader | null = null

function getBrowserBatch(): BrowserBatchDownloader {
  if (browserBatch) return browserBatch
  browserBatch = new BrowserBatchDownloader(
    (url) => shell.openExternal(url),
    (event) => {
      if (event.type === 'batch') {
        sendPush(PUSH.downloadBatchDone, event.progress)
      } else if (event.type === 'tick') {
        sendPush(PUSH.downloadCountdownTick, { remaining: event.remaining })
      } else {
        sendPush(PUSH.downloadComplete)
      }
    }
  )
  return browserBatch
}

function createQueue(): DownloadQueue {
  const store = getStore()
  const concurrency = clampInteger(store.get(STORE_KEY.downloadConcurrency), 3, 1, 16)
  const speedLimitKBps = Math.max(
    0,
    Number(store.get(STORE_KEY.downloadSpeedLimitKBps)) || 0
  )
  return new DownloadQueue({
    concurrency,
    speedLimitKBps,
    onEvent: (event) => {
      switch (event.type) {
        case 'percent':
          sendPush(PUSH.downloadPercent, event.percent)
          break
        case 'eta':
          sendPush(PUSH.downloadEta, event.seconds)
          break
        case 'speed':
          sendPush(PUSH.downloadSpeed, event.kbps)
          break
        case 'filename':
          sendPush(PUSH.downloadFilename, event.filename)
          break
        case 'message':
          sendPush(PUSH.downloadMessage, event.message)
          break
        case 'progressIndex':
          sendPush(PUSH.downloadProgressIndex, event.done)
          break
        case 'indexSuccess':
          sendPush(PUSH.downloadIndexSuccess, event.index)
          break
        case 'indexFailed':
          sendPush(PUSH.downloadIndexFailed, {
            index: event.index,
            url: event.url,
            error: event.error
          })
          break
        case 'retrying':
          sendPush(PUSH.downloadRetrying, {
            attempt: event.attempt,
            maxRetries: event.maxRetries,
            error: event.error
          })
          break
        case 'skipped':
          sendPush(PUSH.downloadSkipped, event.filename)
          break
        case 'finished':
          sendPush(PUSH.downloadFinished)
          break
      }
    }
  })
}

export function registerDownloadHandlers(): void {
  handle(CHANNEL.downloadGetInfo, (_e, packageNames: unknown): Promise<HubPackageInfo[] | null> =>
    fetchHubPackages(asStringArray(packageNames, 'packageNames'))
  )

  handle(CHANNEL.downloadStart, (_e, request: BrowserDownloadRequest) => {
    if (!request || typeof request !== 'object') {
      throw new AppError(ERROR_CODE.invalidArgument, '缺少下载参数')
    }
    const urls = asStringArray(request.urls, 'urls')
    if (urls.length === 0) {
      throw new AppError(ERROR_CODE.invalidArgument, '没有可打开的下载链接')
    }
    for (const url of urls) assertHostAllowed(url)
    const result = getBrowserBatch().start({
      urls,
      intervalSeconds: request.intervalSeconds,
      batchSize: request.batchSize
    })
    log.info(`浏览器批量下载开始：${result.total} 个链接`)
    return result
  })

  handle(CHANNEL.downloadPause, () => getBrowserBatch().pause())
  handle(CHANNEL.downloadResume, () => getBrowserBatch().resume())
  handle(CHANNEL.downloadStop, () => getBrowserBatch().stop())
  handle(CHANNEL.downloadSkip, () => getBrowserBatch().skip())

  handle(CHANNEL.downloadCancel, () => activeQueue?.cancel() ?? false)

  handle(
    CHANNEL.downloadVarFiles,
    async (
      _e,
      urlList: unknown,
      outputDir: unknown,
      filenameList?: unknown
    ): Promise<DownloadBatchResult> => {
      const urls = asStringArray(urlList, 'urlList')
      const filenames =
        filenameList === undefined || filenameList === null
          ? undefined
          : asStringArray(filenameList, 'filenames')
      if (filenames && filenames.length !== urls.length) {
        throw new AppError(ERROR_CODE.invalidArgument, '下载文件名数量与链接数量不一致')
      }
      if (typeof outputDir !== 'string' || outputDir.trim() === '') {
        throw new AppError(ERROR_CODE.invalidArgument, '下载目录不能为空')
      }
      for (const url of urls) assertHostAllowed(url)
      const targetDir = resolveDownloadDir(outputDir)
      if (activeQueue?.isRunning) {
        throw new AppError(ERROR_CODE.alreadyExists, '已有下载任务在进行', '请先取消当前任务')
      }
      const queue = createQueue()
      activeQueue = queue
      log.info(`HTTP 下载开始：${urls.length} 个文件 → ${targetDir}`)
      try {
        return await queue.run(urls, targetDir, filenames)
      } finally {
        if (activeQueue === queue) activeQueue = null
      }
    }
  )

  log.info('download 通道已注册（HTTP 队列 + 浏览器批量）')
}
