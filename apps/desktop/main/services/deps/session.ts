import { randomUUID } from 'node:crypto'
import {
  AppError,
  ERROR_CODE,
  normalizeDependencyScanMode,
  type DependencyScanMode
} from '@vamtidy/contracts'
import { pathKey } from '../../util/path-guard'
import type { DependencyParser } from './service'

interface Session {
  paths: Map<string, string>
  mode: DependencyScanMode
  lastActive: number
}

interface DependencySessionOptions {
  maxSessions?: number
  maxPaths?: number
  ttlMs?: number
  now?: () => number
  idFactory?: () => string
  mode?: DependencyScanMode | (() => DependencyScanMode)
}

export class DependencySessionService {
  private readonly sessions = new Map<string, Session>()
  private readonly maxSessions: number
  private readonly maxPaths: number
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly idFactory: () => string
  private readonly mode: DependencyScanMode | (() => DependencyScanMode)

  constructor(
    private readonly parser: DependencyParser,
    options: DependencySessionOptions = {}
  ) {
    this.maxSessions = options.maxSessions ?? 4
    this.maxPaths = options.maxPaths ?? 50_000
    this.ttlMs = options.ttlMs ?? 30 * 60 * 1000
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (() => randomUUID())
    this.mode = options.mode ?? 'fallback'
  }

  async begin(
    paths: string[]
  ): Promise<{ sessionId: string; total: number; mode: DependencyScanMode }> {
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string' || !path)) {
      throw new AppError(ERROR_CODE.invalidArgument, '预设依赖路径必须是非空字符串数组')
    }
    this.prune()
    if (this.sessions.size >= this.maxSessions) {
      throw new AppError(ERROR_CODE.invalidArgument, '同时进行的依赖解析会话过多')
    }
    const unique = new Map<string, string>()
    for (const path of paths) {
      const key = pathKey(path)
      if (!unique.has(key)) unique.set(key, path)
      if (unique.size > this.maxPaths) {
        throw new AppError(ERROR_CODE.invalidArgument, '单次依赖解析路径数超过上限')
      }
    }
    const sessionId = this.idFactory()
    const mode = normalizeDependencyScanMode(
      typeof this.mode === 'function' ? this.mode() : this.mode
    )
    this.sessions.set(sessionId, { paths: unique, mode, lastActive: this.now() })
    return { sessionId, total: unique.size, mode }
  }

  async get(sessionId: string, filePath: string) {
    if (typeof sessionId !== 'string' || typeof filePath !== 'string' || !filePath) {
      throw new AppError(ERROR_CODE.invalidArgument, '依赖解析会话参数无效')
    }
    this.prune()
    const session = this.sessions.get(sessionId)
    if (!session) throw new AppError(ERROR_CODE.notFound, '依赖解析会话不存在或已过期')
    const original = session.paths.get(pathKey(filePath))
    if (!original) {
      throw new AppError(ERROR_CODE.invalidArgument, '目标路径不在本次解析会话中')
    }
    session.lastActive = this.now()
    try {
      return await this.parser.parse(original, session.mode, undefined)
    } finally {
      session.lastActive = this.now()
    }
  }

  async end(sessionId: string): Promise<{ ok: true }> {
    this.sessions.delete(sessionId)
    return { ok: true }
  }

  private prune(): void {
    const cutoff = this.now() - this.ttlMs
    for (const [id, session] of this.sessions) {
      if (session.lastActive < cutoff) this.sessions.delete(id)
    }
  }
}
