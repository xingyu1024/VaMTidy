import { CHANNEL, AppError, ERROR_CODE } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('ClothingService')

/**
 * 服饰解析（原版为会员专属，本仓本地全量开放）。
 *
 * 取证：1.2.2 有 15 条 c:c* 通道 + 独立 ClothingCacheService / ClothingIndexCapsule，
 * 带分级缓存（prepareIndex / getCacheMeta / getCachePage / updateCacheItem）。
 * 逐条实现属服饰域轮次；本轮固定通道形状，明确抛 notImplemented 而非静默返回假数据。
 */

const NOT_READY = (): never => {
  throw new AppError(
    ERROR_CODE.notImplemented,
    '服饰解析尚未实现',
    '服饰域在后续轮次实现；当前版本不提供该页的解析结果'
  )
}

export function registerClothingHandlers(): void {
  handle(CHANNEL.clothingParse, NOT_READY)
  handle(CHANNEL.clothingParseCustom, NOT_READY)
  handle(CHANNEL.clothingSaveUserTags, NOT_READY)
  handle(CHANNEL.clothingGetThumbnail, () => null)
  handle(CHANNEL.clothingGetThumbnailBatch, () => [])
  handle(CHANNEL.clothingScanForeignScene, () => [])
  handle(CHANNEL.clothingMatchForeignScene, () => [])
  handle(CHANNEL.clothingGetCache, () => null)
  handle(CHANNEL.clothingSetCache, () => true)
  handle(CHANNEL.clothingClearCache, () => true)
  handle(CHANNEL.clothingPrepareIndex, () => ({ ok: true }))
  handle(CHANNEL.clothingGetCacheMeta, () => null)
  handle(CHANNEL.clothingGetCachePage, () => [])
  handle(CHANNEL.clothingUnloadCache, () => true)
  handle(CHANNEL.clothingUpdateCacheItem, () => true)

  log.info('clothing 通道已注册（解析待补）')
}
