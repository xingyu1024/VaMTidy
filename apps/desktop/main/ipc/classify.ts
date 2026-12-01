import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  CHANNEL,
  PUSH,
  AppError,
  ERROR_CODE,
  type ClassifyApplyMove,
  type ClassifyApplyRequest,
  type ClassifyApplyResult,
  type ClassifyLayoutName,
  type ClassifyLedger,
  type TransferProgress
} from '@vamtidy/contracts'
import { handle } from './router'
import { getGameRoots } from '../store'
import { assertInside, assertInsideAny } from '../util/path-guard'
import { applyClassifyMoves } from '../services/classify/apply'
import { createLogger } from '../log'

const log = createLogger('ClassifyHandler')

const MAX_MOVES = 20_000

/**
 * AddonPackages 自动分类执行（K-5）。
 *
 * 渲染层传来的路径全部视为不可信：源与目标都必须落在
 * `<库根>/AddonPackages` 内，库根本身还必须在已配置库根清单里。
 * 所有失败都进 `failed[]`（missing/conflict/error），不抛整批异常——
 * 一个包被占用不该让其余包不整理。
 */
function validate(request: ClassifyApplyRequest): {
  addonRoot: string
  moves: ClassifyApplyMove[]
  dryRun: boolean
  layout: ClassifyLayoutName
} {
  if (!request || typeof request.root !== 'string' || !Array.isArray(request.moves)) {
    throw new AppError(ERROR_CODE.invalidArgument, '分类执行请求格式错误')
  }
  if (request.moves.length > MAX_MOVES) {
    throw new AppError(ERROR_CODE.invalidArgument, `一次最多执行 ${MAX_MOVES} 个移动`)
  }
  const addonRoot = join(request.root, 'AddonPackages')
  assertInsideAny(getGameRoots(), addonRoot, 'AddonPackages')
  const moves = request.moves.map((move) => {
    if (!move || typeof move.filePath !== 'string' || typeof move.to !== 'string') {
      throw new AppError(ERROR_CODE.invalidArgument, '分类移动项格式错误')
    }
    const filePath = assertInside(addonRoot, move.filePath, '移动源')
    const to = assertInside(addonRoot, move.to, '移动目标')
    if (!filePath.toLowerCase().endsWith('.var') || !to.toLowerCase().endsWith('.var')) {
      throw new AppError(ERROR_CODE.invalidArgument, '自动分类只处理 .var 文件')
    }
    if (basename(filePath).toLowerCase() !== basename(to).toLowerCase()) {
      throw new AppError(ERROR_CODE.invalidArgument, '自动分类目标文件名必须与源文件名一致')
    }
    return { ...move, filePath, to }
  })
  return {
    addonRoot,
    moves,
    dryRun: request.dryRun === true,
    layout: request.layout === 'authorFirst' ? 'authorFirst' : 'categoryFirst'
  }
}

async function writeLedger(
  addonRoot: string,
  layout: ClassifyLayoutName,
  moves: readonly ClassifyApplyMove[]
): Promise<void> {
  const ledgerPath = join(addonRoot, '_VaMTidy', 'categories.json')
  const ledger: ClassifyLedger = {
    version: 1,
    layout,
    appliedAt: Date.now(),
    moves: moves.map((move) => ({
      from: move.filePath,
      to: move.to,
      category: move.category,
      confidence: move.confidence,
      sizeBytes: move.sizeBytes,
      reason: move.reason
    }))
  }
  await mkdir(dirname(ledgerPath), { recursive: true })
  await writeFile(ledgerPath, JSON.stringify(ledger, null, 2), 'utf8')
}

export function registerClassifyHandlers(): void {
  handle(CHANNEL.classifyApply, async (event, request: ClassifyApplyRequest) => {
    const { addonRoot, moves, dryRun, layout } = validate(request)
    const sender = (event as { sender?: { send: (channel: string, payload: unknown) => void } })
      .sender
    const outcome = await applyClassifyMoves(moves, dryRun, undefined, (done, total, current) => {
      // 进度只用于真实执行；每 20 条推一次，避免 4k 次 IPC 刷爆渲染层。
      if (dryRun || (done % 20 !== 0 && done !== total) || !sender) return
      sender.send(PUSH.copyFilesProgress, {
        source: 'classify',
        action: 'move',
        done,
        total,
        current
      } satisfies TransferProgress)
    })
    const { succeeded, ...result } = outcome
    let ledgerWarning: string | undefined
    if (!dryRun && succeeded.length > 0) {
      try {
        // 台账只记这一批成功的移动；撤销按 to → from 反向执行。
        await writeLedger(addonRoot, layout, succeeded)
      } catch (error) {
        ledgerWarning = error instanceof Error ? error.message : String(error)
      }
    }
    log.info(
      `${dryRun ? '预演' : '执行'}分类：${result.moved}/${result.total} 成功，${result.failed.length} 失败`,
      addonRoot
    )
    return { ...result, ledgerWarning } satisfies ClassifyApplyResult
  })
}
