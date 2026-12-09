import { describe, expect, it } from 'vitest'
import {
  VAR_CATEGORY_COLORS,
  VAR_CATEGORY_ORDER,
  categoryFromEntries,
  resolveVarCategories,
  resolveVarCategory
} from '../src/library/var-category'

describe('categoryFromEntries：按包内条目路径判定展示类型', () => {
  it('服饰与发型按 .vam 所在目录判定', () => {
    expect(categoryFromEntries(['Custom/Clothing/Female/a.vam'])).toBe('clothes')
    expect(categoryFromEntries(['Custom/Hair/Female/b.vam'])).toBe('hair')
  })

  it('外观只认 Appearance/Skin 下的 .vap，姿势认 Pose 与 Saves/Presets/Pose', () => {
    expect(categoryFromEntries(['Custom/Atom/Person/Appearance/a.vap'])).toBe('looks')
    expect(categoryFromEntries(['Custom/Atom/Person/Skin/b.vap'])).toBe('looks')
    expect(categoryFromEntries(['Custom/Atom/Person/Pose/c.vap'])).toBe('pose')
    expect(categoryFromEntries(['Saves/Presets/Pose/d.vap'])).toBe('pose')
    // 同目录但不是 .vap：不算外观
    expect(categoryFromEntries(['Custom/Atom/Person/Appearance/readme.txt'])).toBe('other')
  })

  it('场景优先于插件：带脚本的场景包仍标场景', () => {
    expect(categoryFromEntries(['Custom/Scripts/foo.cs', 'Saves/Scene/bar.json'])).toBe('scene')
  })

  it('纯脚本包标插件，纯资源包标资产', () => {
    expect(categoryFromEntries(['Custom/Scripts/foo.cs'])).toBe('plugin')
    expect(categoryFromEntries(['Custom/Scripts/foo.dll'])).toBe('plugin')
    expect(categoryFromEntries(['Custom/Assets/props/x.assetbundle'])).toBe('assets')
    expect(categoryFromEntries(['Custom/Assets/textures/y.png'])).toBe('assets')
  })

  it('路径大小写与反斜杠不影响判定', () => {
    expect(categoryFromEntries(['CUSTOM\\CLOTHING\\Female\\a.VAM'])).toBe('clothes')
  })

  it('条目全不命中时落「其他」', () => {
    expect(categoryFromEntries(['meta.json'])).toBe('other')
  })
})

describe('resolveVarCategory：条目优先，退化到 contentList', () => {
  it('有可判定条目时忽略 contentList', () => {
    expect(resolveVarCategory(['Custom'], ['Custom/Clothing/x.vam'])).toBe('clothes')
  })

  it('条目不可判定时用 contentList：Saves → 场景，Custom → 其他', () => {
    expect(resolveVarCategory(['Saves'], ['meta.json'])).toBe('scene')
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
      'Custom/Atom/Person/Appearance/c.vap'
    ]
    expect(resolveVarCategories(['Custom', 'Saves'], paths)).toEqual([
      'looks',
      'clothes',
      'hair',
      'scene'
    ])
    expect(resolveVarCategory(['Custom', 'Saves'], paths)).toBe('scene')
  })

  it('条目不可判定时退回 contentList', () => {
    expect(resolveVarCategories(['Saves'], ['meta.json'])).toEqual(['scene'])
    expect(resolveVarCategories(['Custom'], ['meta.json'])).toEqual(['other'])
  })
})
