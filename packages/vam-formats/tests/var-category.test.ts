import { describe, expect, it } from 'vitest'
import {
  VAR_CATEGORY_COLORS,
  VAR_CATEGORY_ORDER,
  categoryFromEntries,
  resolveVarCategories,
  resolveVarCategory
} from '../src/library/var-category'

describe('categoryFromEntries：对齐 1.2.2 parseCategory', () => {
  it('服饰与发型按目录判定；有 Saves/scene 时两者都被场景排除', () => {
    expect(categoryFromEntries(['Custom/Clothing/Female/a.vam'])).toBe('clothes')
    expect(categoryFromEntries(['Custom/Hair/Female/b.vam'])).toBe('hair')
    expect(categoryFromEntries(['Custom/Clothing/Female/a.vam', 'Saves/scene/x.json'])).toBe(
      'scene'
    )
    expect(categoryFromEntries(['Custom/Hair/Female/b.vam', 'Saves/scene/x.json'])).toBe('scene')
  })

  it('外观要求 female 与 male 变形目录同时存在，且无 SubScene/Sounds', () => {
    expect(
      categoryFromEntries([
        'Custom/Atom/Person/Morphs/female/a.vmb',
        'Custom/Atom/Person/Morphs/male/b.vmb'
      ])
    ).toBe('looks')
    // 只有 female：原版 parseCategory 的 conditions.every 不通过
    expect(categoryFromEntries(['Custom/Atom/Person/Morphs/female/a.vmb'])).toBe('other')
    expect(
      categoryFromEntries([
        'Custom/Atom/Person/Morphs/female/a.vmb',
        'Custom/Atom/Person/Morphs/male/b.vmb',
        'Custom/SubScene/s.json'
      ])
    ).toBe('other')
  })

  it('Appearance/Skin 的 .vap 不再单独算外观（原版只认 Morphs 目录）', () => {
    expect(categoryFromEntries(['Custom/Atom/Person/Appearance/a.vap'])).toBe('other')
    expect(categoryFromEntries(['Custom/Atom/Person/Skin/b.vap'])).toBe('other')
  })

  it('姿势认 Pose 目录；插件与资产互斥时资产优先', () => {
    expect(categoryFromEntries(['Custom/Atom/Person/Pose/c.vap'])).toBe('pose')
    expect(categoryFromEntries(['Custom/Atom/Person/Pose/readme.txt'])).toBe('pose')
    expect(
      categoryFromEntries(['Custom/Scripts/foo.cs', 'Custom/Assets/props/x.assetbundle'])
    ).toBe('assets')
  })

  it('纯脚本包标插件，纯资源包标资产', () => {
    expect(categoryFromEntries(['Custom/Scripts/foo.cs'])).toBe('plugin')
    expect(categoryFromEntries(['Custom/Scripts/foo.dll'])).toBe('plugin')
    expect(categoryFromEntries(['Custom/Assets/props/x.assetbundle'])).toBe('assets')
    expect(categoryFromEntries(['Custom/Assets/textures/y.png'])).toBe('assets')
  })

  it('原版 includes 大小写敏感；反斜杠归一后仍按原大小写匹配', () => {
    expect(categoryFromEntries(['Custom\\Clothing\\Female\\a.vam'])).toBe('clothes')
    expect(categoryFromEntries(['custom/clothing/Female/a.vam'])).toBe('other')
  })

  it('条目全不命中时落「其他」', () => {
    expect(categoryFromEntries(['meta.json'])).toBe('other')
  })
})

describe('resolveVarCategory：条目优先，contentList 仅旧索引兜底', () => {
  it('有可判定条目时忽略 contentList', () => {
    expect(resolveVarCategory(['Custom'], ['Custom/Clothing/x.vam'])).toBe('clothes')
  })

  it('条目不可判定时按原版落「其他」，不退回 contentList', () => {
    expect(resolveVarCategory(['Saves'], ['meta.json'])).toBe('other')
    expect(resolveVarCategory(['Custom'], ['meta.json'])).toBe('other')
  })

  it('没有条目时只看 contentList', () => {
    expect(resolveVarCategory(['Saves'])).toBe('scene')
    expect(resolveVarCategory([])).toBe('other')
  })
})

describe('分类颜色表与顺序（原版 CATEGORY_COLOR_MAP 实测值）', () => {
  it('八个分类都有色值且顺序固定', () => {
    expect(VAR_CATEGORY_ORDER).toEqual([
      'looks',
      'clothes',
      'hair',
      'scene',
      'plugin',
      'pose',
      'assets',
      'other'
    ])
    for (const category of VAR_CATEGORY_ORDER) {
      expect(VAR_CATEGORY_COLORS[category]).toMatch(/^#[0-9A-F]{6}$/i)
    }
  })

  it('关键色值与原版一致', () => {
    expect(VAR_CATEGORY_COLORS.scene).toBe('#FF5722')
    expect(VAR_CATEGORY_COLORS.clothes).toBe('#7D74FF')
    expect(VAR_CATEGORY_COLORS.hair).toBe('#006AFF')
    expect(VAR_CATEGORY_COLORS.other).toBe('#828282')
  })
})

describe('resolveVarCategories（原版抽屉多标签 categoryList）', () => {
  it('多类型按原版顺序 外观→服饰→发型→场景 输出，主标签仍是场景优先', () => {
    const paths = [
      'Saves/scene/x.json',
      'Custom/Clothing/Female/a.vam',
      'Custom/Hair/Female/b.vam',
      'Custom/Atom/Person/Morphs/female/c.vmb'
    ]
    expect(resolveVarCategories(['Custom', 'Saves'], paths)).toEqual([
      'looks',
      'clothes',
      'hair',
      'scene'
    ])
    expect(resolveVarCategory(['Custom', 'Saves'], paths)).toBe('scene')
  })

  it('插件排在姿势之前（原版 parseCategoryList 顺序）', () => {
    expect(
      resolveVarCategories([], ['Custom/Scripts/foo.cs', 'Custom/Atom/Person/Pose/c.vap'])
    ).toEqual(['plugin', 'pose'])
  })

  it('条目不可判定时返回空数组，不退回 contentList', () => {
    expect(resolveVarCategories(['Saves'], ['meta.json'])).toEqual([])
    expect(resolveVarCategories(['Custom'], ['meta.json'])).toEqual([])
  })

  it('没有条目时才退回 contentList（旧索引兜底）', () => {
    expect(resolveVarCategories(['Saves'])).toEqual(['scene'])
    expect(resolveVarCategories(['Custom'])).toEqual([])
  })
})
