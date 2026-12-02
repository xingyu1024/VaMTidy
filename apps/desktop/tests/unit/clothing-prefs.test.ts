import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseLooseClothing } from '../../main/services/clothing/custom'
import {
  normalizeUserTags,
  readClothingPrefs,
  resolveClothingPrefsPath,
  writeClothingPrefs
} from '../../main/services/clothing/prefs'

const VAM = 'Custom/Clothing/Female/Acme/DressA/Dress.vam'

describe('服饰 .prefs 旁车', () => {
  it('只接受 Custom/Clothing 下的相对 .vam 路径', () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-prefs-path-'))
    expect(resolveClothingPrefsPath(root, VAM)).toBe(
      resolve(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA', 'Dress.prefs')
    )
    expect(resolveClothingPrefsPath(root, 'Custom\\Clothing\\Female\\Acme\\DressA\\Dress.vam')).toBe(
      resolve(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA', 'Dress.prefs')
    )
    expect(resolveClothingPrefsPath(root, '/Custom/Clothing/Female/A.vam')).toBeNull()
    expect(resolveClothingPrefsPath(root, 'C:\\VAM\\Custom\\Clothing\\A.vam')).toBeNull()
    expect(resolveClothingPrefsPath(root, 'Custom/Clothing/../../evil.vam')).toBeNull()
    expect(resolveClothingPrefsPath(root, 'Custom/Clothing/A.vaj')).toBeNull()
    expect(resolveClothingPrefsPath(root, 'Other/Clothing/A.vam')).toBeNull()
    expect(resolveClothingPrefsPath('', VAM)).toBeNull()
  })

  it('读写原版 JSON 字段：userTags 逗号串、replaceBuiltInTags 字符串', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-prefs-io-'))
    const prefsPath = resolve(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA', 'Dress.prefs')
    expect(await readClothingPrefs(root, VAM)).toEqual({
      userTags: [],
      replaceBuiltInTags: false,
      found: false
    })

    expect(await writeClothingPrefs(root, VAM, [' 夏季 ', '夏季', '连衣裙'], true)).toBe(prefsPath)
    expect(JSON.parse(readFileSync(prefsPath, 'utf8'))).toEqual({
      replaceBuiltInTags: 'true',
      userTags: '夏季,连衣裙'
    })
    expect(await readClothingPrefs(root, VAM)).toEqual({
      userTags: ['夏季', '连衣裙'],
      replaceBuiltInTags: true,
      found: true
    })

    await writeClothingPrefs(root, VAM, ['new'], false)
    expect(await readClothingPrefs(root, VAM)).toMatchObject({ replaceBuiltInTags: false })
    expect(JSON.parse(readFileSync(prefsPath, 'utf8'))).toEqual({
      replaceBuiltInTags: 'false',
      userTags: 'new'
    })

    await writeClothingPrefs(root, VAM, [], false)
    expect(existsSync(prefsPath)).toBe(false)
  })

  it('散装服饰扫描也读取同名 .prefs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-prefs-loose-'))
    const dir = join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA')
    mkdirSync(dir, { recursive: true })
    const vamBody = JSON.stringify({
      itemType: 'ClothingFemale',
      uid: 'Acme:DressA',
      displayName: 'Loose Dress',
      creatorName: 'Acme'
    })
    writeFileSync(join(dir, 'Dress.vam'), vamBody)
    writeFileSync(
      join(dir, 'Dress.prefs'),
      JSON.stringify({ replaceBuiltInTags: 'false', userTags: 'loose, summer' })
    )
    const result = await parseLooseClothing(root)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.userTags).toEqual(['loose', 'summer'])
    expect(result.items[0]?.replaceBuiltInTags).toBeUndefined()
  })

  it('散装盘点：source=custom、体积实测、缩略图按 .vam 同名主干配对', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-loose-scan-'))
    const dir = join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA')
    mkdirSync(dir, { recursive: true })
    const vamBody = JSON.stringify({
      itemType: 'ClothingFemale',
      uid: 'Acme:DressA',
      displayName: 'Loose Dress',
      creatorName: 'Acme'
    })
    writeFileSync(join(dir, 'Dress.vam'), vamBody)
    // 与 .vam 同名主干的图优先；目录里另有一张更早的图，不能被选走
    writeFileSync(join(dir, 'aaa_first.png'), 'png')
    writeFileSync(join(dir, 'Dress.jpg'), 'jpeg-bytes')
    writeFileSync(join(dir, 'Dress_Red.vap'), '{}')
    writeFileSync(join(dir, 'tex.png'), 'x'.repeat(64))

    const result = await parseLooseClothing(root)
    expect(result.invalid).toBe(0)
    expect(result.items).toHaveLength(1)
    const item = result.items[0]!
    expect(item.source).toBe('custom')
    expect(item.thumbnailPath).toBe('Custom/Clothing/Female/Acme/DressA/Dress.jpg')
    // 体积是目录内全部文件之和（散装没有 ZIP 中央目录可查），含 .vam 本身
    const expected =
      Buffer.byteLength(vamBody) +
      Buffer.byteLength('jpeg-bytes') +
      Buffer.byteLength('png') +
      Buffer.byteLength('{}') +
      64
    expect(item.sizeBytes).toBe(expected)
    expect(item.variants?.map((v) => v.name)).toEqual(['Dress_Red'])
  })

  it('散装盘点：畸形 .vam 计入 invalid，不当成 0 件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-loose-invalid-'))
    const dir = join(root, 'Custom', 'Clothing', 'Male', 'Acme', 'Broken')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'Broken.vam'), '{ not json')
    const result = await parseLooseClothing(root)
    expect(result.items).toHaveLength(0)
    expect(result.invalid).toBe(1)
  })

  it('损坏文件视为未找到；标签去重且保序', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vamtidy-prefs-bad-'))
    const prefsPath = resolve(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA', 'Dress.prefs')
    mkdirSync(join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA'), { recursive: true })
    writeFileSync(prefsPath, '{ bad json')
    expect((await readClothingPrefs(root, VAM)).found).toBe(false)
    expect(normalizeUserTags([' a ', 'b', 'a', '', 1])).toEqual(['a', 'b'])
  })
})
