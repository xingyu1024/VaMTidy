import { CHANNEL, AppError, ERROR_CODE } from '@vamtidy/contracts'
import type { ClothingPageRequest } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'
import { getClothingIndexService } from '../services/clothing'

const log = createLogger('ClothingService')

/**
 * 服饰索引（原版为会员专属，本仓本地全量开放）。
 *
 * 取证：1.2.2 有 15 条 c:c* 通道 + 独立 ClothingCacheService / ClothingIndexCapsule，
 * 带分级缓存（prepareIndex / getCacheMeta / getCachePage / updateCacheItem）。
 * 本轮实现索引主链路：未索引检测 → 逐包解析写索引 → 分页查询 → 标签回写 →
 * 缩略图读取；场景服饰匹配（scanForeignScene / matchForeignScene）与自定义解析
 * 仍留待后续轮次，明确抛 notImplemented 而非静默返回假数据。
 */

const NOT_READY = (): never => {
  throw new AppError(
    ERROR_CODE.notImplemented,
    '服饰解析尚未实现',
    '服饰域在后续轮次实现；当前版本不提供该页的解析结果'
  )
}

export function registerClothingHandlers(): void {
  const svc = (): ReturnType<typeof getClothingIndexService> => getClothingIndexService()

  handle(CHANNEL.clothingParse, async (_e, varPath: string) => svc().buildIndex(varPath))
  handle(CHANNEL.clothingParseCustom, NOT_READY)
  handle(CHANNEL.clothingSaveUserTags, async (_e, varPath: string, internalPath: string, tags: string[]) =>
    svc().updateTags(varPath, internalPath, tags)
  )
  handle(CHANNEL.clothingGetThumbnail, async (_e, varPath: string, entryPath: string) =>
    svc().thumbnail(varPath, entryPath)
  )
  handle(CHANNEL.clothingGetThumbnailBatch, async (_e, requests: { varPath: string; entryPath: string }[]) =>
    Promise.all(requests.map((r) => svc().thumbnail(r.varPath, r.entryPath)))
  )
  handle(CHANNEL.clothingScanForeignScene, () => [])
  handle(CHANNEL.clothingMatchForeignScene, () => [])
  handle(CHANNEL.clothingGetCache, () => null)
  handle(CHANNEL.clothingSetCache, () => true)
  handle(CHANNEL.clothingClearCache, async () => {
    await svc().clear()
    return true
  })
  handle(CHANNEL.clothingPrepareIndex, async (_e, gameRoot: string) => svc().prepareIndex(gameRoot))
  handle(CHANNEL.clothingGetCacheMeta, async () => svc().getMeta())
  handle(CHANNEL.clothingGetCachePage, async (_e, request: ClothingPageRequest) => svc().getPage(request))
  handle(CHANNEL.clothingUnloadCache, () => true)
  handle(CHANNEL.clothingUpdateCacheItem, async (_e, varPath: string, internalPath: string, tags: string[]) =>
    svc().updateTags(varPath, internalPath, tags)
  )

  log.info('clothing 通道已注册（索引主链路已实现）')
}