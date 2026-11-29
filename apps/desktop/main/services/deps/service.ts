import { readFile, stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import {
  AppError,
  ERROR_CODE,
  type DepParseResult,
  type DependencyScanMode
} from '@vamtidy/contracts'
import type { EntryReader } from '@vamtidy/vam-formats'
import type { VarManifestCache } from '../vam-index/manifest-cache'
import { pathKey } from '../../util/path-guard'
import { parseDependencyArchive, parseDependencyText } from './parser'

const MAX_PRESET_BYTES = 8 * 1024 * 1024
const DIRECT_EXTENSIONS = new Set(['.json', '.vap', '.vaj', '.clothingplugins'])

export interface DependencyParser {
  parse(
    filePath: string,
    mode: DependencyScanMode,
    signal?: AbortSignal
  ): Promise<DepParseResult>
}

export interface DependencyParserPool {
  acquire(filePath: string, signal?: AbortSignal): Promise<EntryReader>
  release(reader: EntryReader): void
}

export class DependencyParserService implements DependencyParser {
  private readonly cache = new Map<string, DepParseResult>()
  private readonly inFlight = new Map<string, Promise<DepParseResult>>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly maxCacheEntries: number

  constructor(
    private readonly manifests: Pick<VarManifestCache, 'get'>,
    private readonly pool: DependencyParserPool,
    options: { maxCacheEntries?: number } = {}
  ) {
    this.maxCacheEntries = options.maxCacheEntries ?? 2000
  }

  async parse(
    filePath: string,
    mode: DependencyScanMode,
    signal?: AbortSignal
  ): Promise<DepParseResult> {
    if (signal?.aborted) throw new AppError(ERROR_CODE.aborted, '依赖解析已取消')
    const path = resolve(filePath)
    const canonicalPath = pathKey(path)
    const fileStat = await stat(path)
    const extension = extname(path).toLowerCase()
    if (extension !== '.var' && !DIRECT_EXTENSIONS.has(extension)) {
      throw new AppError(ERROR_CODE.badFormat, `不支持依赖解析的文件：${path}`)
    }
    const key = `${canonicalPath}\n${fileStat.size}\n${fileStat.mtimeMs}\n${mode}`
    const cached = this.cache.get(key)
    if (cached) {
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached
    }
    const pending = this.inFlight.get(key)
    if (pending) return pending

    const previous = this.queues.get(canonicalPath) ?? Promise.resolve()
    const parsing = previous.then(() => this.parseUncached(path, mode, fileStat.size, signal))
    const queueTail = parsing.then(
      () => undefined,
      () => undefined
    )
    this.queues.set(canonicalPath, queueTail)
    this.inFlight.set(key, parsing)
    try {
      const result = await parsing
      this.cache.delete(key)
      this.cache.set(key, result)
      while (this.cache.size > this.maxCacheEntries) {
        const oldest = this.cache.keys().next().value
        if (oldest === undefined) break
        this.cache.delete(oldest)
      }
      return result
    } finally {
      this.inFlight.delete(key)
      if (this.queues.get(canonicalPath) === queueTail) this.queues.delete(canonicalPath)
    }
  }

  private async parseUncached(
    filePath: string,
    mode: DependencyScanMode,
    fileSize: number,
    signal?: AbortSignal
  ): Promise<DepParseResult> {
    if (signal?.aborted) throw new AppError(ERROR_CODE.aborted, '依赖解析已取消')
    if (filePath.toLowerCase().endsWith('.var')) {
      const manifest = await this.manifests.get(filePath)
      const reader = await this.pool.acquire(filePath, signal)
      try {
        const result = await parseDependencyArchive(filePath, mode, manifest, reader, signal)
        return result
      } finally {
        this.pool.release(reader)
      }
    }

    if (fileSize > MAX_PRESET_BYTES) {
      throw new AppError(ERROR_CODE.badFormat, '预设文件超过 8 MB，无法解析依赖')
    }
    const text = await readFile(filePath, 'utf8')
    if (signal?.aborted) throw new AppError(ERROR_CODE.aborted, '依赖解析已取消')
    return parseDependencyText(text, mode)
  }
}
