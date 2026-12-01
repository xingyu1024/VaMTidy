import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractVamItems } from '@vamtidy/vam-formats'
import { readZipEntries } from '../../main/services/vam-index'

/**
 * 在**真实库**上验证 `.vam` 粒度索引的关键不变量（alignment-plan A7）。
 *
 * 真实库路径按本机固定（`F:/VAM/AddonPackages`）；不存在时整组跳过，
 * 这样 CI / 其他机器不会失败。断言只挑**稳定事实**（目录里有几份 `.vam`），
 * 不锁定条目总数（库会变）。
 */

const ROOT = 'F:/VAM/AddonPackages'
const available = existsSync(ROOT)

/** 已知含多份 `.vam` 的目录（实测：54 份鞋部件）。 */
const KIT_VAR = join(ROOT, 'VL_13', 'VL_13.Shoe_KIT2.1.var')

describe.skipIf(!available)('真实库：.vam 粒度', () => {
  it('Shoe_KIT 目录内确有数十份 .vam（按目录合并会丢掉它们）', async () => {
    if (!existsSync(KIT_VAR)) return
    const entries = await readZipEntries(KIT_VAR)
    const vams = entries.filter(
      (entry) =>
        entry.name.toLowerCase().startsWith('custom/clothing/') &&
        entry.name.toLowerCase().endsWith('.vam')
    )
    expect(vams.length).toBeGreaterThan(40)
    // 全部落在同一个物品目录（5 段）里：目录粒度只会得到 1 条
    const folders = new Set(vams.map((entry) => entry.name.split('/').slice(0, 5).join('/')))
    expect(folders.size).toBe(1)
    // 走 `.vam` 粒度提取时，应当得到与 `.vam` 数量相同的条目
    const extracted = extractVamItems(entries.map((entry) => ({ path: entry.name })))
    expect(extracted).toHaveLength(vams.length)
    expect(new Set(extracted.map((item) => item.name)).size).toBe(vams.length)
  })
})
