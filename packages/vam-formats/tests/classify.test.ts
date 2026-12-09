import { describe, expect, it } from 'vitest'
import {
  CLASSIFY_CATEGORY_DIRS,
  classifySignals,
  collectSignals,
  planClassification,
  sanitizePathSegment,
  type ClassifyInput,
  type ClassifySignals
} from '../src'

const EMPTY: ClassifySignals = {
  clothItem: 0,
  hairItem: 0,
  morphFile: 0,
  morphUnderMorphs: 0,
  appearPreset: 0,
  scene: 0,
  asset: 0,
  sound: 0,
  script: 0
}

function signals(overrides: Partial<ClassifySignals>): ClassifySignals {
  return { ...EMPTY, ...overrides }
}

describe('collectSignals', () => {
  it('按条目路径计数，大小写/分隔符归一', () => {
    const found = collectSignals([
      'Custom\\Clothing\\Female\\Acme\\Dress\\Dress.vam',
      'custom/clothing/male/acme/suit/suit.vam',
      'Custom/Hair/Acme/Hair.vam',
      'Custom/Atom/Person/Morphs/female/body.vmi',
      'Custom/Atom/Person/Morphs/female/body.vmb',
      'Custom/Atom/Person/Appearance/Acme/Look.vap',
      'Saves/Scene/Acme/Scene.json',
      'Saves/Person/Acme/Look.json',
      'Custom/Assets/Acme/asset.assetbundle',
      'Custom/Sounds/Acme/voice.wav',
      'Custom/Scripts/Acme/plugin.cs',
      'Custom/Scripts/Acme/lib.dll'
    ])
    expect(found).toEqual({
      clothItem: 2,
      hairItem: 1,
      morphFile: 2,
      morphUnderMorphs: 2,
      appearPreset: 1,
      scene: 2,
      asset: 1,
      sound: 1,
      script: 2
    })
  })

  it('不把贴图/普通 json 当信号', () => {
    expect(collectSignals(['Custom/Clothing/Female/Acme/tex.png', 'Saves/Scene/a.txt'])).toEqual(
      EMPTY
    )
  })
})

describe('classifySignals（§2.3 优先级）', () => {
  it('服饰/头发命中即停，按件数给 0.85/1.00', () => {
    expect(classifySignals(signals({ clothItem: 1, scene: 1 }))).toEqual({
      category: 'clothing',
      confidence: 0.85
    })
    expect(classifySignals(signals({ clothItem: 2, scene: 1 }))).toEqual({
      category: 'clothing',
      confidence: 1
    })
    expect(classifySignals(signals({ hairItem: 1 }))).toEqual({
      category: 'hair',
      confidence: 0.85
    })
  })

  it('资产需超过场景两倍', () => {
    expect(classifySignals(signals({ asset: 3, scene: 1 }))).toEqual({
      category: 'assets',
      confidence: 1
    })
    expect(classifySignals(signals({ asset: 2, scene: 1 }))).toEqual({
      category: 'scenes',
      confidence: 0.7
    })
    expect(classifySignals(signals({ asset: 2, scene: 2 }))).toEqual({
      category: 'scenes',
      confidence: 0.7
    })
  })

  it('场景包即便带变形/音效也不判成变形/音效', () => {
    expect(classifySignals(signals({ morphFile: 10, scene: 1 }))).toEqual({
      category: 'scenes',
      confidence: 0.7
    })
    expect(classifySignals(signals({ sound: 5, scene: 1 }))).toEqual({
      category: 'scenes',
      confidence: 0.7
    })
  })

  it('纯插件/外观/音效/变形', () => {
    expect(classifySignals(signals({ script: 1 }))).toEqual({
      category: 'plugins',
      confidence: 0.9
    })
    expect(classifySignals(signals({ appearPreset: 1 }))).toEqual({
      category: 'appearance',
      confidence: 0.9
    })
    expect(classifySignals(signals({ sound: 1 }))).toEqual({ category: 'sounds', confidence: 0.9 })
    expect(classifySignals(signals({ morphFile: 1 }))).toEqual({
      category: 'morphs',
      confidence: 0.85
    })
  })

  it('无信号返回 null；残余组合压到阈值以下', () => {
    expect(classifySignals(EMPTY)).toEqual({ category: null, confidence: 0 })
    expect(classifySignals(signals({ asset: 1 }))).toEqual({ category: 'assets', confidence: 0.9 })
    expect(classifySignals(signals({ script: 1, scene: 1 }))).toEqual({
      category: 'scenes',
      confidence: 0.7
    })
  })
})

describe('sanitizePathSegment', () => {
  it('清 Windows 非法字符、尾部点空格，空值回退 _', () => {
    expect(sanitizePathSegment('abc tits')).toBe('abc tits')
    expect(sanitizePathSegment('a<b>c:"d/e\\f|g?h*i')).toBe('a_b_c__d_e_f_g_h_i')
    expect(sanitizePathSegment('name... ')).toBe('name')
    expect(sanitizePathSegment('...')).toBe('_')
    expect(sanitizePathSegment('')).toBe('_')
  })
})

describe('planClassification（K-2）', () => {
  const root = 'F:/VAM/AddonPackages'

  function input(filePath: string, overrides: Partial<ClassifyInput> = {}): ClassifyInput {
    return {
      filePath,
      sizeBytes: 100,
      signals: signals({ clothItem: 2 }),
      ...overrides
    }
  }

  it('类型优先：<Category>/<Author>/<file>', () => {
    const plan = planClassification([input('F:/VAM/AddonPackages/Eros/Eros.Monika.1.var')], {
      addonRoot: root,
      layout: 'categoryFirst'
    })

    expect(plan.moves).toEqual([
      {
        filePath: 'F:/VAM/AddonPackages/Eros/Eros.Monika.1.var',
        from: 'F:/VAM/AddonPackages/Eros/Eros.Monika.1.var',
        to: 'F:/VAM/AddonPackages/Clothing/Eros/Eros.Monika.1.var',
        category: 'clothing',
        confidence: 1,
        sizeBytes: 100,
        reason: 'category'
      }
    ])
    expect(plan.categories).toEqual([
      { category: 'clothing', count: 1, sizeBytes: 100, precision: 0.948 }
    ])
  })

  it('作者优先：<Author>/<Category>/<file>', () => {
    const plan = planClassification(
      [input('F:/VAM/AddonPackages/Clothing/Eros/Eros.Monika.1.var')],
      { addonRoot: root, layout: 'authorFirst' }
    )
    expect(plan.moves[0].to).toBe('F:/VAM/AddonPackages/Eros/Clothing/Eros.Monika.1.var')
  })

  it('分类已正确、仅作者目录错：reason=author', () => {
    const categoryFirst = planClassification(
      [input('F:/VAM/AddonPackages/Clothing/abc_tits/abc tits.X.1.var')],
      { addonRoot: root, layout: 'categoryFirst' }
    )
    expect(categoryFirst.moves[0].to).toBe(
      'F:/VAM/AddonPackages/Clothing/abc tits/abc tits.X.1.var'
    )
    expect(categoryFirst.moves[0].reason).toBe('author')

    const authorFirst = planClassification(
      [input('F:/VAM/AddonPackages/abc_tits/Clothing/abc tits.X.1.var')],
      { addonRoot: root, layout: 'authorFirst' }
    )
    expect(authorFirst.moves[0].reason).toBe('author')
  })

  it('低置信度场景/无信号/读不出/文件名不可解析都留在原地', () => {
    const plan = planClassification(
      [
        input('F:/VAM/AddonPackages/A/Scene.1.var', {
          signals: signals({ scene: 1 })
        }),
        input('F:/VAM/AddonPackages/A/Empty.1.var', { signals: EMPTY }),
        input('F:/VAM/AddonPackages/A/Broken.1.var', { unreadable: true }),
        input('F:/VAM/AddonPackages/A/not-a-var.var')
      ],
      { addonRoot: root, layout: 'categoryFirst' }
    )

    expect(plan.moves).toHaveLength(0)
    expect(plan.skipped.map((entry) => entry.reason)).toEqual([
      'scene',
      'unsorted',
      'unreadable',
      'unparsable'
    ])
    expect(plan.totalKeepBytes).toBe(400)
  })

  it('阈值可调：0.9 会拦下单件服饰（0.85），0.8 放行', () => {
    const oneItem = input('F:/VAM/AddonPackages/A/A.B.1.var', {
      signals: signals({ clothItem: 1 })
    })
    expect(
      planClassification([oneItem], {
        addonRoot: root,
        layout: 'categoryFirst',
        minConfidence: 0.9
      }).moves
    ).toHaveLength(0)
    expect(
      planClassification([oneItem], {
        addonRoot: root,
        layout: 'categoryFirst',
        minConfidence: 0.8
      }).moves
    ).toHaveLength(1)
  })

  it('已在目标位置：already-sorted，不产生移动', () => {
    const plan = planClassification(
      [input('F:/VAM/AddonPackages/Clothing/Eros/Eros.Monika.1.var')],
      { addonRoot: root, layout: 'categoryFirst' }
    )
    expect(plan.moves).toHaveLength(0)
    expect(plan.skipped[0].reason).toBe('already-sorted')
  })

  it('目录名映射与设计一致', () => {
    expect(CLASSIFY_CATEGORY_DIRS).toMatchObject({
      clothing: 'Clothing',
      hair: 'Hair',
      assets: 'Assets',
      plugins: 'Plugins',
      appearance: 'Appearance',
      morphs: 'Morphs',
      scenes: 'Scenes'
    })
  })
})
