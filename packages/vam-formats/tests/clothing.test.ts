import { describe, expect, it } from 'vitest'
import {
  extractClothingItems,
  extractVamItems,
  hasClothing,
  isClothingPath,
  listVamEntries,
  listVariantEntries,
  parseVamMetadata
} from '../src/clothing'

const entries = [
  { path: 'meta.json' },
  { path: 'Custom/Clothing/Female/YameteOuji/Dress_SummerA/tex_diffuse.png' },
  { path: 'Custom/Clothing/Female/YameteOuji/Dress_SummerA/tex_normal.png' },
  { path: 'Custom/Clothing/Female/YameteOuji/Dress_SummerA/thumb.png' },
  { path: 'Custom/Clothing/Male/Creator/Jacket/item.jpg' },
  { path: 'Custom/Clothing/Female/Creator/NoImage/item.vam' },
  { path: 'Custom/Clothing/stray.png' },
  { path: 'Custom/Atom/Person/Morphs/female/x.vmi' }
]

describe('isClothingPath / hasClothing', () => {
  it('识别服饰目录前缀（大小写不敏感）', () => {
    expect(isClothingPath('Custom/Clothing/Female/a/b/c.png')).toBe(true)
    expect(isClothingPath('custom/clothing/female/a/b/c.png')).toBe(true)
    expect(isClothingPath('Custom/Atom/x.vmi')).toBe(false)
  })
  it('hasClothing 仅当存在服饰条目', () => {
    expect(hasClothing(entries)).toBe(true)
    expect(hasClothing([{ path: 'meta.json' }])).toBe(false)
  })
})

describe('extractClothingItems', () => {
  it('按物品目录去重并取缩略图（优先 thumb）', () => {
    const items = extractClothingItems(entries)
    expect(items.map((i) => i.name)).toEqual(['Dress_SummerA', 'Jacket', 'NoImage'])
    const dress = items.find((i) => i.name === 'Dress_SummerA')
    expect(dress?.creator).toBe('YameteOuji')
    expect(dress?.gender).toBe('Female')
    expect(dress?.internalPath).toBe('Custom/Clothing/Female/YameteOuji/Dress_SummerA')
    expect(dress?.thumbnailPath).toBe('Custom/Clothing/Female/YameteOuji/Dress_SummerA/thumb.png')
  })
  it('无图片目录不带缩略图；散文件与不足层级忽略', () => {
    const items = extractClothingItems(entries)
    const noImage = items.find((i) => i.name === 'NoImage')
    expect(noImage?.thumbnailPath).toBeUndefined()
    expect(items.some((i) => i.name === 'stray.png')).toBe(false)
  })
  it('空列表返回空', () => {
    expect(extractClothingItems([])).toEqual([])
  })
})
describe('parseVamMetadata（A7 / C-1）', () => {
  it('解析实测字段，uid 大小写与 uidKey 并存', () => {
    const meta = parseVamMetadata(
      JSON.stringify({
        itemType: 'ClothingFemale',
        uid: 'AWG:valent_crystal_xiehougen',
        displayName: '',
        creatorName: 'AWG',
        tags: '',
        isRealItem: 'true'
      })
    )
    expect(meta).not.toBeNull()
    expect(meta!.uid).toBe('AWG:valent_crystal_xiehougen')
    expect(meta!.uidKey).toBe('awg:valent_crystal_xiehougen')
    expect(meta!.gender).toBe('Female')
    expect(meta!.itemType).toBe('ClothingFemale')
    expect(meta!.displayName).toBe('')
    expect(meta!.tags).toBe('')
  })

  it('性别取自 itemType，不看路径（实测 105 个矛盾条目）', () => {
    const meta = parseVamMetadata(
      JSON.stringify({ itemType: 'ClothingFemale', uid: 'BooMoon:x' })
    )
    expect(meta!.gender).toBe('Female')
  })

  it('itemType 缺失时 gender 为 null，不猜', () => {
    const meta = parseVamMetadata(JSON.stringify({ uid: 'a:b' }))
    expect(meta!.gender).toBeNull()
    expect(meta!.itemType).toBeNull()
  })

  it('tags 是字符串不是数组', () => {
    const meta = parseVamMetadata(JSON.stringify({ uid: 'a:b', tags: '女仆,夏季' }))
    expect(meta!.tags).toBe('女仆,夏季')
  })

  it('缺 uid / 非法 JSON / 非对象 返回 null 而非抛错', () => {
    expect(parseVamMetadata('{}')).toBeNull()
    expect(parseVamMetadata('not json')).toBeNull()
    expect(parseVamMetadata('[]')).toBeNull()
    expect(parseVamMetadata(JSON.stringify({ uid: '   ' }))).toBeNull()
  })

  it('容忍 BOM 与 CRLF', () => {
    const meta = parseVamMetadata(`\uFEFF{"uid":"a:b","itemType":"ClothingMale"}`)
    expect(meta!.gender).toBe('Male')
  })
})

describe('listVamEntries / listVariantEntries（A7 / C-2）', () => {
  const realEntries = [
    { path: 'Custom/Clothing/Female/Acme/Dress/item.vam' },
    { path: 'Custom/Clothing/Female/Acme/Dress/tex.png' },
    { path: 'Custom/Clothing/Female/Acme/Dress/Red.vap' },
    { path: 'Custom/Clothing/Female/Acme/Dress/Blue.vap' },
    { path: 'Custom/Clothing/Female/Acme/Dress/sub/Nested.vap' },
    { path: 'Custom/Clothing/Male/Acme/Hat/hat.VAM' },
    { path: 'Custom/Atom/Person/Clothing/Preset.vap' },
    { path: 'meta.json' }
  ]

  it('只挑服饰目录下的 .vam（大小写不敏感），并给出物品目录', () => {
    const vams = listVamEntries(realEntries)
    expect(vams).toHaveLength(2)
    expect(vams[0]).toEqual({
      internalPath: 'Custom/Clothing/Female/Acme/Dress/item.vam',
      folder: 'Custom/Clothing/Female/Acme/Dress'
    })
    expect(vams[1].internalPath.endsWith('hat.VAM')).toBe(true)
  })

  it('按「<vam 主干>_<变体名>」归属，不把同目录其它衣服的变体算进来', () => {
    // 实测命名约定：Amine 80s Sporty Shorts.vam → Amine 80s Sporty Shorts_Black.vap
    const entries = [
      { path: 'Custom/Clothing/Female/Acme/Dress/item.vam' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item_Red.vap' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item_Red.jpg' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item_Blue.vap' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item_Blue.png' },
      // 同目录另一件衣服（目录里可有 69 份 .vam），它的变体不该挂到 item 上
      { path: 'Custom/Clothing/Female/Acme/Dress/other.vam' },
      { path: 'Custom/Clothing/Female/Acme/Dress/other_Green.vap' },
      { path: 'Custom/Clothing/Female/Acme/Dress/other_Green.jpg' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item.vap.bak' },
      // 目录外的预设
      { path: 'Custom/Atom/Person/Clothing/Preset.vap' }
    ]
    const variants = listVariantEntries(entries, 'Custom/Clothing/Female/Acme/Dress/item.vam')
    expect(variants.map((row) => row.name)).toEqual(['Blue', 'Red'])
    expect(variants.map((row) => row.thumbnailPath)).toEqual([
      'Custom/Clothing/Female/Acme/Dress/item_Blue.png',
      'Custom/Clothing/Female/Acme/Dress/item_Red.jpg'
    ])
    expect(variants.some((row) => row.internalPath.includes('Preset.vap'))).toBe(false)
  })

  it('无变体时返回空数组（目录外的 .vap 不算）', () => {
    expect(
      listVariantEntries(realEntries, 'Custom/Clothing/Female/Acme/Dress/item.vam')
    ).toEqual([])
  })

  it('变体按名称排序', () => {
    const entries = [
      { path: 'Custom/Clothing/Female/Acme/Dress/item.vam' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item_Zeta.vap' },
      { path: 'Custom/Clothing/Female/Acme/Dress/item_Alpha.vap' }
    ]
    expect(
      listVariantEntries(entries, 'Custom/Clothing/Female/Acme/Dress/item.vam').map(
        (row) => row.name
      )
    ).toEqual(['Alpha', 'Zeta'])
  })
})

describe('extractVamItems（A7 粒度修正）', () => {
  it('一个目录里多份 .vam 各自成条（实测最多 69 份）', () => {
    const entries = [
      { path: 'Custom/Clothing/Female/VL/SH/Shoe_Heel_25.vam' },
      { path: 'Custom/Clothing/Female/VL/SH/Shoe_Heel_25.jpg' },
      { path: 'Custom/Clothing/Female/VL/SH/Shoe_Sole_A.vam' },
      { path: 'Custom/Clothing/Female/VL/SH/Shoe_Sole_A.jpg' }
    ]
    const items = extractVamItems(entries)
    expect(items).toHaveLength(2)
    // 多件目录用文件名区分（目录名都一样，区分不开）
    expect(items.map((item) => item.name)).toEqual(['Shoe_Heel_25', 'Shoe_Sole_A'])
    // 缩略图按同名主干配对，不共用第一张
    expect(items[0].thumbnailPath).toBe('Custom/Clothing/Female/VL/SH/Shoe_Heel_25.jpg')
    expect(items[1].thumbnailPath).toBe('Custom/Clothing/Female/VL/SH/Shoe_Sole_A.jpg')
  })

  it('单件目录用目录名（作者给整件的命名更有信息量）', () => {
    const entries = [
      { path: 'Custom/Clothing/Female/Qing/女祭司/发簪.vam' },
      { path: 'Custom/Clothing/Female/Qing/女祭司/发簪.jpg' }
    ]
    const [item] = extractVamItems(entries)
    expect(item.name).toBe('女祭司')
    expect(item.vamPath).toBe('Custom/Clothing/Female/Qing/女祭司/发簪.vam')
    expect(item.thumbnailPath).toBe('Custom/Clothing/Female/Qing/女祭司/发簪.jpg')
  })

  it('没有同名图时回落目录内第一张', () => {
    const items = extractVamItems([
      { path: 'Custom/Clothing/Female/Acme/Thing/thing.vam' },
      { path: 'Custom/Clothing/Female/Acme/Thing/other.png' }
    ])
    expect(items[0].thumbnailPath).toBe('Custom/Clothing/Female/Acme/Thing/other.png')
  })

  it('没有 .vam 的目录不产生条目（由调用方回落目录粒度）', () => {
    expect(extractVamItems([{ path: 'Custom/Clothing/Female/A/T/tex.png' }])).toEqual([])
  })
})
