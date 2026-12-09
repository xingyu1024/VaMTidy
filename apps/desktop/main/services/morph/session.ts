import { randomUUID } from 'node:crypto'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'
import {
  listMorphItems,
  summarizeMorphs,
  type MorphItem,
  type MorphSummary
} from '@vamtidy/vam-formats'
import { pathKey } from '../../util/path-guard'
import { getVamManifestCache } from '../vam-index'
import type { VarManifestCache } from '../vam-index/manifest-cache'

/**
 * 变形分析服务（alignment-plan A6）。
 *
 * 只读中央目录条目名 + `meta.json` 文本；**不读 `.vmi`/`.vmb` 内容**
 * ——判定不需要，且全库这两类合计 34 MB 级文本。
 *
 * 会话语义沿用 `capsule.morph.begin / analyze / list / end`：
 * `begin(paths)` 建立「本次允许分析的 VAR 集合」，`analyze`/`list` 只接受集合内的路径
 * （与原版一样防止渲染层拿任意路径去扫盘）。结果按 `size+mtime` 缓存，
 * 包更新后自动失效。
 */

interface CachedAnalysis {
  fileSize: number
  fileMtimeMs: number
  summary: MorphSummary
  items: MorphItem[]
}

interface Session {
  paths: Map<string, string>
  lastActive: number
}

export interface MorphAnalyzeResult {
  summary: MorphSummary
  items: MorphItem[]
}

export interface MorphSessionOptions {
  maxSessions?: number
  maxPaths?: number
  ttlMs?: number
  now?: () => number
  idFactory?: () => string
  /** 清单缓存；缺省用全局 VAR 清单缓存（测试可注入假实现） */
  manifestCache?: VarManifestCache
}

export class MorphSessionService {
  private readonly sessions = new Map<string, Session>()
  /** 按 VAR 路径缓存的解析结果，跨会话复用 */
  private readonly analyses = new Map<string, CachedAnalysis>()
  private readonly maxSessions: number
  private readonly maxPaths: number
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly idFactory: () => string
  private readonly manifestCache: VarManifestCache | null

  constructor(options: MorphSessionOptions = {}) {
    this.manifestCache = options.manifestCache ?? null
    this.maxSessions = options.maxSessions ?? 4
    this.maxPaths = options.maxPaths ?? 50_000
    this.ttlMs = options.ttlMs ?? 30 * 60 * 1000
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (() => randomUUID())
  }

  begin(paths: string[]): { sessionId: string } {
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string' || !path)) {
      throw new AppError(ERROR_CODE.invalidArgument, '变形分析路径必须是非空字符串数组')
    }
    this.prune()
    if (this.sessions.size >= this.maxSessions) {
      throw new AppError(ERROR_CODE.invalidArgument, '同时进行的变形分析会话过多')
    }
    const unique = new Map<string, string>()
    for (const path of paths) {
      const key = pathKey(path)
      if (!unique.has(key)) unique.set(key, path)
      if (unique.size > this.maxPaths) {
        throw new AppError(ERROR_CODE.invalidArgument, '单次变形分析路径数超过上限')
      }
    }
    const sessionId = this.idFactory()
    this.sessions.set(sessionId, { paths: unique, lastActive: this.now() })
    return { sessionId }
  }

  async analyze(sessionId: string, varPath: string): Promise<MorphSummary> {
    return (await this.resolve(sessionId, varPath)).summary
  }

  async list(sessionId: string, varPath: string): Promise<MorphItem[]> {
    return (await this.resolve(sessionId, varPath)).items
  }

  end(sessionId: string): boolean {
    return this.sessions.delete(sessionId)
  }

  private async resolve(sessionId: string, varPath: string): Promise<MorphAnalyzeResult> {
    if (typeof sessionId !== 'string' || typeof varPath !== 'string' || !varPath) {
      throw new AppError(ERROR_CODE.invalidArgument, '变形分析参数无效')
    }
    this.prune()
    const session = this.sessions.get(sessionId)
    if (!session) throw new AppError(ERROR_CODE.notFound, '变形分析会话不存在或已过期')
    const original = session.paths.get(pathKey(varPath))
    if (!original) throw new AppError(ERROR_CODE.invalidArgument, '目标路径不在本次分析会话中')
    session.lastActive = this.now()

    const cache = this.manifestCache ?? getVamManifestCache()
    const manifest = await cache.get(original)
    const cached = this.analyses.get(original)
    if (
      cached &&
      cached.fileSize === manifest.fileSize &&
      cached.fileMtimeMs === manifest.fileMtimeMs
    ) {
      return { summary: cached.summary, items: cached.items }
    }

    const entries = manifest.entries.map((entry) => ({ path: entry.path, size: entry.size }))
    const items = listMorphItems(entries)
    const summary = summarizeMorphs(entries)
    this.analyses.set(original, {
      fileSize: manifest.fileSize,
      fileMtimeMs: manifest.fileMtimeMs,
      summary,
      items
    })
    return { summary, items }
  }

  private prune(): void {
    const cutoff = this.now() - this.ttlMs
    for (const [id, session] of this.sessions) {
      if (session.lastActive < cutoff) this.sessions.delete(id)
    }
  }
}

let service: MorphSessionService | null = null

export function getMorphSessionService(): MorphSessionService {
  service ??= new MorphSessionService()
  return service
}
