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
    writeFileSync(
      join(dir, 'Dress.vam'),
      JSON.stringify({
        itemType: 'ClothingFemale',
        uid: 'Acme:DressA',
        displayName: 'Loose Dress',
        creatorName: 'Acme'
      })
    )
    writeFileSync(
      join(dir, 'Dress.prefs'),
      JSON.stringify({ replaceBuiltInTags: 'false', userTags: 'loose, summer' })
    )
    const result = await parseLooseClothing(root)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.userTags).toEqual(['loose', 'summer'])
    expect(result.items[0]?.replaceBuiltInTags).toBeUndefined()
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
