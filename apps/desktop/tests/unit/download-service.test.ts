import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ERROR_CODE } from '@vamtidy/contracts'
import {
  BrowserBatchDownloader,
  type BrowserBatchEvent
} from '../../main/services/download/browser-batch'
import { fetchHubPackages, HUB_API_URL } from '../../main/services/download/hub'
import {
  DownloadQueue,
  ORPHAN_PART_MAX_AGE_MS,
  filenameFromDisposition,
  pruneOrphanParts,
  safeFilename,
  type DownloadQueueEvent
} from '../../main/services/download/queue'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vamtidy-download-'))
  tempDirs.push(dir)
  return dir
}

const encoder = new TextEncoder()

function response(chunks: string[], headers: Record<string, string> = {}, status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
  return new Response(body, { status, headers })
}

function json(content: string): Response {
  return new Response(content, {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

describe('DownloadQueue', () => {
  it('下载文件并推送进度、文件名、完成与索引事件', async () => {
    const dir = tempDir()
    const events: DownloadQueueEvent[] = []
    const queue = new DownloadQueue({
      concurrency: 1,
      onEvent: (event) => events.push(event),
      fetchImpl: async () =>
        response(['he', 'llo'], {
          'content-length': '5',
          'content-disposition': 'attachment; filename="a.var"'
        })
    })

    const result = await queue.run(['https://hub.virtamate.com/internal_data/a'], dir)

    expect(result).toEqual({ started: 1, completed: 1, failed: 0, skipped: 0 })
    expect(readFileSync(join(dir, 'a.var'), 'utf8')).toBe('hello')
    expect(events.some((event) => event.type === 'filename' && event.filename === 'a.var')).toBe(
      true
    )
    expect(events.some((event) => event.type === 'percent' && event.percent === 100)).toBe(true)
    expect(events.some((event) => event.type === 'indexSuccess' && event.index === 0)).toBe(true)
    expect(events.some((event) => event.type === 'finished')).toBe(true)
  })

  it('优先使用 Hub 文件名，避免把 /download 入口存成 download', async () => {
    const dir = tempDir()
    const queue = new DownloadQueue({
      concurrency: 1,
      onEvent: () => undefined,
      // CDN 没有 Content-Disposition 时，URL 尾段是 /download，不能拿它当文件名
      fetchImpl: async () => response(['data'], { 'content-length': '4' })
    })

    const result = await queue.run(['https://hub.virtamate.com/resources/1/download?file=2'], dir, [
      'Creator.Pkg.1.var'
    ])

    expect(result.completed).toBe(1)
    expect(readdirSync(dir)).toEqual(['Creator.Pkg.1.var'])
  })

  it('Hub 下载入口带同意 Cookie，重定向到 CDN 后不泄漏', async () => {
    const dir = tempDir()
    const seen: { url: string; headers: Record<string, string> }[] = []
    const queue = new DownloadQueue({
      concurrency: 1,
      onEvent: () => undefined,
      fetchImpl: async (input, init) => {
        seen.push({
          url: String(input),
          headers: (init?.headers ?? {}) as Record<string, string>
        })
        if (seen.length === 1) {
          return new Response(null, {
            status: 303,
            headers: { location: 'https://1424104733.rsc.cdn77.org/internal_data/a.var' }
          })
        }
        return response(['x'], {
          'content-length': '1',
          'content-disposition': 'attachment; filename="a.var"'
        })
      }
    })

    await queue.run(
      ['https://hub.virtamate.com/resources/94/version/5006/download?file=26569'],
      dir
    )

    expect(seen).toHaveLength(2)
    expect(seen[0].headers.Cookie).toContain('vamhubconsent=yes')
    expect(seen[1].headers.Cookie).toBeUndefined()
  })

  it('同名同大小文件跳过且不重复写盘', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'a.var'), 'hello')
    const events: DownloadQueueEvent[] = []
    let calls = 0
    const queue = new DownloadQueue({
      concurrency: 1,
      onEvent: (event) => events.push(event),
      fetchImpl: async () => {
        calls++
        return response(['hello'], {
          'content-length': '5',
          'content-disposition': 'attachment; filename="a.var"'
        })
      }
    })

    const result = await queue.run(['https://hub.virtamate.com/internal_data/a'], dir)

    expect(calls).toBe(1)
    expect(result).toEqual({ started: 1, completed: 1, failed: 0, skipped: 1 })
    expect(events.some((event) => event.type === 'skipped' && event.filename === 'a.var')).toBe(
      true
    )
  })

  it('失败后按退避重试，第二次成功', async () => {
    const dir = tempDir()
    const events: DownloadQueueEvent[] = []
    let calls = 0
    const queue = new DownloadQueue({
      concurrency: 1,
      retries: 3,
      sleep: async () => undefined,
      onEvent: (event) => events.push(event),
      fetchImpl: async () => {
        calls++
        if (calls === 1) throw new TypeError('ECONNRESET')
        return response(['ok'], { 'content-length': '2' })
      }
    })

    const result = await queue.run(['https://hub.virtamate.com/internal_data/b'], dir)

    expect(calls).toBe(2)
    expect(result).toEqual({ started: 1, completed: 1, failed: 0, skipped: 0 })
    expect(events.some((event) => event.type === 'retrying' && event.attempt === 1)).toBe(true)
  })

  it('并发不超过配置上限', async () => {
    const dir = tempDir()
    let active = 0
    let maxActive = 0
    let started = 0
    const gate = Promise.withResolvers<void>()
    const queue = new DownloadQueue({
      concurrency: 2,
      onEvent: () => undefined,
      fetchImpl: async (input) => {
        active++
        started++
        maxActive = Math.max(maxActive, active)
        if (started === 2) gate.resolve()
        await gate.promise
        active--
        const name = String(input).split('/').pop() ?? 'file.var'
        return response(['x'], {
          'content-length': '1',
          'content-disposition': `attachment; filename="${name}"`
        })
      }
    })

    const urls = [1, 2, 3, 4, 5].map((n) => `https://hub.virtamate.com/internal_data/f${n}.var`)
    const result = await queue.run(urls, dir)

    expect(maxActive).toBeLessThanOrEqual(2)
    expect(result.completed).toBe(5)
    expect(readdirSync(dir)).toHaveLength(5)
  })

  it('取消中断连接、删除半截文件且不推 finished', async () => {
    const dir = tempDir()
    const events: DownloadQueueEvent[] = []
    const started = Promise.withResolvers<void>()
    const queue = new DownloadQueue({
      concurrency: 1,
      stallMs: 30_000,
      onEvent: (event) => events.push(event),
      fetchImpl: async (_input, init) => {
        const signal = init?.signal
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('partial'))
            started.resolve()
            signal?.addEventListener('abort', () => {
              controller.error(new DOMException('Aborted', 'AbortError'))
            })
          }
        })
        return new Response(body, {
          headers: {
            'content-length': '1000',
            'content-disposition': 'attachment; filename="partial.var"'
          }
        })
      }
    })

    const pending = queue.run(['https://hub.virtamate.com/internal_data/slow'], dir)
    await started.promise
    expect(queue.cancel()).toBe(true)

    await expect(pending).rejects.toMatchObject({ code: ERROR_CODE.aborted })
    expect(events.some((event) => event.type === 'finished')).toBe(false)
    expect(readdirSync(dir)).toHaveLength(0)
  })

  it('下载过程中只写 .part，完成后才出现最终 .var（库内不出现半截包）', async () => {
    const dir = tempDir()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const queue = new DownloadQueue({
      concurrency: 1,
      onEvent: () => undefined,
      fetchImpl: async () => {
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('hel'))
            started.resolve()
            await release.promise
            controller.enqueue(encoder.encode('lo'))
            controller.close()
          }
        })
        return new Response(body, {
          headers: {
            'content-length': '5',
            'content-disposition': 'attachment; filename="a.var"'
          }
        })
      }
    })

    const pending = queue.run(['https://hub.virtamate.com/internal_data/a'], dir)
    await started.promise
    // `open()` 在流构造之后才调用，等到半成品文件真的出现在目录里
    for (let i = 0; i < 100 && readdirSync(dir).length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // 中途：目录里只有 .part，没有 a.var —— 文件监听与索引同步看不到半成品
    expect(readdirSync(dir)).toEqual(['a.var.part'])
    release.resolve()
    await pending

    expect(readdirSync(dir)).toEqual(['a.var'])
    expect(readFileSync(join(dir, 'a.var'), 'utf8')).toBe('hello')
  })

  it('重定向到白名单外主机立即失败且不重试', async () => {
    const dir = tempDir()
    const events: DownloadQueueEvent[] = []
    let calls = 0
    const queue = new DownloadQueue({
      concurrency: 1,
      retries: 5,
      sleep: async () => undefined,
      onEvent: (event) => events.push(event),
      fetchImpl: async () => {
        calls++
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/file.var' }
        })
      }
    })

    const result = await queue.run(['https://hub.virtamate.com/internal_data/x'], dir)

    expect(calls).toBe(1)
    expect(result.failed).toBe(1)
    const failure = events.find((event) => event.type === 'indexFailed')
    expect(failure).toMatchObject({ index: 0 })
  })
})

describe('download filename helpers', () => {
  it('解析 UTF-8 与普通 quoted filename', () => {
    expect(filenameFromDisposition("attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87.var")).toBe(
      '中文.var'
    )
    expect(filenameFromDisposition('attachment; filename="a b.var"')).toBe('a b.var')
    expect(filenameFromDisposition(null)).toBeNull()
  })

  it('清除目录穿越与 Windows 非法字符', () => {
    expect(safeFilename('../../evil.var')).toBe('evil.var')
    expect(safeFilename('a<b>c.var')).toBe('a_b_c.var')
    expect(safeFilename('..')).toBe('downloaded_file')
  })
})

describe('BrowserBatchDownloader', () => {
  it('按批次与倒计时打开链接，队列空后完成', async () => {
    vi.useFakeTimers()
    const opened: string[] = []
    const events: BrowserBatchEvent[] = []
    const downloader = new BrowserBatchDownloader(
      async (url) => {
        opened.push(url)
      },
      (event) => events.push(event)
    )

    const started = downloader.start({
      urls: ['a', 'b', 'c', 'd'],
      intervalSeconds: 2,
      batchSize: 2
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(started).toEqual({ started: 4, total: 4 })
    expect(opened).toEqual(['a', 'b'])
    expect(events.at(-1)).toEqual({ type: 'tick', remaining: 2 })

    await vi.advanceTimersByTimeAsync(2000)
    expect(opened).toEqual(['a', 'b', 'c', 'd'])
    expect(events.at(-1)).toEqual({ type: 'complete' })
  })

  it('pause 停止倒计时，skip 缩到 1 秒', async () => {
    vi.useFakeTimers()
    const opened: string[] = []
    const downloader = new BrowserBatchDownloader(
      async (url) => {
        opened.push(url)
      },
      () => undefined
    )

    downloader.start({ urls: ['a', 'b', 'c'], intervalSeconds: 5, batchSize: 1 })
    await vi.advanceTimersByTimeAsync(0)
    downloader.pause()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(opened).toEqual(['a'])

    downloader.resume()
    await vi.advanceTimersByTimeAsync(5000)
    expect(opened).toEqual(['a', 'b'])

    downloader.skip()
    await vi.advanceTimersByTimeAsync(1000)
    expect(opened).toEqual(['a', 'b', 'c'])
  })
})

describe('fetchHubPackages', () => {
  it('按输入顺序返回，查不到的包补 null 占位', async () => {
    const calls: { url: string; body?: string }[] = []
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: init?.body as string })
      return json(
        JSON.stringify({
          packages: {
            'a.P.1.var': {
              filename: 'a.P.1.var',
              file_size: '10',
              licenseType: 'CC BY',
              package_id: '1',
              resource_id: '2',
              username: 'a',
              downloadUrl: 'https://hub.virtamate.com/internal_data/a.P.1.var'
            }
          }
        })
      )
    }

    const infos = await fetchHubPackages(['a.P.1.var', 'b.Q.2.var'], fakeFetch)

    expect(calls[0].url).toBe(HUB_API_URL)
    expect(JSON.parse(calls[0].body ?? '{}')).toMatchObject({
      source: 'VaM',
      action: 'findPackages',
      packages: 'a.P.1.var,b.Q.2.var'
    })
    expect(infos?.[0].downloadUrl).toContain('internal_data')
    expect(infos?.[1]).toMatchObject({ filename: 'null', downloadUrl: 'null' })
  })

  it('空列表不发起请求；网络失败返回 null', async () => {
    let called = 0
    const fakeFetch: typeof fetch = async () => {
      called++
      throw new TypeError('offline')
    }
    await expect(fetchHubPackages([], fakeFetch)).resolves.toEqual([])
    await expect(fetchHubPackages(['a.P.1.var'], fakeFetch)).resolves.toBeNull()
    expect(called).toBe(1)
  })
})

describe('pruneOrphanParts', () => {
  /** 把文件 mtime 拨到 `ageMs` 之前。 */
  function ageFile(filePath: string, ageMs: number): void {
    const when = new Date(Date.now() - ageMs)
    utimesSync(filePath, when, when)
  }

  it('删除过期的 .part，保留未过期的', async () => {
    const dir = tempDir()
    const stale = join(dir, 'Old.Pkg.1.var.part')
    const fresh = join(dir, 'New.Pkg.1.var.part')
    writeFileSync(stale, 'half')
    writeFileSync(fresh, 'half')
    ageFile(stale, ORPHAN_PART_MAX_AGE_MS + 60_000)

    const removed = await pruneOrphanParts(dir)

    expect(removed).toBe(1)
    expect(readdirSync(dir)).toEqual(['New.Pkg.1.var.part'])
  })

  it('不碰已完成的 .var 与其他文件', async () => {
    const dir = tempDir()
    const varFile = join(dir, 'Keep.Pkg.1.var')
    const jpg = join(dir, 'cover.jpg')
    writeFileSync(varFile, 'x')
    writeFileSync(jpg, 'x')
    ageFile(varFile, ORPHAN_PART_MAX_AGE_MS * 10)
    ageFile(jpg, ORPHAN_PART_MAX_AGE_MS * 10)

    expect(await pruneOrphanParts(dir)).toBe(0)
    expect(readdirSync(dir).sort()).toEqual(['Keep.Pkg.1.var', 'cover.jpg'])
  })

  it('递归清理子目录，但跳过 link-packages / link-folders / depend', async () => {
    const dir = tempDir()
    const sub = join(dir, 'Creator')
    const linkDir = join(dir, 'link-packages')
    mkdirSync(sub, { recursive: true })
    mkdirSync(linkDir, { recursive: true })
    const inSub = join(sub, 'A.var.part')
    const inLink = join(linkDir, 'B.var.part')
    writeFileSync(inSub, 'x')
    writeFileSync(inLink, 'x')
    ageFile(inSub, ORPHAN_PART_MAX_AGE_MS + 1000)
    ageFile(inLink, ORPHAN_PART_MAX_AGE_MS + 1000)

    expect(await pruneOrphanParts(dir)).toBe(1)
    expect(readdirSync(sub)).toEqual([])
    // 软链目录指向库外，绝不在这里删文件
    expect(readdirSync(linkDir)).toEqual(['B.var.part'])
  })

  it('目录不存在时不抛错（首次下载前目录尚未创建）', async () => {
    await expect(pruneOrphanParts(join(tempDir(), 'missing'))).resolves.toBe(0)
  })

  it('下载批次开始前会自动清理过期 .part', async () => {
    const dir = tempDir()
    const stale = join(dir, 'Stale.var.part')
    writeFileSync(stale, 'half')
    ageFile(stale, ORPHAN_PART_MAX_AGE_MS + 60_000)

    const queue = new DownloadQueue({
      concurrency: 1,
      onEvent: () => undefined,
      fetchImpl: async () => response(['ok'], { 'content-length': '2' })
    })
    await queue.run(['https://hub.virtamate.com/internal_data/x'], dir, ['Fresh.var'])

    expect(readdirSync(dir)).toEqual(['Fresh.var'])
  })
})
