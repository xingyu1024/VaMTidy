import { basename, resolve } from 'node:path'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'
import type { EntryReader, ZipEntryInfo } from '@vamtidy/vam-formats'
import { pathKey } from '../../util/path-guard'

interface ZipEntryLike {
  name: string
  isDirectory: boolean
  crc: number
  compressedSize: number
  size: number
  offset: number
}

export interface ZipArchive {
  entries(): Promise<Record<string, ZipEntryLike>>
  entryData(name: string): Promise<Buffer>
  close(): Promise<void>
}

export type OpenZip = (filePath: string) => Promise<ZipArchive>

interface ZipHandle {
  path: string
  refs: number
  ready: Promise<ZipArchive>
  closeTimer?: NodeJS.Timeout
  closing: boolean
}

interface Waiter {
  path: string
  signal?: AbortSignal
  resolve: (reader: EntryReader) => void
  reject: (error: unknown) => void
  cleanup?: () => void
}

function abortedError(): AppError {
  return new AppError(ERROR_CODE.aborted, 'ZIP 句柄等待已取消')
}

function openError(error: unknown, filePath: string): AppError {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT') {
    return new AppError(ERROR_CODE.notFound, `文件不存在：${basename(filePath)}`)
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new AppError(ERROR_CODE.permissionDenied, `无法读取文件：${basename(filePath)}`)
  }
  return new AppError(ERROR_CODE.badFormat, `不是有效的 ZIP：${basename(filePath)}`)
}

const defaultOpenZip: OpenZip = async (filePath) => {
  const { default: StreamZip } = await import('node-stream-zip')
  return new StreamZip.async({ file: filePath }) as unknown as ZipArchive
}

export class PooledEntryReader implements EntryReader {
  private released = false

  constructor(
    private readonly handle: ZipHandle,
    private readonly releaseHandle: (handle: ZipHandle) => void
  ) {}

  async list(): Promise<ZipEntryInfo[]> {
    const entries = await this.handle.ready.then((zip) => zip.entries())
    return Object.values(entries).map((entry) => ({
      name: entry.name,
      compressedSize: entry.compressedSize,
      size: entry.size,
      crc: entry.crc,
      offset: entry.offset,
      isDir: entry.isDirectory
    }))
  }

  async read(name: string): Promise<Buffer> {
    const zip = await this.handle.ready
    return zip.entryData(name)
  }

  async readText(name: string, maxBytes: number): Promise<string> {
    const data = await this.read(name)
    if (data.byteLength > maxBytes) {
      throw new Error(`条目超过 ${maxBytes} 字节：${name}`)
    }
    return data.toString('utf8')
  }

  async close(): Promise<void> {
    this.release()
  }

  release(): void {
    if (this.released) return
    this.released = true
    this.releaseHandle(this.handle)
  }
}

export class ZipPool {
  private readonly handles = new Map<string, ZipHandle>()
  private readonly waiters: Waiter[] = []
  private readonly maxHandles: number
  private readonly idleMs: number
  private readonly openZip: OpenZip

  constructor(options: { maxHandles?: number; idleMs?: number; openZip?: OpenZip } = {}) {
    this.maxHandles = options.maxHandles ?? 8
    this.idleMs = options.idleMs ?? 2000
    this.openZip = options.openZip ?? defaultOpenZip
  }

  async acquire(filePath: string, signal?: AbortSignal): Promise<EntryReader> {
    if (signal?.aborted) throw abortedError()
    const path = resolve(filePath)
    const key = pathKey(path)
    const existing = this.handles.get(key)
    if (existing && !existing.closing) {
      if (existing.closeTimer) clearTimeout(existing.closeTimer)
      existing.refs += 1
      return this.wrap(existing, signal)
    }
    if (this.handles.size >= this.maxHandles) {
      return new Promise<EntryReader>((resolvePromise, rejectPromise) => {
        const waiter: Waiter = {
          path,
          signal,
          resolve: resolvePromise,
          reject: rejectPromise
        }
        const onAbort = (): void => {
          const index = this.waiters.indexOf(waiter)
          if (index === -1) return
          this.waiters.splice(index, 1)
          waiter.cleanup?.()
          rejectPromise(abortedError())
        }
        waiter.cleanup = () => signal?.removeEventListener('abort', onAbort)
        this.waiters.push(waiter)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    return this.openHandle(path, signal)
  }

  release(reader: EntryReader): void {
    if (reader instanceof PooledEntryReader) reader.release()
  }

  async closeAll(): Promise<void> {
    for (const waiter of this.waiters.splice(0)) {
      waiter.cleanup?.()
      waiter.reject(abortedError())
    }
    const handles = [...this.handles.values()]
    this.handles.clear()
    await Promise.all(handles.map((handle) => this.closeHandle(handle)))
  }

  private async openHandle(path: string, signal?: AbortSignal): Promise<EntryReader> {
    const handle: ZipHandle = {
      path,
      refs: 1,
      ready: this.openZip(path),
      closing: false
    }
    this.handles.set(pathKey(path), handle)
    try {
      await handle.ready
    } catch (error) {
      if (this.handles.get(pathKey(path)) === handle) this.handles.delete(pathKey(path))
      throw openError(error, path)
    }
    if (signal?.aborted) {
      this.releaseHandle(handle)
      throw abortedError()
    }
    return this.wrap(handle, signal)
  }

  private async wrap(handle: ZipHandle, signal?: AbortSignal): Promise<EntryReader> {
    try {
      await handle.ready
    } catch (error) {
      this.releaseHandle(handle)
      throw openError(error, handle.path)
    }
    if (signal?.aborted) {
      this.releaseHandle(handle)
      throw abortedError()
    }
    return new PooledEntryReader(handle, (released) => this.releaseHandle(released))
  }

  private releaseHandle(handle: ZipHandle): void {
    if (handle.closing) return
    handle.refs = Math.max(0, handle.refs - 1)
    if (handle.refs > 0) return

    if (this.waiters.length > 0 && this.handles.size >= this.maxHandles) {
      void this.closeHandle(handle)
      return
    }
    if (handle.closeTimer) clearTimeout(handle.closeTimer)
    handle.closeTimer = setTimeout(() => void this.closeHandle(handle), this.idleMs)
    handle.closeTimer.unref?.()
  }

  private async closeHandle(handle: ZipHandle): Promise<void> {
    if (handle.closing) return
    handle.closing = true
    if (handle.closeTimer) clearTimeout(handle.closeTimer)
    if (this.handles.get(pathKey(handle.path)) === handle) this.handles.delete(pathKey(handle.path))
    try {
      const zip = await handle.ready
      await zip.close()
    } catch {
      // 打开失败或重复关闭不影响池状态。
    }
    this.pump()
  }

  private pump(): void {
    while (this.waiters.length > 0 && this.handles.size < this.maxHandles) {
      const waiter = this.waiters.shift()
      if (!waiter) break
      waiter.cleanup?.()
      if (waiter.signal?.aborted) {
        waiter.reject(abortedError())
        continue
      }
      void this.openHandle(waiter.path, waiter.signal).then(waiter.resolve, waiter.reject)
    }
  }
}
