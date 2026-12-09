import { describe, expect, it } from 'vitest'
import {
  classifyMorphPath,
  listMorphItems,
  MORPH_ROOT,
  summarizeMorphs
} from '../src/morph/classify'

/**
 * 变形分类（alignment-plan A6）。
 *
 * 每条用例对应一条**实测结论**（`F:/VAM` 4,137 个 VAR），
 * 目的是锁住「设计稿被真实数据推翻后」的判定口径，防止回退。
 */

describe('classifyMorphPath', () => {
  it('只认 Custom/Atom/Person/Morphs/ 前缀', () => {
    expect(classifyMorphPath('Custom/Atom/Person/Morphs/female/A.vmi')).toBe('female')
    expect(classifyMorphPath('custom/atom/person/morphs/male/B.vmb')).toBe('male')
  })

  it('排除非人物变形的 /morphs/ 路径（实测 184 个误判来源）', () => {
    // CheesyFX ShakeIt 插件自带的 morphs 目录（180 个）
    expect(
      classifyMorphPath('Custom/Scripts/CheesyFX/ShakeIt/src/morphs/pp/SI_AbsLow_Z.vmi')
    ).toBeNull()
    // MeshedVR 老内容包里的发布源目录（4 个）
    expect(
      classifyMorphPath(
        'Saves/scene/MeshedVR/OlderContent/ReleaseSource/CustomFemale1/Import/morphs/female/X.vmi'
      )
    ).toBeNull()
  })

  it('genitalia 子目录归到对应性别（实测 1,312 + 448）', () => {
    expect(classifyMorphPath(`${MORPH_ROOT}female_genitalia/X.vmi`)).toBe('female')
    expect(classifyMorphPath(`${MORPH_ROOT}male_genitalia/Y.vmi`)).toBe('male')
  })

  it('作者自定义子目录归 other（实测 83 个）', () => {
    expect(classifyMorphPath(`${MORPH_ROOT}ashauryn expression presets/Z.vmi`)).toBe('other')
  })

  it('直接放在 Morphs 根下的文件归 other（实测 51 个）', () => {
    expect(classifyMorphPath(`${MORPH_ROOT}root.vmi`)).toBe('other')
  })

  it('目录条目本身不算变形', () => {
    expect(classifyMorphPath(`${MORPH_ROOT}female/`)).toBeNull()
    expect(classifyMorphPath(MORPH_ROOT)).toBeNull()
  })
})

describe('listMorphItems', () => {
  it('.vmi 与 .vmb 成对时只算一条，取 .vmi 路径与体积', () => {
    const items = listMorphItems([
      { path: `${MORPH_ROOT}female/A.vmi`, size: 700 },
      { path: `${MORPH_ROOT}female/A.vmb`, size: 5000 }
    ])
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('A')
    expect(items[0].relPath).toBe(`${MORPH_ROOT}female/A.vmi`)
    expect(items[0].size).toBe(700)
  })

  it('顺序无关：先 .vmb 后 .vmi 结果相同', () => {
    const items = listMorphItems([
      { path: `${MORPH_ROOT}female/A.vmb`, size: 5000 },
      { path: `${MORPH_ROOT}female/A.vmi`, size: 700 }
    ])
    expect(items[0].relPath).toBe(`${MORPH_ROOT}female/A.vmi`)
    expect(items[0].size).toBe(700)
  })

  it('只有 .vmb 也算一条（实测单边 2 例）', () => {
    const items = listMorphItems([{ path: `${MORPH_ROOT}male/Solo.vmb`, size: 123 }])
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('Solo')
    expect(items[0].size).toBe(123)
  })

  it('同目录不同主干不合并；跨目录同主干不合并', () => {
    const items = listMorphItems([
      { path: `${MORPH_ROOT}female/A.vmi` },
      { path: `${MORPH_ROOT}female/B.vmi` },
      { path: `${MORPH_ROOT}male/A.vmi` }
    ])
    expect(items).toHaveLength(3)
  })

  it('只差大小写的两条合并（Windows 文件系统不区分大小写，二者不可能同时存在）', () => {
    const items = listMorphItems([
      { path: `${MORPH_ROOT}female/Ab.vmi` },
      { path: `${MORPH_ROOT}female/aB.vmb` }
    ])
    expect(items).toHaveLength(1)
    // 配对后保留 .vmi 的路径
    expect(items[0].relPath).toBe(`${MORPH_ROOT}female/Ab.vmi`)
  })

  it('结果按 relPath 稳定排序', () => {
    const items = listMorphItems([
      { path: `${MORPH_ROOT}male/Z.vmi` },
      { path: `${MORPH_ROOT}female/A.vmi` }
    ])
    expect(items.map((item) => item.name)).toEqual(['A', 'Z'])
  })

  it('非变形条目全部忽略', () => {
    expect(
      listMorphItems([
        { path: 'Custom/Clothing/Female/A/I/x.vab' },
        { path: 'Custom/Scripts/X/morphs/a.vmi' }
      ])
    ).toEqual([])
  })
})

describe('summarizeMorphs', () => {
  it('按性别汇总，preloadMorphs 恒为 null（实测 0 个 meta.json 有该字段）', () => {
    const summary = summarizeMorphs([
      { path: `${MORPH_ROOT}female/A.vmi` },
      { path: `${MORPH_ROOT}female_genitalia/B.vmb` },
      { path: `${MORPH_ROOT}male/C.vmi` },
      { path: `${MORPH_ROOT}custom/D.vmi` }
    ])
    expect(summary.morphCount).toBe(4)
    expect(summary.byGender).toEqual({ female: 2, male: 1, other: 1 })
    expect(summary.preloadMorphs).toBeNull()
  })

  it('isMorphOnly：只有变形 + meta.json 的包为 true（实测 82 个）', () => {
    expect(
      summarizeMorphs([
        { path: 'meta.json' },
        { path: `${MORPH_ROOT}female/A.vmi` },
        { path: `${MORPH_ROOT}female/A.vmb` }
      ]).isMorphOnly
    ).toBe(true)
  })

  it('含服饰 / 场景 / 脚本即不是纯变形包', () => {
    for (const extra of [
      'Custom/Clothing/Female/A/I/x.vab',
      'Saves/scene/x.json',
      'Custom/Scripts/X/x.cs'
    ]) {
      expect(
        summarizeMorphs([
          { path: 'meta.json' },
          { path: `${MORPH_ROOT}female/A.vmi` },
          { path: extra }
        ]).isMorphOnly
      ).toBe(false)
    }
  })

  it('没有任何资源的空包不算纯变形包（避免 0 条目被当成 true）', () => {
    expect(summarizeMorphs([{ path: 'meta.json' }]).isMorphOnly).toBe(false)
  })

  it('目录条目不影响 isMorphOnly', () => {
    expect(
      summarizeMorphs([
        { path: 'meta.json' },
        { path: `${MORPH_ROOT}female/` },
        { path: `${MORPH_ROOT}female/A.vmi` }
      ]).isMorphOnly
    ).toBe(true)
  })
})
