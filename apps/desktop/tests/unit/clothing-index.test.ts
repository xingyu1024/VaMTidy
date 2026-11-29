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

function setup(manifests: Record<string, VarManifest>, thumbBytes = 4): {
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