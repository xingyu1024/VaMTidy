import { describe, expect, it } from 'vitest'
import { matchSceneClothing, parseSceneClothingRefs } from '../../main/services/clothing/custom'

/**
 * 场景服饰引用解析（alignment-plan A7 第 4 项）。
 *
 * 样例结构取自 `F:/VAM/Saves/scene/3p_liu.json` 与
 * `F:/VAM/Custom/Atom/Person/Clothing/Preset_221201.vap` 的实测内容：
 * 服饰只出现在 `Person` atom 的 `geometry` storable 里。
 */

const REAL_SCENE = JSON.stringify({
  atoms: [
    { id: 'Empty', type: 'Empty', storables: [{ id: 'control' }] },
    {
      id: '中',
      type: 'Person',
      storables: [
        {
          id: 'geometry',
          clothing: [
            // 原版内置服饰：没有 internalId，不该进结果
            { id: 'Tank Top', enabled: 'false' },
            {
              id: 'Skippy.Skippys_CumClothing.2:/Custom/Clothing/Male/Skippy/Cum/Gens_M1.vam',
              internalId: 'Skippy:Gens_M1',
              enabled: 'true'
            },
            {
              id: 'Qing.221201-doa.1:/Custom/Clothing/Female/Qing/221201/围胸.vam',
              internalId: 'Qing:221201-围胸',
              enabled: 'false'
            }
          ]
        },
        // 插件配置，不是引用
        { id: 'Skynet:Body Stocking:plugin#0_Stopper.ClothingPluginManager', plugins: {} }
      ]
    }
  ]
})

describe('parseSceneClothingRefs', () => {
  it('只从 geometry storable 取引用，跳过内置服饰与插件配置', () => {
    const refs = parseSceneClothingRefs(REAL_SCENE)
    expect(refs.map((ref) => ref.internalId)).toEqual(['Skippy:Gens_M1', 'Qing:221201-围胸'])
    expect(refs[0].packagePath).toContain('Skippy.Skippys_CumClothing.2:')
    expect(refs[0].enabled).toBe(true)
    expect(refs[1].enabled).toBe(false)
  })

  it('同一 internalId 跨多个 atom 只留一条', () => {
    const twice = JSON.stringify({
      atoms: [
        {
          storables: [
            { id: 'geometry', clothing: [{ internalId: 'A:b', id: 'p', enabled: 'true' }] }
          ]
        },
        {
          storables: [
            { id: 'geometry', clothing: [{ internalId: 'a:B', id: 'q', enabled: 'true' }] }
          ]
        }
      ]
    })
    expect(parseSceneClothingRefs(twice)).toHaveLength(1)
  })

  it('非法 JSON / 无 atoms 返回空数组，不抛错', () => {
    expect(parseSceneClothingRefs('nope')).toEqual([])
    expect(parseSceneClothingRefs('{}')).toEqual([])
    expect(parseSceneClothingRefs('[]')).toEqual([])
  })

  it('enabled 缺省视为 false（场景里默认关闭）', () => {
    const text = JSON.stringify({
      atoms: [{ storables: [{ id: 'geometry', clothing: [{ internalId: 'A:b' }] }] }]
    })
    expect(parseSceneClothingRefs(text)[0].enabled).toBe(false)
  })
})

describe('matchSceneClothing', () => {
  it('按 internalId 匹配（忽略大小写），不按包路径', () => {
    const refs = parseSceneClothingRefs(REAL_SCENE)
    // 库里有 skippy:gens_m1；引用路径里的包版本是 .2，库里可能已是 .5
    const result = matchSceneClothing(refs, new Set(['skippy:gens_m1']))
    expect(result.matched.map((ref) => ref.internalId)).toEqual(['Skippy:Gens_M1'])
    expect(result.missing).toEqual([])
    // 场景里关掉的那条单独列出，不算缺失
    expect(result.disabled.map((ref) => ref.internalId)).toEqual(['Qing:221201-围胸'])
  })

  it('库里没有的引用进 missing；关闭的一律进 disabled 即使库里有', () => {
    const refs = parseSceneClothingRefs(REAL_SCENE)
    const result = matchSceneClothing(refs, new Set(['qing:221201-围胸']))
    expect(result.missing.map((ref) => ref.internalId)).toEqual(['Skippy:Gens_M1'])
    expect(result.disabled.map((ref) => ref.internalId)).toEqual(['Qing:221201-围胸'])
  })
})
