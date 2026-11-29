import { CHANNEL, MENU, PUSH, type PageGate } from '@vamtidy/contracts'
import { BrowserWindow } from 'electron'
import { handle } from './router'
import { createLogger } from '../log'
import { getDependencySessions } from '../services/deps'
import { createVarDiffBatchService, getVarDiffService } from '../services/diff'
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
  handle(CHANNEL.capsuleAutoSelect, () => [])
  // VAR 差异：本地纯集合 diff（D-03）；批量进度复用 download.message（D-21）。
  handle(CHANNEL.capsuleVarDiffEntries, (_e, pathA: string, pathB: string) =>
    getVarDiffService().diff(pathA, pathB)
  )
  handle(CHANNEL.capsuleVarDiffEntriesBatch, (_e, pairs: [string, string][]) =>
    createVarDiffBatchService((done, total) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(PUSH.downloadMessage, { scope: 'varDiff', done, total })
      }
    }).diffBatch(pairs)
  )
  handle(CHANNEL.capsuleMorphBegin, () => ({ sessionId: '' }))
  handle(CHANNEL.capsuleMorphEnd, () => true)
  handle(CHANNEL.capsuleMorphAnalyze, () => [])
  handle(CHANNEL.capsuleMorphList, () => [])
  // 预设依赖解析复用胶囊通道组；本仓按本地三态规则解析，不做授权或配额判定。
  handle(CHANNEL.capsulePresetDepsBegin, (_e, paths: string[]) => getDependencySessions().begin(paths))
  handle(CHANNEL.capsulePresetDepsGet, (_e, sessionId: string, filePath: string) =>
    getDependencySessions().get(sessionId, filePath)
  )
  handle(CHANNEL.capsulePresetDepsEnd, (_e, sessionId: string) =>
    getDependencySessions().end(sessionId)
  )

  log.info('access 通道已注册')
}
