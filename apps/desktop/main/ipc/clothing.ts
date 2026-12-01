import { CHANNEL, AppError, ERROR_CODE } from '@vamtidy/contracts'
import type { ClothingPageRequest, ClothingVariantPageRequest } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'
import { getClothingIndexService } from '../services/clothing'
import { resolve } from 'node:path'
import { getGameRoots } from '../store'
import { assertInsideAny, isInside } from '../util/path-guard'
import { matchSceneClothing, parseLooseClothing, readSceneClothingRefs } from '../services/clothing/custom'

const log = createLogger('ClothingService')

/**
 * 服饰索引（原版为会员专属，本仓本地全量开放）。
 *
 * 取证：1.2.2 有 15 条 c:c* 通道 + 独立 ClothingCacheService / ClothingIndexCapsule，
 * 带分级缓存（prepareIndex / getCacheMeta / getCachePage / updateCacheItem）。
 * 本轮实现索引主链路：未索引检测 → 逐包解析写索引 → 分页查询 → 标签回写 →
 * 缩略图读取、散装服饰解析（parseCustom）、场景服饰引用匹配
 * （scanForeignScene / matchForeignScene）、`.vam` 原文读取（走 `var.readText`）。
 */

export function registerClothingHandlers(): void {
  const svc = (): ReturnType<typeof getClothingIndexService> => getClothingIndexService()

  handle(CHANNEL.clothingParse, async (_e, varPath: string, gameRoot?: string) =>
    svc().buildIndex(varPath, gameRoot || undefined)
  )
  /**
   * 散装服饰：游戏目录 `Custom/Clothing` 下**不在 VAR 里**的 `.vam`。
   *
   * 实测本机只有 16 个，是 VAR 索引的补充。返回 `{ items, invalid }`，
   * 与 VAR 索引**分开存**（索引主键是 varPath，散装条目没有 VAR）。
   */
  handle(CHANNEL.clothingParseCustom, async (_e, gameRoot: string) => parseLooseClothing(gameRoot))
  /**
   * P8：标签写 `.vam` 同名 `.prefs` 旁车（原版 1.2.2 语义），不修改 VAR 包体。
   * 库根必须来自已配置的库根列表；实际 .prefs 路径再由服务层做
   * `Custom/Clothing` 相对路径校验。
   */
  handle(
    CHANNEL.clothingSaveUserTags,
    async (
      _e,
      gameRootPath: string,
      varPath: string,
      internalPath: string,
      tags: string[],
      replaceBuiltInTags = false
    ) => {
      const roots = getGameRoots()
      const declared = assertInsideAny(roots, gameRootPath, '服饰库根')
      // 多库根时按 VAR 实际所在根写旁车；UI 的 activeGameRoot 只作兜底。
      const containing = roots.find((root) => isInside(root, varPath))
      return svc().saveUserTags(
        containing ? resolve(containing) : declared,
        varPath,
        internalPath,
        tags,
        Boolean(replaceBuiltInTags)
      )
    }
  )
  handle(CHANNEL.clothingGetThumbnail, async (_e, varPath: string, entryPath: string) =>
    svc().thumbnail(varPath, entryPath)
  )
  handle(CHANNEL.clothingGetThumbnailBatch, async (_e, requests: { varPath: string; entryPath: string }[]) =>
    Promise.all(requests.map((r) => svc().thumbnail(r.varPath, r.entryPath)))
  )
  /**
   * 扫场景/服饰预设 JSON，抽出全部服饰引用（`geometry.clothing[].internalId`）。
   *
   * `source` 是文件路径数组；返回去重后的引用清单。解析失败的文件静默跳过
   * （场景 JSON 里混有插件配置，坏一个不该让整次扫描失败）。
   */
  handle(CHANNEL.clothingScanForeignScene, async (_e, source: string | string[]) => {
    const files = typeof source === 'string' ? [source] : source
    const refs = []
    const seen = new Set<string>()
    for (const file of files) {
      let list
      try {
        list = await readSceneClothingRefs(file)
      } catch {
        continue
      }
      for (const ref of list) {
        const key = ref.internalId.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        refs.push(ref)
      }
    }
    return refs
  })

  /**
   * 把场景引用与库内身份对撞，分成 库内存在 / 缺失 / 场景里已关闭 三组。
   *
   * 身份用 `internalId`（`作者:物品名`），**不用引用路径**：路径里的包版本会
   * 随升级变化，按路径匹配会把所有升级过包的引用判成缺失。
   */
  handle(
    CHANNEL.clothingMatchForeignScene,
    async (_e, refs: { packagePath: string; internalId: string; enabled: boolean }[]) => {
      const known = await svc().knownUidKeys()
      return matchSceneClothing(refs, known)
    }
  )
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

  /**
   * C-3…C-7 聚合：重复 uid / 使用率 / 材质替换 / 体积归因 / 预设引用图。
   * 一次调用返回全部，页面切标签不再重复扫描预设与中央目录。
   */
  handle(CHANNEL.clothingGetInsights, async (_e, root: string) => {
    if (typeof root !== 'string' || !root) {
      throw new AppError(ERROR_CODE.invalidArgument, '缺少库根，无法分析服饰')
    }
    return svc().getInsights(root)
  })

  /** C-2：变体浏览（.vap 分页 + 逐变体缩略图路径）。 */
  handle(CHANNEL.clothingGetVariants, async (_e, request: ClothingVariantPageRequest) =>
    svc().getVariants(request ?? {})
  )

  log.info('clothing 通道已注册（索引主链路已实现）')
}