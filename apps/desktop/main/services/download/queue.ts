import { open, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'
import type { DownloadBatchResult } from '@vamtidy/contracts'
import { assertHostAllowed } from '../../net/whitelist'
import { isInside } from '../../util/path-guard'
import { forEachConcurrent } from '../../util/concurrency'

/**
 * HTTP 下载队列 —— 对齐 1.2.2 `DownloadHandler` 的主链路。
 *
 * 原版行为（从 `app.asar` 的 `dist/main/index.js` 实测）：
 * - 3 个 worker 并发，5 次重试，退避 1s→10s；
 * - 支持 Range 续传；响应 416 时删掉半截文件重来；
 * - 同名同大小文件直接跳过（发 `downloadSkipped`）；
 * - 30 秒无数据判定停滞；单次请求 10 秒建连超时；
 * - 每 500ms 推送聚合进度 / 速度(KB/s) / ETA / 当前文件名；
 * - 取消时销毁连接，且不推 `downloadFinished`。
 *
 * 与原版的两处刻意差异（登记在 deviations D-30）：
 * 1. 出站请求逐跳过白名单（原版无白名单）；
 * 2. 支持 `download.concurrency` / `download.speedLimitKBps` 两个本仓配置键。
 */

const DEFAULT_CONCURRENCY = 3
const DEFAULT_RETRIES = 5
const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_STALL_MS = 30_000
const PROGRESS_INTERVAL_MS = 500
const MAX_REDIRECTS = 5
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36'

export type DownloadQueueEvent =
  | { type: 'percent'; percent: number }
  | { type: 'eta'; seconds: number }
  | { type: 'speed'; kbps: number }
  | { type: 'filename'; filename: string }
  | { type: 'message'; message: string }
  | { type: 'progressIndex'; done: number }
  | { type: 'indexSuccess'; index: number }
  | { type: 'indexFailed'; index: number; url: string; error: string }
  | { type: 'retrying'; attempt: number; maxRetries: number; error: string }
  | { type: 'skipped'; filename: string }
  | { type: 'finished' }

export interface DownloadQueueOptions {
  concurrency?: number
  /** 全队列合计限速，0 = 不限 */
  speedLimitKBps?: number
  retries?: number
  timeoutMs?: number
  stallMs?: number
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  onEvent: (event: DownloadQueueEvent) => void
}

interface Task {
  url: string
  index: number
  /** Hub 给出的目标文件名；缺省时退回 Content-Disposition / URL 尾段。 */
  filename?: string
}

interface ActiveFile {
  filename: string
  downloaded: number
}

interface FetchedResponse {
  response: Response
  finalUrl: string
}

function abortedError(): AppError {
  return new AppError(ERROR_CODE.aborted, '下载已取消')
}

function networkError(message: string, hint?: string): AppError {
  return new AppError(ERROR_CODE.networkFailed, message, hint)
}

/** 失败后是否值得重试：主机/参数错误重试也不会变好。 */
function isRetryable(error: unknown): boolean {
  return !(
    error instanceof AppError &&
    (error.code === ERROR_CODE.hostNotAllowed ||
      error.code === ERROR_CODE.invalidArgument ||
      error.code === ERROR_CODE.aborted)
  )
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 原版 `formatSize` 的用途只是进度文案，单位与小数位保持一致即可。 */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit === 0 ? Math.round(value) : value.toFixed(2)} ${units[unit]}`
}

/**
 * 从 `Content-Disposition` 取文件名，兼容原版三种写法：
 * `filename*=UTF-8''...`、带引号、不带引号（按 latin1→utf8 修正）。
 */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null
  try {
    const extended = header.match(/filename\*\s*=\s*(?:UTF-8|utf-8)'[^']*'(.+?)(?:;|$)/i)
    if (extended) return decodeURIComponent(extended[1].trim())
    const quoted = header.match(/filename\s*=\s*"(.+?)"/i)
    if (quoted) return decodeLatin1Utf8(quoted[1])
    const bare = header.match(/filename\s*=\s*([^\s;]+)/i)
    if (bare) return decodeLatin1Utf8(bare[1])
  } catch {
    return null
  }
  return null
}

function decodeLatin1Utf8(value: string): string {
  // 原版用 Buffer latin1→utf8 修正服务端把 UTF-8 当 latin1 发的文件名。
  // 纯 ASCII 时结果不变；这里避免 Buffer 的 latin1 在含非 latin1 字符时抛错。
  if (!/[\u0080-\u00ff]/.test(value)) return value
  return Buffer.from(value, 'latin1').toString('utf8') || value
}

/** 半成品文件后缀：下载先写 `.part`，完成后 rename 成最终名。 */
export const DOWNLOAD_PART_SUFFIX = '.part'

/**
 * 孤儿 `.part` 的存活上限。
 *
 * 取消与重试都会主动删 `.part`，但进程崩溃 / 断电 / 被强杀时删不掉。
 * 这些文件不以 `.var` 结尾，文件监听与索引都看不到，于是会一直占着磁盘。
 *
 * 关于续传：`downloadOne` 的断点续传只发生在**同一批次的重试循环**里
 * （`lastFilename` 是函数内局部变量，首次尝试前恒为 null），所以跨批次的
 * 旧 `.part` **不会**被当成续传起点、不会拼出坏包。这里清理纯粹是为了
 * 回收磁盘——但仍要清：4k 库补依赖时中断一次就可能留下几十个半截文件。
 *
 * 24 小时足够覆盖任何一次正常下载（4k 库全量补依赖也远小于此），
 * 又不会误删「用户今天暂停、明天继续」的预期——本仓没有跨进程续传语义，
 * 所以超过一天的一定是孤儿。
 */
export const ORPHAN_PART_MAX_AGE_MS = 24 * 60 * 60 * 1000

function partPathOf(target: string): string {
  return `${target}${DOWNLOAD_PART_SUFFIX}`
}

/**
 * 清理目录下的孤儿 `.part`（递归，只删超过 `maxAgeMs` 的）。
 *
 * 在下载批次开始前调用：此时本进程没有任何进行中的下载，目录里现存的
 * `.part` 要么是上次崩溃留下的，要么是其他程序写的（后者不该被我们删，
 * 但 `AddonPackages` 是本应用管理的目录，这个前提成立）。
 *
 * 返回删除数量；单个文件失败不影响其他文件（尽力而为）。
 */
export async function pruneOrphanParts(
  dir: string,
  options: { maxAgeMs?: number; now?: () => number } = {}
): Promise<number> {
  const maxAgeMs = options.maxAgeMs ?? ORPHAN_PART_MAX_AGE_MS
  const now = options.now ?? Date.now
  let removed = 0

  const walk = async (current: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true, encoding: 'utf8' })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        // 软链目录不递归：`link-packages` 等指向库外，删那里的文件是越界操作
        if (entry.name.toLowerCase() === 'link-packages') continue
        if (entry.name.toLowerCase() === 'link-folders') continue
        if (entry.name.toLowerCase() === 'depend') continue
        await walk(full)
        continue
      }
      if (!entry.name.toLowerCase().endsWith(DOWNLOAD_PART_SUFFIX)) continue
      const info = await stat(full).catch(() => null)
      if (!info?.isFile()) continue
      if (now() - info.mtimeMs < maxAgeMs) continue
      try {
        await unlink(full)
        removed += 1
      } catch {
        // 被占用或权限不足：留给下次
      }
    }
  }

  await walk(dir)
  return removed
}

/** 只保留文件名本身，并清掉 Windows 非法字符，避免 `../` 落盘到目录外。 */
export function safeFilename(input: string | null | undefined): string {
  if (!input) return 'downloaded_file'
  const base = input.replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = [...base]
    .map((char) => (char.charCodeAt(0) < 0x20 || '<>:"|?*'.includes(char) ? '_' : char))
    .join('')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'downloaded_file'
  return cleaned
}

/** 全队列共享的字节预算，避免多个 worker 各自限速导致合计超限。 */
class ByteRateLimiter {
  private readonly perMs: number
  private used = 0
  private windowStart: number

  constructor(
    limitKBps: number,
    private readonly now: () => number,
    private readonly sleep: (ms: number) => Promise<void>
  ) {
    this.perMs = (Math.max(0, limitKBps) * 1024) / 1000
    this.windowStart = now()
  }

  async throttle(bytes: number): Promise<void> {
    if (this.perMs <= 0 || bytes <= 0) return
    const now = this.now()
    // 空闲超过 5 秒后重新开窗，避免攒出一次突发。
    if (now - this.windowStart > 5000) {
      this.windowStart = now
      this.used = 0
    }
    this.used += bytes
    const targetMs = this.used / this.perMs
    const elapsed = this.now() - this.windowStart
    if (targetMs > elapsed) await this.sleep(Math.ceil(targetMs - elapsed))
  }
}

export class DownloadQueue {
  private readonly concurrency: number
  private readonly speedLimitKBps: number
  private readonly retries: number
  private readonly timeoutMs: number
  private readonly stallMs: number
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly onEvent: (event: DownloadQueueEvent) => void

  private controller: AbortController | null = null
  private running = false
  private finishedBytes = 0
  private totalBytes = 0
  private readonly counted = new Set<number>()
  private readonly active = new Map<number, ActiveFile>()
  private readonly targets = new Map<number, string>()
  private completed = 0
  private processed = 0
  private failed = 0
  private skipped = 0
  private lastSampleBytes = 0
  private lastSampleAt = 0

  constructor(options: DownloadQueueOptions) {
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY))
    this.speedLimitKBps = Math.max(0, options.speedLimitKBps ?? 0)
    this.retries = Math.max(1, Math.floor(options.retries ?? DEFAULT_RETRIES))
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.stallMs = Math.max(1000, options.stallMs ?? DEFAULT_STALL_MS)
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.sleep =
      options.sleep ??
      ((ms) => {
        const { promise, resolve } = Promise.withResolvers<void>()
        setTimeout(resolve, ms)
        return promise
      })
    this.onEvent = options.onEvent
  }

  get isRunning(): boolean {
    return this.running
  }

  /** 取消当前批次：中断连接、删除半截文件、不推 `finished`。 */
  cancel(): boolean {
    if (!this.controller || !this.running) return false
    this.controller.abort()
    return true
  }

  async run(
    urls: readonly string[],
    outputDir: string,
    filenames?: readonly string[]
  ): Promise<DownloadBatchResult> {
    if (this.running) {
      throw new AppError(
        ERROR_CODE.alreadyExists,
        '已有下载任务在进行',
        '请等待当前队列结束或先取消'
      )
    }
    if (urls.length === 0) return { started: 0, completed: 0, failed: 0, skipped: 0 }
    for (const url of urls) assertHostAllowed(url)

    this.running = true
    this.finishedBytes = 0
    this.totalBytes = 0
    this.counted.clear()
    this.active.clear()
    this.targets.clear()
    this.completed = 0
    this.processed = 0
    this.failed = 0
    this.skipped = 0
    this.lastSampleAt = this.now()
    this.lastSampleBytes = 0
    this.controller = new AbortController()
    const signal = this.controller.signal
    const limiter = new ByteRateLimiter(this.speedLimitKBps, this.now, this.sleep)

    await mkdir(outputDir, { recursive: true })
    // 批次开始前没有本进程的下载在跑，目录里过期的 `.part` 只可能是崩溃残留。
    // 清理只为回收磁盘（跨批次不续传，见 pruneOrphanParts 的说明）。
    await pruneOrphanParts(outputDir, { now: this.now }).catch(() => 0)
    const tasks: Task[] = urls.map((url, index) => ({ url, index, filename: filenames?.[index] }))
    const progressTimer = setInterval(() => this.emitProgress(), PROGRESS_INTERVAL_MS)

    try {
      await forEachConcurrent(tasks, this.concurrency, async (task) => {
        if (signal.aborted) return
        try {
          await this.downloadOne(task, outputDir, signal, limiter)
        } catch (error) {
          if (signal.aborted) return
          this.failed++
          this.onEvent({
            type: 'indexFailed',
            index: task.index,
            url: task.url,
            error: errorText(error)
          })
        } finally {
          if (!signal.aborted) {
            this.processed++
            this.onEvent({ type: 'progressIndex', done: this.processed })
          }
        }
      })
    } finally {
      clearInterval(progressTimer)
      this.running = false
      this.controller = null
    }

    if (signal.aborted) {
      for (const target of this.targets.values()) {
        await unlink(target).catch(() => undefined)
      }
      this.targets.clear()
      this.active.clear()
      throw abortedError()
    }

    this.emitProgress()
    this.onEvent({ type: 'finished' })
    return {
      started: urls.length,
      completed: this.completed,
      failed: this.failed,
      skipped: this.skipped
    }
  }

  private emitProgress(): void {
    const current =
      this.finishedBytes + [...this.active.values()].reduce((sum, f) => sum + f.downloaded, 0)
    const elapsed = (this.now() - this.lastSampleAt) / 1000
    const delta = Math.max(0, current - this.lastSampleBytes)
    const kbps = elapsed > 0 ? delta / 1024 / elapsed : 0
    const percent =
      this.totalBytes > 0
        ? Math.min(100, Math.round((current / this.totalBytes) * 10_000) / 100)
        : this.finishedBytes > 0 && this.active.size === 0
          ? 100
          : 0
    const remaining = Math.max(this.totalBytes - current, 0)
    const eta = this.totalBytes > 0 && kbps > 0 ? Math.ceil(remaining / (kbps * 1024)) : 0

    this.onEvent({
      type: 'message',
      message:
        this.totalBytes > 0
          ? `${formatSize(current)} / ${formatSize(this.totalBytes)}`
          : formatSize(current)
    })
    this.onEvent({ type: 'percent', percent })
    this.onEvent({ type: 'eta', seconds: eta })
    this.onEvent({ type: 'speed', kbps: Math.round(kbps) })

    const names = [...this.active.values()].map((file) => file.filename).filter(Boolean)
    if (names.length > 1) this.onEvent({ type: 'filename', filename: `${names.length} 个文件` })
    else if (names.length === 1) this.onEvent({ type: 'filename', filename: names[0] })

    this.lastSampleBytes = current
    this.lastSampleAt = this.now()
  }

  private async downloadOne(
    task: Task,
    outputDir: string,
    signal: AbortSignal,
    limiter: ByteRateLimiter
  ): Promise<void> {
    let lastFilename: string | null = null
    let lastError: unknown = null

    for (let attempt = 0; attempt < this.retries; attempt++) {
      if (signal.aborted) throw abortedError()
      /** 半成品路径（`<name>.var.part`），断点续传与取消清理都针对它。 */
      let partial: string | null = null
      let resumed: boolean
      let offset = 0
      let attemptController: AbortController | null = null
      let abortAttempt: (() => void) | null = null
      let stallTimer: NodeJS.Timeout | undefined
      let stalled = false
      let timedOut = false
      try {
        if (lastFilename) {
          const candidate = partPathOf(join(outputDir, lastFilename))
          const info = await stat(candidate).catch(() => null)
          if (info?.isFile() && info.size > 0) offset = info.size
        }

        attemptController = new AbortController()
        abortAttempt = (): void => attemptController?.abort()
        signal.addEventListener('abort', abortAttempt, { once: true })
        const headerTimer = setTimeout(() => {
          timedOut = true
          attemptController?.abort()
        }, this.timeoutMs)

        let fetched: FetchedResponse
        try {
          fetched = await this.fetchWithRedirects(
            task.url,
            attemptController.signal,
            offset > 0 ? { Range: `bytes=${offset}-` } : {}
          )
        } finally {
          clearTimeout(headerTimer)
        }

        const { response } = fetched
        if (response.status === 416) {
          await response.body?.cancel().catch(() => undefined)
          if (lastFilename) {
            await unlink(partPathOf(join(outputDir, lastFilename))).catch(() => undefined)
          }
          lastFilename = null
          throw networkError('服务器拒绝续传区间（416），已删除半截文件后重试')
        }
        if (response.status !== 200 && response.status !== 206) {
          await response.body?.cancel().catch(() => undefined)
          throw networkError(`下载失败（HTTP ${response.status}）`)
        }

        const dispositionName = filenameFromDisposition(response.headers.get('content-disposition'))
        const urlName = safeFilename(basename(new URL(fetched.finalUrl).pathname))
        const filename = safeFilename(task.filename ?? dispositionName ?? urlName)
        lastFilename = filename
        const target = join(outputDir, filename)
        if (!isInside(outputDir, target)) {
          throw new AppError(ERROR_CODE.pathOutsideRoot, `下载文件名越界：${filename}`)
        }
        // 写盘一律落在 `.part`：半截 VAR 不会出现在 AddonPackages，
        // 文件监听因此不会去解析截断的 zip；崩溃/断电也只留 `.part`。
        partial = partPathOf(target)

        resumed = response.status === 206 && offset > 0
        const contentLengthHeader = response.headers.get('content-length')
        const contentLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0
        const expectedTotal =
          Number.isFinite(contentLength) && contentLength > 0
            ? contentLength + (resumed ? offset : 0)
            : 0

        if (!resumed && offset === 0 && expectedTotal > 0) {
          const existing = await stat(target).catch(() => null)
          if (existing?.isFile() && existing.size === expectedTotal) {
            await response.body?.cancel().catch(() => undefined)
            this.skipped++
            this.completed++
            this.onEvent({ type: 'skipped', filename })
            this.onEvent({ type: 'indexSuccess', index: task.index })
            return
          }
        }

        if (expectedTotal > 0 && !this.counted.has(task.index)) {
          this.totalBytes += expectedTotal
          this.counted.add(task.index)
        }

        const reader = response.body?.getReader()
        if (!reader) throw networkError('响应没有可读内容')

        const handle = await open(partial, resumed ? 'a' : 'w')
        this.targets.set(task.index, partial)
        let downloaded = resumed ? offset : 0
        this.active.set(task.index, { filename, downloaded })
        this.onEvent({ type: 'filename', filename })
        const armStall = (): void => {
          clearTimeout(stallTimer)
          stallTimer = setTimeout(() => {
            stalled = true
            attemptController?.abort()
          }, this.stallMs)
        }
        armStall()

        try {
          while (true) {
            if (signal.aborted) throw abortedError()
            const { done, value } = await reader.read()
            if (done) break
            if (!value || value.byteLength === 0) continue
            await handle.write(value)
            downloaded += value.byteLength
            const entry = this.active.get(task.index)
            if (entry) entry.downloaded = downloaded
            armStall()
            await limiter.throttle(value.byteLength)
          }
          await handle.close()
        } catch (error) {
          await handle.close().catch(() => undefined)
          throw error
        } finally {
          clearTimeout(stallTimer)
        }

        this.finishedBytes += downloaded
        this.active.delete(task.index)
        this.targets.delete(task.index)
        // 完整落盘后才改名：库内要么没有这个包，要么是完整包。
        await rename(partial, target)
        this.completed++
        this.onEvent({ type: 'indexSuccess', index: task.index })
        return
      } catch (error) {
        this.active.delete(task.index)
        this.targets.delete(task.index)
        if (attemptController) attemptController.abort()
        if (signal.aborted) {
          if (partial) await unlink(partial).catch(() => undefined)
          throw abortedError()
        }
        // 截断成 0 字节的半成品没有续传价值，删掉避免留下垃圾。
        if (partial) {
          const info = await stat(partial).catch(() => null)
          if (info?.isFile() && info.size === 0) await unlink(partial).catch(() => undefined)
        }
        const normalized: unknown = stalled
          ? networkError('下载停滞：30 秒未收到数据')
          : timedOut
            ? networkError('连接超时：10 秒内未拿到响应')
            : error
        lastError = normalized
        if (!isRetryable(normalized)) throw normalized
        if (attempt + 1 < this.retries) {
          const attemptNumber = attempt + 1
          this.onEvent({
            type: 'retrying',
            attempt: attemptNumber,
            maxRetries: this.retries,
            error: errorText(normalized)
          })
          await this.sleep(Math.min(1000 * 2 ** attempt, 10_000))
        }
      } finally {
        if (abortAttempt) signal.removeEventListener('abort', abortAttempt)
      }
    }

    throw lastError instanceof Error ? lastError : networkError(errorText(lastError ?? '下载失败'))
  }

  private async fetchWithRedirects(
    input: string,
    signal: AbortSignal,
    extraHeaders: Record<string, string>
  ): Promise<FetchedResponse> {
    let current = input
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      assertHostAllowed(current)
      const response = await this.fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: this.requestHeaders(current, extraHeaders)
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => undefined)
        if (!location) throw networkError('重定向响应缺少 Location')
        const next = new URL(location, current).toString()
        assertHostAllowed(next)
        current = next
        continue
      }
      return { response, finalUrl: current }
    }
    throw networkError('重定向次数过多')
  }

  /**
   * Hub 下载入口需要 `vamhubconsent=yes` 才会返回 303 到 CDN；没有这个 Cookie
   * 时它会回一张 200 的同意条款 HTML 页，之前就会被当成文件存成 `download`。
   * 与 1.2.2 一致：Cookie 只发给 Hub，不随重定向泄漏给 CDN。
   */
  private requestHeaders(
    url: string,
    extraHeaders: Record<string, string>
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: '*/*',
      ...extraHeaders
    }
    let hostname: string
    try {
      hostname = new URL(url).hostname.toLowerCase()
    } catch {
      return headers
    }
    const vamhub = hostname === 'vamhub.com' || hostname.endsWith('.vamhub.com')
    if (hostname === 'hub.virtamate.com' || vamhub) headers.Cookie = 'vamhubconsent=yes'
    if (vamhub) headers.Referer = 'https://www.vamhub.com/'
    return headers
  }
}
