import { CHANNEL, MENU, PUSH, type PageGate } from '@vamtidy/contracts'
import { BrowserWindow } from 'electron'
import { handle } from './router'
import { createLogger } from '../log'
import { getDependencySessions } from '../services/deps'
import { createVarDiffBatchService, getVarDiffService } from '../services/diff'
import { DiffBatchSessions } from '../services/diff/sessions'
import { getMorphSessionService } from '../services/morph/session'
import {
  assignPathSortRanks,
  rankAutoSelect,
  type AutoSelectGroup,
  type SizePreference
} from '@vamtidy/vam-formats'
import {
  authorizedRouteIds,
  bootstrapPolicy,
  membershipStatus,
  netLines,
  pageGate,
  PAGE_GATE_IDS,
  sessionState
} from '../services/access'

const log = createLogger('UserController')

const ALL_ROUTE_KEYS = MENU.flatMap((s) => s.children.map((c) => c.route as string))

/** 批量差异取消登记表：跨两个 invoke 对上 sessionId。 */
const diffBatchSessions = new DiffBatchSessions()

/**
 * 会员 / 会话 / 引导 / 门控 / 胶囊。
 *
 * 与原版的语义差异（D-03）：
 * 原版这些通道受服务端与验签约束，本仓全部本地化——门控恒放行、
 * 会话恒有效、路由全量授权。返回值形状保持与原版一致，便于 UI 不改。
 */
export function registerAccessHandlers(): void {
  // ── 会员与会话 ────────────────────────────────────────────────
  handle(CHANNEL.membershipGetStatus, () => membershipStatus())
  handle(CHANNEL.membershipFetchCredential, () => ({ local: true }))
  handle(CHANNEL.membershipLoadLocalCredential, () => membershipStatus())
  handle(CHANNEL.membershipClearLocalCredential, () => true)
  handle(CHANNEL.sessionEnsure, () => sessionState())
  handle(CHANNEL.sessionRefresh, () => sessionState())
  handle(CHANNEL.sessionGetState, () => sessionState())

  // ── 引导与线路 ────────────────────────────────────────────────
  handle(CHANNEL.bootstrapRun, () => bootstrapPolicy())
  handle(CHANNEL.bootstrapGetPolicy, () => bootstrapPolicy())
  handle(CHANNEL.bootstrapGetAuthorizedRouteIds, () => authorizedRouteIds(ALL_ROUTE_KEYS))
  handle(CHANNEL.netlineList, () => netLines())
  handle(CHANNEL.netlineGet, () => netLines()[0])
  handle(CHANNEL.netlineSetRuntime, () => true)
  handle(CHANNEL.netlineSet, () => true)

  // ── 页面门控 ──────────────────────────────────────────────────
  handle(CHANNEL.gatePresetGet, (): PageGate => pageGate(PAGE_GATE_IDS.preset))
  handle(CHANNEL.gatePresetPeek, (): PageGate => pageGate(PAGE_GATE_IDS.preset))
  handle(CHANNEL.gatePresetClear, () => true)
  handle(CHANNEL.gateStatisticsGet, (): PageGate => pageGate(PAGE_GATE_IDS.statistics))
  handle(CHANNEL.gateClothingGet, (): PageGate => pageGate(PAGE_GATE_IDS.clothing))
  handle(CHANNEL.gateClothingPeek, (): PageGate => pageGate(PAGE_GATE_IDS.clothing))
  handle(CHANNEL.gateClothingClear, () => true)

  // ── 胶囊能力（原版按会员拆分，本仓直接可用） ──────────────────
  /**
   * 自动选择：每组重复文件里挑一个保留（A5）。
   *
   * 返回**只含「要保留的路径」**；删除由渲染层既有清理流程执行，
   * 本通道不碰文件系统（capability-design §4.3）。
   * `pathSortRank` 若调用方没给就现算一遍，保证同一批量两次结果一致。
   */
  handle(
    CHANNEL.capsuleAutoSelect,
    (
      _e,
      input: {
        groups: AutoSelectGroup[]
        sizePreference?: SizePreference
        includeConflict?: boolean
      }
    ) => {
      const groups = Array.isArray(input?.groups) ? input.groups : []
      const known = new Set<string>()
      for (const group of groups) {
        for (const candidate of group?.candidates ?? []) {
          if (typeof candidate?.path === 'string') known.add(candidate.path)
        }
      }
      // 统一重算名次：调用方给的 rank 可能来自不同批次，跨批不可比
      const ranks = assignPathSortRanks([...known])
      const normalized: AutoSelectGroup[] = groups.map((group) => ({
        type: typeof group?.type === 'string' ? group.type : 'duplicate',
        candidates: (group?.candidates ?? [])
          .filter((candidate) => typeof candidate?.path === 'string')
          .map((candidate) => ({
            path: candidate.path,
            size: Number.isFinite(candidate.size) ? candidate.size : 0,
            saveMatched: Boolean(candidate.saveMatched),
            deletePriority: Number.isFinite(candidate.deletePriority)
              ? candidate.deletePriority
              : 65535,
            pathSortRank: ranks.get(candidate.path) ?? 0
          }))
      }))
      return rankAutoSelect(normalized, {
        sizePreference: input?.sizePreference ?? 'none',
        includeConflict: Boolean(input?.includeConflict)
      })
    }
  )
  // VAR 差异：本地纯集合 diff（D-03）；批量进度复用 download.message（D-21）。
  handle(CHANNEL.capsuleVarDiffEntries, (_e, pathA: string, pathB: string) =>
    getVarDiffService().diff(pathA, pathB)
  )
  handle(
    CHANNEL.capsuleVarDiffEntriesBatch,
    (_e, pairs: [string, string][], sessionId?: string) => {
      const session = diffBatchSessions.begin(
        typeof sessionId === 'string' && sessionId ? sessionId : undefined
      )
      const batch = createVarDiffBatchService((done, total) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(PUSH.downloadMessage, { scope: 'varDiff', done, total })
        }
      }).diffBatch(pairs, session.signal)
      // 无论完成/失败/取消都释放登记；取消后服务层直接抛 aborted，不留部分结果。
      return batch.finally(session.finish)
    }
  )
  handle(CHANNEL.capsuleVarDiffEntriesBatchCancel, (_e, sessionId: string) =>
    typeof sessionId === 'string' ? diffBatchSessions.cancel(sessionId) : false
  )
  /**
   * 变形分析（A6）：只读中央目录条目名，按 `Custom/Atom/Person/Morphs/` 分类。
   *
   * `analyze` 返回汇总（条数 / 性别构成 / 是否纯变形包），`list` 返回条目明细。
   * `preloadMorphs` 恒为 `null` —— 实测 1,206 个 `meta.json` 无一带该字段，
   * 不拿默认值冒充结论（见 `vam-formats/morph/classify.ts` 注释）。
   */
  handle(CHANNEL.capsuleMorphBegin, (_e, paths: string[]) => getMorphSessionService().begin(paths))
  handle(CHANNEL.capsuleMorphEnd, (_e, sessionId: string) =>
    getMorphSessionService().end(sessionId)
  )
  handle(CHANNEL.capsuleMorphAnalyze, (_e, sessionId: string, varPath: string) =>
    getMorphSessionService().analyze(sessionId, varPath)
  )
  handle(CHANNEL.capsuleMorphList, (_e, sessionId: string, varPath: string) =>
    getMorphSessionService().list(sessionId, varPath)
  )
  // 预设依赖解析复用胶囊通道组；本仓按本地三态规则解析，不做授权或配额判定。
  handle(CHANNEL.capsulePresetDepsBegin, (_e, paths: string[]) =>
    getDependencySessions().begin(paths)
  )
  handle(CHANNEL.capsulePresetDepsGet, (_e, sessionId: string, filePath: string) =>
    getDependencySessions().get(sessionId, filePath)
  )
  handle(CHANNEL.capsulePresetDepsEnd, (_e, sessionId: string) =>
    getDependencySessions().end(sessionId)
  )

  log.info('access 通道已注册')
}
