import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClothingIndexService } from '../../main/services/clothing'
import type {
  ManifestReaderPool,
  VarManifestCache
} from '../../main/services/vam-index/manifest-cache'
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
  'Custom/Clothing/Female/Acme/DressA/item.vaj',
  'Custom/Clothing/Male/Acme/JacketB/item.jpg',
  'Custom/Clothing/Male/Acme/JacketB/item.vaj'
]

describe('ClothingIndexService', () => {
  it('prepareIndex 只比对已入库 size+mtime，不读 ZIP', async () => {
    const { service } = setup({
      [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths),
      [PLAIN_VAR]: manifest(PLAIN_VAR, ['meta.json'])
    })
    const first = await service.prepareIndex([{ varPath: CLOTH_VAR }])
    expect(first.map((row) => row.varPath)).toEqual([CLOTH_VAR])

    await service.buildIndex(CLOTH_VAR)
    // 未知 size/mtime：索引已有 → 不重复列出
    expect(await service.prepareIndex([{ varPath: CLOTH_VAR }])).toEqual([])
    // size/mtime 变了 → 重新列出
    const changed = await service.prepareIndex([
      { varPath: CLOTH_VAR, fileSize: 999, fileMtimeMs: 999 }
    ])
    expect(changed.map((row) => row.varPath)).toEqual([CLOTH_VAR])
  })

  it('buildIndex 写入索引并把条目分页返回', async () => {
    const { service } = setup({
      [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths),
      [PLAIN_VAR]: manifest(PLAIN_VAR, ['meta.json'])
    })
    const items = await service.buildIndex(CLOTH_VAR)
    expect(items.map((i) => i.name)).toEqual(['DressA', 'JacketB'])
    expect(items[0].thumbnailPath).toContain('thumb.png')
    const meta = await service.getMeta()
    expect(meta.total).toBe(2)
    expect(meta.scannedVars).toBe(1)
  })

  it('scanBatch 汇总进度，单包失败不影响其余包，且只写盘一次', async () => {
    const broken = '/lib/AddonPackages/Acme.Broken.1.var'
    // 让 broken 包在 manifest 阶段就抛错（模拟坏包）
    const failing = {
      get: async (path: string) => {
        if (path === broken) throw new Error('Bad archive')
        return manifest(CLOTH_VAR, clothingPaths)
      }
    } as unknown as VarManifestCache
    const dir = mkdtempSync(join(tmpdir(), 'vamtidy-clothing-batch-'))
    const target = join(dir, 'clothing-index.json')
    const pool = {
      acquire: async () => ({
        read: async () => Buffer.alloc(4, 1),
        readText: async () => '{}',
        release: () => undefined
      }),
      release: () => undefined
    } as unknown as ManifestReaderPool
    const batchService = new ClothingIndexService({
      indexPath: target,
      manifestCache: failing,
      pool
    })
    const progress: number[] = []
    const result = await batchService.scanBatch(
      [CLOTH_VAR, broken],
      undefined,
      (row) => progress.push(row.done),
      3
    )
    expect(result.scanned).toBe(1)
    expect(result.failed.map((row) => row.path)).toEqual([broken])
    expect(progress).toEqual([1, 2])
    const raw = JSON.parse(readFileSync(target, 'utf8'))
    expect(Object.keys(raw.vars)).toEqual([CLOTH_VAR])
    // 只 persist 一次（逐包写盘会让 2 MB 索引被重写 N 遍）
    expect(batchService.persists).toBe(1)
  })

  it('读 .vam 后 uid/uidKey/gender 就绪，gender 以 itemType 为准（A7 / C-1）', async () => {
    const paths = [
      'Custom/Clothing/Male/Acme/DressA/item.vam',
      'Custom/Clothing/Male/Acme/DressA/tex.png',
      // 变体按「<vam 主干>_<变体名>」归属（实测命名约定）
      'Custom/Clothing/Male/Acme/DressA/item_Red.vap',
      'Custom/Clothing/Male/Acme/DressA/item_Blue.vap'
    ]
    const { service } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, paths) }, 4, {
      // 路径写的是 Male，itemType 说 Female —— 与实测的 105 个矛盾条目同形
      'Custom/Clothing/Male/Acme/DressA/item.vam': JSON.stringify({
        itemType: 'ClothingFemale',
        uid: 'Acme:DressA',
        displayName: '夏日连衣裙',
        creatorName: 'AcmeStudio',
        tags: ''
      })
    })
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
    const { service } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, paths) }, 4, {
      'Custom/Clothing/Female/Acme/DressA/broken.vam': '{ not json'
    })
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
    expect(raw.schemaVersion).toBe(3)

    // 重新实例化（模拟重启）后重建索引仍保留用户标签
    const reloaded = new ClothingIndexService({
      indexPath,
      manifestCache: {
        get: async () => manifest(CLOTH_VAR, clothingPaths)
      } as unknown as VarManifestCache,
      pool: {
        acquire: async () => ({ read: async () => Buffer.alloc(1), release: () => undefined }),
        release: () => undefined
      } as unknown as ManifestReaderPool
    })
    await reloaded.buildIndex(CLOTH_VAR)
    const page = await reloaded.getPage({})
    const dress = page.items.find((i) => i.name === 'DressA')
    expect(dress?.userTags).toEqual(['夏季', '连衣裙'])
  })

  it('P8：.prefs 标签在建索引时读入，保存后写回旁车并清空删除', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-clothing-prefs-'))
    const varPath = '/lib/AddonPackages/Acme.Prefs.1.var'
    const vamPath = 'Custom/Clothing/Female/Acme/DressA/Dress.vam'
    const prefsPath = join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA', 'Dress.prefs')
    mkdirSync(join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA'), { recursive: true })
    writeFileSync(
      prefsPath,
      JSON.stringify({ replaceBuiltInTags: 'true', userTags: '旧标签, 旧标签2' })
    )
    const { service } = setup(
      {
        [varPath]: manifest(varPath, [
          vamPath,
          'Custom/Clothing/Female/Acme/DressA/Dress.vaj',
          'Custom/Clothing/Female/Acme/DressA/Dress.jpg'
        ])
      },
      4,
      {
        [vamPath]: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:DressA',
          displayName: 'DressA',
          creatorName: 'Acme'
        })
      }
    )
    const [item] = await service.buildIndex(varPath, root)
    expect(item.userTags).toEqual(['旧标签', '旧标签2'])
    expect(item.replaceBuiltInTags).toBe(true)

    expect(
      await service.saveUserTags(root, varPath, item.internalPath, ['夏季', '夏季', '连衣裙'], true)
    ).toBe(true)
    expect(JSON.parse(readFileSync(prefsPath, 'utf8'))).toEqual({
      replaceBuiltInTags: 'true',
      userTags: '夏季,连衣裙'
    })
    const page = await service.getPage({ tag: '夏季' })
    expect(page.items[0]?.userTags).toEqual(['夏季', '连衣裙'])
    expect(page.items[0]?.replaceBuiltInTags).toBe(true)
    // 替换内置标签后，Female 这个内置分区不再命中筛选
    expect((await service.getPage({ tag: 'Female' })).total).toBe(0)

    expect(await service.saveUserTags(root, varPath, item.internalPath, [], false)).toBe(true)
    expect(existsSync(prefsPath)).toBe(false)
    expect((await service.getPage({})).items[0]?.userTags).toEqual([])
    expect((await service.getPage({ tag: 'Female' })).total).toBe(1)
  })

  it('P8：同目录两份 .vam 按 vamPath 精确写各自的 .prefs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-clothing-multivam-'))
    const varPath = '/lib/AddonPackages/Acme.Multi.1.var'
    const folder = 'Custom/Clothing/Female/Acme/Multi'
    const firstVam = `${folder}/A.vam`
    const secondVam = `${folder}/B.vam`
    const { service } = setup(
      { [varPath]: manifest(varPath, [firstVam, secondVam, `${folder}/shared.vaj`]) },
      4,
      {
        [firstVam]: JSON.stringify({ itemType: 'ClothingFemale', uid: 'Acme:A' }),
        [secondVam]: JSON.stringify({ itemType: 'ClothingFemale', uid: 'Acme:B' })
      }
    )
    const items = await service.buildIndex(varPath, root)
    const second = items.find((item) => item.vamPath === secondVam)
    expect(second).toBeTruthy()
    expect(await service.saveUserTags(root, varPath, second!.vamPath!, ['B'], true)).toBe(true)
    const prefsDir = join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'Multi')
    expect(existsSync(join(prefsDir, 'A.prefs'))).toBe(false)
    expect(JSON.parse(readFileSync(join(prefsDir, 'B.prefs'), 'utf8'))).toEqual({
      replaceBuiltInTags: 'true',
      userTags: 'B'
    })
  })

  it('P8：越界 .vam 路径不会写出库根', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-clothing-escape-'))
    const varPath = '/lib/AddonPackages/Acme.Escape.1.var'
    const vamPath = 'Custom/Clothing/../../evil.vam'
    const { service } = setup(
      { [varPath]: manifest(varPath, [vamPath, 'Custom/Clothing/Female/Acme/DressA/Dress.vaj']) },
      4,
      { [vamPath]: JSON.stringify({ itemType: 'ClothingFemale', uid: 'Acme:Escape' }) }
    )
    const [item] = await service.buildIndex(varPath, root)
    expect(await service.saveUserTags(root, varPath, item.internalPath, ['x'], true)).toBe(false)
    expect(existsSync(join(root, 'evil.prefs'))).toBe(false)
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
      [second]: manifest(second, [
        'Custom/Clothing/Male/Acme/HatC/item.jpg',
        'Custom/Clothing/Male/Acme/HatC/item.vaj'
      ]),
      [third]: manifest(third, [
        'Custom/Clothing/Female/Acme/SkirtD/thumb.png',
        'Custom/Clothing/Female/Acme/SkirtD/item.vaj'
      ])
    })

    await service.buildIndex([CLOTH_VAR, second, third])

    const meta = await service.getMeta()
    expect(meta.scannedVars).toBe(3)
    expect(meta.total).toBe(4)
    const raw = JSON.parse(readFileSync(indexPath, 'utf8'))
    expect(Object.keys(raw.vars)).toHaveLength(3)
  })

  it('schema 1 → 3 迁移保留用户标签，并强制重建', async () => {
    const { service, indexPath } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths) })
    writeFileSync(
      indexPath,
      JSON.stringify({
        schemaVersion: 1,
        vars: {
          [CLOTH_VAR]: {
            fileSize: 100,
            fileMtimeMs: 1000,
            scannedAt: 1,
            items: [
              {
                varPath: CLOTH_VAR,
                internalPath: 'Custom/Clothing/Female/Acme/DressA',
                category: 'Clothing',
                name: 'DressA',
                creator: 'Acme',
                gender: 'Female',
                builtinTags: ['Female'],
                userTags: ['old-tag']
              }
            ]
          }
        }
      })
    )
    const page = await service.getPage({})
    expect(page.items[0]?.userTags).toEqual(['old-tag'])
    await service.buildIndex(CLOTH_VAR)
    const rebuilt = await service.getPage({ keyword: 'DressA' })
    expect(rebuilt.items[0]?.userTags).toEqual(['old-tag'])
    expect(rebuilt.items[0]?.sizeBytes).toBeGreaterThan(0)
  })

  it('C-2：变体浏览返回逐变体缩略图，缺图时给物品缩略图回退', async () => {
    const variantVar = '/lib/AddonPackages/Acme.Variants.1.var'
    const { service } = setup(
      {
        [variantVar]: manifest(variantVar, [
          'Custom/Clothing/Female/Acme/Dress/Dress.vam',
          'Custom/Clothing/Female/Acme/Dress/Dress.vaj',
          'Custom/Clothing/Female/Acme/Dress/Dress.jpg',
          'Custom/Clothing/Female/Acme/Dress/Dress_Red.vap',
          'Custom/Clothing/Female/Acme/Dress/Dress_Red.jpg',
          'Custom/Clothing/Female/Acme/Dress/Dress_Blue.vap'
        ])
      },
      4,
      {
        'Custom/Clothing/Female/Acme/Dress/Dress.vam': JSON.stringify({
          uid: 'Acme:Dress',
          itemType: 'ClothingFemale',
          displayName: 'Dress'
        })
      }
    )
    await service.buildIndex(variantVar)
    const result = await service.getVariants({ page: 1, pageSize: 10 })
    expect(result.total).toBe(2)
    expect(result.variants.find((variant) => variant.name === 'Red')).toMatchObject({
      thumbnailPath: 'Custom/Clothing/Female/Acme/Dress/Dress_Red.jpg',
      itemName: 'Dress',
      fallbackThumbnailPath: 'Custom/Clothing/Female/Acme/Dress/Dress.jpg'
    })
    expect(
      result.variants.find((variant) => variant.name === 'Blue')?.thumbnailPath
    ).toBeUndefined()
    const paged = await service.getVariants({ page: 2, pageSize: 1 })
    expect(paged.variants).toHaveLength(1)
  })

  it('C-6：无 .vam/.vaj 的目录标记 textureOnly，默认不计入服饰总数', async () => {
    const textureOnlyVar = '/lib/AddonPackages/Acme.Texture.1.var'
    const { service } = setup({
      [textureOnlyVar]: manifest(textureOnlyVar, [
        'Custom/Clothing/Female/Acme/DressA/tex.png',
        'Custom/Clothing/Female/Acme/DressA/thumb.png'
      ])
    })
    const [texture] = await service.buildIndex(textureOnlyVar)
    expect(texture?.textureOnly).toBe(true)
    expect(await service.getPage({})).toMatchObject({ total: 0 })
    expect(await service.getPage({ textureOnly: true })).toMatchObject({
      total: 1,
      items: [{ textureOnly: true }]
    })
    expect(await service.getMeta()).toMatchObject({ total: 0, textureCount: 1 })
  })

  it('C-6：混合包同时保留 .vam 条目与无 .vam 的贴图覆盖目录', async () => {
    const mixed = '/lib/AddonPackages/Acme.Mixed.1.var'
    const { service } = setup(
      {
        [mixed]: manifest(mixed, [
          'Custom/Clothing/Female/Acme/Real/Dress.vam',
          'Custom/Clothing/Female/Acme/Real/Dress.vaj',
          'Custom/Clothing/Female/Acme/Override/tex.png'
        ])
      },
      4,
      {
        'Custom/Clothing/Female/Acme/Real/Dress.vam': JSON.stringify({
          uid: 'Acme:Real',
          itemType: 'ClothingFemale'
        })
      }
    )
    const items = await service.buildIndex(mixed)
    expect(items.find((item) => item.uid === 'Acme:Real')?.textureOnly).toBeFalsy()
    expect(items.find((item) => item.internalPath.endsWith('/Override'))).toMatchObject({
      textureOnly: true
    })
    expect((await service.getPage({})).total).toBe(1)
    expect((await service.getPage({ textureOnly: true })).total).toBe(1)
  })

  it('C-5：单件目录的大小按中央目录累加，非单件只算主干文件', async () => {
    const singleVar = '/lib/AddonPackages/Acme.Single.1.var'
    const multiVar = '/lib/AddonPackages/Acme.Multi.1.var'
    const withSize = (filePath: string, rows: [string, number][]): VarManifest => ({
      ...manifest(
        filePath,
        rows.map(([path]) => path)
      ),
      entries: rows.map(([path, size]) => ({ path, size, crc: 0 }))
    })
    const { service } = setup(
      {
        [singleVar]: withSize(singleVar, [
          ['Custom/Clothing/Female/Acme/DressA/A.vam', 10],
          ['Custom/Clothing/Female/Acme/DressA/A.vab', 100],
          ['Custom/Clothing/Female/Acme/DressA/texture/t.png', 20]
        ]),
        [multiVar]: withSize(multiVar, [
          ['Custom/Clothing/Female/Acme/Shoes/A.vam', 10],
          ['Custom/Clothing/Female/Acme/Shoes/A.vab', 100],
          ['Custom/Clothing/Female/Acme/Shoes/B.vam', 10],
          ['Custom/Clothing/Female/Acme/Shoes/B.vab', 200],
          ['Custom/Clothing/Female/Acme/Shoes/shared.png', 300]
        ])
      },
      4,
      {
        'Custom/Clothing/Female/Acme/DressA/A.vam': JSON.stringify({
          uid: 'Acme:A',
          itemType: 'ClothingFemale'
        }),
        'Custom/Clothing/Female/Acme/Shoes/A.vam': JSON.stringify({
          uid: 'Acme:ShoeA',
          itemType: 'ClothingFemale'
        }),
        'Custom/Clothing/Female/Acme/Shoes/B.vam': JSON.stringify({
          uid: 'Acme:ShoeB',
          itemType: 'ClothingFemale'
        })
      }
    )
    const items = await service.buildIndex([singleVar, multiVar])
    expect(items.find((item) => item.uid === 'Acme:A')?.sizeBytes).toBe(130)
    expect(items.find((item) => item.uid === 'Acme:ShoeA')?.sizeBytes).toBe(110)
    expect(items.find((item) => item.uid === 'Acme:ShoeB')?.sizeBytes).toBe(210)
  })

  it('§4.2：分页返回当前页 VAR 的构成摘要（件数/变体/材质/体积）', async () => {
    const paths = [
      'Custom/Clothing/Female/Acme/DressA/item.vam',
      'Custom/Clothing/Female/Acme/DressA/item_Red.vap',
      'Custom/Clothing/Female/Acme/DressA/item_Blue.vap',
      'Custom/Clothing/Female/Acme/DressA/tex.png',
      // 纯贴图覆盖目录（无 .vam/.vaj）——计入材质包，不计入服饰
      'Custom/Clothing/Female/Acme/Overlay/tex.png',
      // 另一件服饰，用于验证「同一包内多件」时汇总仍按包
      'Custom/Clothing/Female/Acme/JacketB/item.vam'
    ]
    const { service } = setup({ [CLOTH_VAR]: manifest(CLOTH_VAR, paths) }, 4, {
      'Custom/Clothing/Female/Acme/DressA/item.vam': JSON.stringify({
        uid: 'Acme:DressA',
        itemType: 'ClothingFemale'
      }),
      'Custom/Clothing/Female/Acme/JacketB/item.vam': JSON.stringify({
        uid: 'Acme:JacketB',
        itemType: 'ClothingFemale'
      })
    })
    await service.buildIndex(CLOTH_VAR)
    const page = await service.getPage({})
    const summary = page.varSummaries?.[CLOTH_VAR]
    expect(summary).toBeTruthy()
    expect(summary!.clothing).toBe(2)
    expect(summary!.variants).toBe(2)
    expect(summary!.textures).toBe(1)
    expect(summary!.sizeBytes).toBeGreaterThan(0)
  })

  it('§4.2：摘要只覆盖当前页出现的包，不遍历整库', async () => {
    const otherVar = '/lib/AddonPackages/Acme.Other.1.var'
    const { service } = setup({
      [CLOTH_VAR]: manifest(CLOTH_VAR, clothingPaths),
      [otherVar]: manifest(otherVar, ['Custom/Clothing/Male/Acme/JacketB/item.vaj'])
    })
    await service.buildIndex([CLOTH_VAR, otherVar])
    const page = await service.getPage({ page: 1, pageSize: 1 })
    const keys = Object.keys(page.varSummaries ?? {})
    expect(keys).toHaveLength(1)
    expect(keys[0]).toBe(page.items[0]!.varPath)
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
