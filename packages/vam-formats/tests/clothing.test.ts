import { describe, expect, it } from 'vitest'
import { extractClothingItems, hasClothing, isClothingPath } from '../src/clothing'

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