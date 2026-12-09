import { CHANNEL, type DemandSyncRequest, type DemandSyncResult } from '@vamtidy/contracts'
import { handle } from './router'
import { getGameRoots } from '../store'
import { assertInsideAny } from '../util/path-guard'
import { clearDemandLinks, syncDemandLinks } from '../services/demand/link-sync'
import { createLogger } from '../log'

const log = createLogger('DemandHandler')

/**
 * 按需启动的本地同步（对齐 1.2.2 `create-symlink` / `create-folder-symlink`）。
 *
 * 原版「生成链接」不是只写一段命令行：它把选中方案涉及的包在
 * `AddonPackages/link-packages`、依赖在 `depend`、文件夹在 `link-folders`
 * 下建成软链，VaM 启动时就能只加载这些包。本仓此前只把
 * `VaM.exe -onDemand="…"` 文本写进剪贴板，包并没有同步过去。
 *
 * 守卫：`gameRoot` 必须命中已配置库根（`assertInsideAny` 对自身也成立）；
 * 链接**目标**允许在库根外（依赖可能来自另一个库根），与原版一致。
 */
export function registerDemandHandlers(): void {
  handle(
    CHANNEL.demandSyncLinks,
    async (_e, request: DemandSyncRequest): Promise<DemandSyncResult> => {
      const roots = getGameRoots()
      assertInsideAny(roots, request.gameRoot, '按需启动库根')
      // 链接位置固定在 AddonPackages 下，目标不做库根限制（原版允许跨库依赖）。
      const result = await syncDemandLinks({
        gameRoot: request.gameRoot,
        varPaths: request.varPaths ?? [],
        dependencyPaths: request.dependencyPaths ?? [],
        folderPaths: request.folderPaths ?? [],
        splitDepend: request.splitDepend === true
      })
      if (!result.ok) {
        log.warn('按需启动链接部分失败', {
          linked: result.linked,
          failed: result.failed.length,
          first: result.failed[0]
        })
      }
      return result
    }
  )

  handle(CHANNEL.demandClearLinks, async (_e, gameRoot: string): Promise<DemandSyncResult> => {
    assertInsideAny(getGameRoots(), gameRoot, '按需启动库根')
    return clearDemandLinks(gameRoot)
  })

  log.info('demand 通道已注册')
}
