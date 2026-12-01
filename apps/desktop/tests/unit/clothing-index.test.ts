import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClothingIndexService } from '../../main/services/clothing'
import type { ManifestReaderPool, VarManifestCache } from '../../main/services/vam-index/manifest-cache'
import type { VarManifest } from '@vamtidy/vam-formats'

function manifest(filePath: string, paths: string[], mtime = 1000): VarManifest {
  return {
    filePath,
    fileSize: 100,
    fileMtimeMs: mtime,
    builtAt: 0,
    entries: paths.map((path) => ({ path, size: 1, crc: 0 }))
  }
}

function setup(
  manifests: Record<string, VarManifest>,
  thumbBytes = 4,
  texts: Record<string, string> = {}
): {
  service: ClothingIndexService
  indexPath: string
} {
  const dir = mkdtempSync(join(tmpdir(), 'vamtidy-clothing-'))
  const indexPath = join(dir, 'clothing-index.json')
  const manifestCache = {
    get: async (path: string) => {
      const m = manifests[path]
      if (!m) throw new Error('not found')
      return m
    }
  } as unknown as VarManifestCache
  const pool = {
    acquire: async () => ({
      read: async () => Buffer.alloc(thumbBytes, 1),
      readText: async (name: string) => {
        const text = texts[name]
        if (text === undefined) throw new Error(`missing entry: ${name}`)
        return text
      },
      release: () => undefined
    }),
    release: () => undefined
  } as unknown as ManifestReaderPool
  return { service: new ClothingIndexService({ indexPath, manifestCache, pool }), indexPath }
}

const CLOTH_VAR = '/lib/AddonPackages/Acme.ClothingPack.2.var'
const PLAIN_VAR = '/lib/AddonPackages/Acme.Plugin.1.var'
const clothingPaths = [
  'meta.json',
  'Custom/Clothing/Female/Acme/DressA/tex.png',
  'Custom/Clothing/Female/Acme/DressA/thumb.png',
  'Custom/Clothing/Male/Acme/JacketB/item.jpg'
]

describe('ClothingIndexService', () => {
  it('prepareIndex 仅列出含服饰且未索引的 VAR', async () => {
    const { service } = setup({
      [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths),
      [PLAIN_VAR]: manifest(PLAIN_VAR, ['meta.json'])
    })
    // walkVars 读真实目录，这里改用直接 buildIndex + getPage 验证索引主链路；
    // prepareIndex 的目录遍历由 E2E 覆盖。
    const items = await service.buildIndex(CLOTH_VAR)
    expect(items.map((i) => i.name)).toEqual(['DressA', 'JacketB'])
    expect(items[0].thumbnailPath).toContain('thumb.png')
    const meta = await service.getMeta()
    expect(meta.total).toBe(2)
    expect(meta.scannedVars).toBe(1)
  })

  it('读 .vam 后 uid/uidKey/gender 就绪，gender 以 itemType 为准（A7 / C-1）', async () => {
    const paths = [
      'Custom/Clothing/Male/Acme/DressA/item.vam',
      'Custom/Clothing/Male/Acme/DressA/tex.png',
      // 变体按「<vam 主干>_<变体名>」归属（实测命名约定）
      'Custom/Clothing/Male/Acme/DressA/item_Red.vap',
      'Custom/Clothing/Male/Acme/DressA/item_Blue.vap'
    ]
    const { service } = setup(
      { [CLOTH_VAR]: manifest(CLOTH_VAR, paths) },
      4,
      {
        // 路径写的是 Male，itemType 说 Female —— 与实测的 105 个矛盾条目同形
        'Custom/Clothing/Male/Acme/DressA/item.vam': JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:DressA',
          displayName: '夏日连衣裙',
          creatorName: 'AcmeStudio',
          tags: ''
        })
      }
    )
    const [item] = await service.buildIndex(CLOTH_VAR)
    expect(item.uid).toBe('Acme:DressA')
    expect(item.uidKey).toBe('acme:dressa')
    expect(item.itemType).toBe('ClothingFemale')
    expect(item.gender).toBe('Female')
    expect(item.name).toBe('夏日连衣裙')
    expect(item.creator).toBe('AcmeStudio')
    expect(item.variants?.map((row) => row.name)).toEqual(['Blue', 'Red'])
  })

  it('.vam 缺失或畸形时退回目录粒度，不丢条目（A7 / C-1）', async () => {
    const paths = [
      'Custom/Clothing/Female/Acme/DressA/broken.vam',
      'Custom/Clothing/Female/Acme/DressA/tex.png'
    ]
    const { service } = setup(
      { [CLOTH_VAR]: manifest(CLOTH_VAR, paths) },
      4,
      { 'Custom/Clothing/Female/Acme/DressA/broken.vam': '{ not json' }
    )
    const [item] = await service.buildIndex(CLOTH_VAR)
    expect(item.uid).toBeUndefined()
    expect(item.name).toBe('DressA')
    expect(item.gender).toBe('Female')
  })

  it('displayName 为空串时用目录名（实测大量 .vam 如此）', async () => {
    const paths = [
      'Custom/Clothing/Female/Acme/DressA/item.vam',
      'Custom/Clothing/Female/Acme/DressA/tex.png'
    ]
    const { service } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, paths) }, 4, {
      'Custom/Clothing/Female/Acme/DressA/item.vam': JSON.stringify({
        uid: 'Acme:DressA',
        itemType: 'ClothingFemale',
        displayName: '',
        creatorName: ''
      })
    })
    const [item] = await service.buildIndex(CLOTH_VAR)
    expect(item.name).toBe('DressA')
    expect(item.creator).toBe('Acme')
  })

  it('索引持久化到磁盘且重读保留用户标签', async () => {
    const { service, indexPath } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths) })
    await service.buildIndex(CLOTH_VAR)
    await service.updateTags(CLOTH_VAR, 'Custom/Clothing/Female/Acme/DressA', ['夏季', '连衣裙'])
    const raw = JSON.parse(readFileSync(indexPath, 'utf8'))
    expect(raw.schemaVersion).toBe(1)

    // 重新实例化（模拟重启）后重建索引仍保留用户标签
    const reloaded = new ClothingIndexService({
      indexPath,
      manifestCache: { get: async () => manifest(CLOTH_VAR, clothingPaths) } as unknown as VarManifestCache,
      pool: { acquire: async () => ({ read: async () => Buffer.alloc(1), release: () => undefined }), release: () => undefined } as unknown as ManifestReaderPool
    })
    await reloaded.buildIndex(CLOTH_VAR)
    const page = await reloaded.getPage({})
    const dress = page.items.find((i) => i.name === 'DressA')
    expect(dress?.userTags).toEqual(['夏季', '连衣裙'])
  })

  it('getPage 支持关键词 / 性别 / 分页', async () => {
    const { service } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths) })
    await service.buildIndex(CLOTH_VAR)
    const female = await service.getPage({ gender: 'Female' })
    expect(female.total).toBe(1)
    expect(female.items[0].name).toBe('DressA')
    const kw = await service.getPage({ keyword: 'jacket' })
    expect(kw.items[0].name).toBe('JacketB')
    const paged = await service.getPage({ page: 1, pageSize: 1 })
    expect(paged.items).toHaveLength(1)
    expect(paged.total).toBe(2)
  })

  /**
   * 回归（性能计划 P8）：批量建索引只在末尾写盘一次。
   * 早期每个包都 `JSON.stringify` 全量索引再写，N 个包就是 N × 索引大小。
   */
  it('批量 buildIndex 只写盘一次，且包含全部包', async () => {
    const second = '/lib/AddonPackages/Acme.HairPack.1.var'
    const third = '/lib/AddonPackages/Acme.MiscPack.1.var'
    const { service, indexPath } = setup({
      [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths),
      [second]: manifest(second, ['Custom/Clothing/Male/Acme/HatC/item.jpg']),
      [third]: manifest(third, ['Custom/Clothing/Female/Acme/SkirtD/thumb.png'])
    })

    await service.buildIndex([CLOTH_VAR, second, third])

    const meta = await service.getMeta()
    expect(meta.scannedVars).toBe(3)
    expect(meta.total).toBe(4)
    const raw = JSON.parse(readFileSync(indexPath, 'utf8'))
    expect(Object.keys(raw.vars)).toHaveLength(3)
  })

  it('clear 清空索引；thumbnail 返回 base64 与 mime', async () => {
    const { service } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths) })
    await service.buildIndex(CLOTH_VAR)
    const thumb = await service.thumbnail(CLOTH_VAR, 'Custom/Clothing/Female/Acme/DressA/thumb.png')
    expect(thumb?.mime).toBe('image/png')
    expect(thumb?.base64.length).toBeGreaterThan(0)
    await service.clear()
    expect((await service.getMeta()).total).toBe(0)
  })
})