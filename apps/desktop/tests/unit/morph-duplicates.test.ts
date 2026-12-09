import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hashMorphVmb, scanMorphFingerprints } from '../../main/services/morph/duplicates'
import { closeVamIndex, configureVamIndex } from '../../main/services/vam-index'

/**
 * 变形重复检测（对齐 1.2.2 `MorphDuplicateService`）。
 *
 * - 指纹只读中央目录，不整包解压；
 * - 哈希只读单个 `.vmb` 条目并算 SHA-1；
 * - 坏包返回 `{ok:false}` / `null`，不抛错。
 */

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vamtidy-morphdup-'))
  tempDirs.push(dir)
  return dir
}

// ── 极简 ZIP（stored，与 thumbnail-compress 同一思路） ──

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function makeZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, entry.data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + entry.data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, end])
}

function sha1(data: Buffer): string {
  return createHash('sha1').update(data).digest('hex')
}

const FEMALE = Buffer.from('female morph body')
const MALE = Buffer.from('male morph body')

beforeAll(() => {
  configureVamIndex(tempDir())
})

afterAll(async () => {
  await closeVamIndex()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('scanMorphFingerprints', () => {
  it('只列 Morphs 下的 .vmb，key 为小写相对路径并带 crc/size', async () => {
    const dir = tempDir()
    const varPath = join(dir, 'Acme.Morphs.1.var')
    writeFileSync(
      varPath,
      makeZip([
        { name: 'Custom/Atom/Person/Morphs/female/Female_Body.vmb', data: FEMALE },
        { name: 'Custom/Atom/Person/Morphs/male/Male_Body.vmb', data: MALE },
        { name: 'Custom/Atom/Person/Morphs/female/labels.txt', data: Buffer.from('x') },
        { name: 'Saves/Scene.vmb', data: Buffer.from('outside') }
      ])
    )

    const scan = await scanMorphFingerprints(varPath)
    expect(scan.ok).toBe(true)
    expect(scan.morphs).toEqual([
      { key: 'female/female_body', crc: crc32(FEMALE), size: FEMALE.length },
      { key: 'male/male_body', crc: crc32(MALE), size: MALE.length }
    ])
  })

  it('坏包返回 ok=false 而不是抛错', async () => {
    const dir = tempDir()
    const varPath = join(dir, 'Broken.1.var')
    writeFileSync(varPath, 'not a zip')

    await expect(scanMorphFingerprints(varPath)).resolves.toEqual({ ok: false, morphs: [] })
  })
})

describe('hashMorphVmb', () => {
  it('按条目内容返回 SHA-1，同内容跨包一致、异内容不同', async () => {
    const dir = tempDir()
    const a = join(dir, 'Acme.A.1.var')
    const b = join(dir, 'Acme.B.1.var')
    const c = join(dir, 'Acme.C.1.var')
    writeFileSync(
      a,
      makeZip([{ name: 'Custom/Atom/Person/Morphs/female/Body.vmb', data: FEMALE }])
    )
    writeFileSync(
      b,
      makeZip([{ name: 'Custom/Atom/Person/Morphs/female/Body.vmb', data: FEMALE }])
    )
    writeFileSync(
      c,
      makeZip([{ name: 'Custom/Atom/Person/Morphs/female/Body.vmb', data: MALE }])
    )

    const first = await hashMorphVmb(a, 'female/body')
    const second = await hashMorphVmb(b, 'female/body')
    const third = await hashMorphVmb(c, 'female/body')

    expect(first).toBe(sha1(FEMALE))
    expect(second).toBe(first)
    expect(third).toBe(sha1(MALE))
    expect(third).not.toBe(first)
  })

  it('大小写与 .vmb 后缀归一化，缺失条目/坏包返回 null', async () => {
    const dir = tempDir()
    const varPath = join(dir, 'Acme.D.1.var')
    writeFileSync(
      varPath,
      makeZip([{ name: 'Custom/Atom/Person/Morphs/female/Body.vmb', data: FEMALE }])
    )

    expect(await hashMorphVmb(varPath, 'Female/Body.VMB')).toBe(sha1(FEMALE))
    expect(await hashMorphVmb(varPath, 'female/missing')).toBeNull()
    expect(await hashMorphVmb(varPath, '')).toBeNull()

    const broken = join(dir, 'Broken.1.var')
    writeFileSync(broken, 'not a zip')
    expect(await hashMorphVmb(broken, 'female/body')).toBeNull()
  })
})