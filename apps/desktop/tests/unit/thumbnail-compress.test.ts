import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomFillSync } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import {
  compressThumbnail,
  detectImageMime,
  pickThumbnailEntry
} from '../../main/services/thumbnails'
import { readVarThumbnail } from '../../main/services/thumbnails/var-thumbnail'
import { closeVamIndex, configureVamIndex } from '../../main/services/vam-index'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vamtidy-thumb-'))
  tempDirs.push(dir)
  return dir
}

// ── 极简 PNG 编码（测试用；与 scripts/generate-icon.mjs 同一思路） ──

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

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** 生成 RGBA PNG；`noise=false` 时是纯色图（体积很小）。 */
function makePng(width: number, height: number, noise: boolean): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  const pixels = noise ? randomFillSync(Buffer.alloc(width * height * 4)) : null
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 4
      const p = (y * width + x) * 4
      raw[i] = pixels ? pixels[p] : 0x60
      raw[i + 1] = pixels ? pixels[p + 1] : 0x90
      raw[i + 2] = pixels ? pixels[p + 2] : 0xc0
      raw[i + 3] = 0xff
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// ── 极简 ZIP（stored）──── 校验 readVarThumbnail 的真实包读取链路 ──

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

describe('pickThumbnailEntry', () => {
  const entries = [
    { path: 'Custom/Clothing/Eyes/eyes.png', size: 10 },
    { path: 'Saves/scene/preview.jpg', size: 10 },
    { path: 'Acme.Scene.1.jpg', size: 10 },
    { path: 'thumbnail.png', size: 10 }
  ]

  it('优先级：根目录 thumbnail > 同名图 > Saves/scene > 根目录图 > 非贴图', () => {
    expect(pickThumbnailEntry(entries, 'Acme.Scene.1')?.path).toBe('thumbnail.png')
    expect(
      pickThumbnailEntry(
        [
          { path: 'Saves/scene/preview.jpg', size: 10 },
          { path: 'Acme.Scene.1.jpg', size: 10 }
        ],
        'Acme.Scene.1'
      )?.path
    ).toBe('Acme.Scene.1.jpg')
    expect(
      pickThumbnailEntry(
        [
          { path: 'root.png', size: 10 },
          { path: 'Saves/scene/preview.jpg', size: 10 }
        ],
        'Acme.Scene.1'
      )?.path
    ).toBe('Saves/scene/preview.jpg')
    expect(
      pickThumbnailEntry(
        [
          { path: 'root.png', size: 10 },
          { path: 'Custom/eyes.png', size: 10 }
        ],
        'Acme.Scene.1'
      )?.path
    ).toBe('root.png')
  })

  it('贴图关键词排最后；没有图返回 null', () => {
    expect(
      pickThumbnailEntry(
        [
          { path: 'Custom/diffuse.png', size: 10 },
          { path: 'Custom/preview.png', size: 10 }
        ],
        'Acme.Scene.1'
      )?.path
    ).toBe('Custom/preview.png')
    expect(pickThumbnailEntry([{ path: 'meta.json', size: 1 }], 'x')).toBeNull()
  })
})

describe('detectImageMime / compressThumbnail', () => {
  it('识别 PNG / JPEG，未知返回 null', () => {
    expect(detectImageMime(makePng(2, 2, false))).toBe('image/png')
    expect(detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(detectImageMime(Buffer.from('not an image'))).toBeNull()
  })

  it('PNG 解码 → 256px 长边 → WebP', async () => {
    const result = await compressThumbnail(makePng(320, 200, false), 'png')
    expect(result?.mime).toBe('image/webp')
    expect(result?.width).toBe(256)
    expect(result?.height).toBe(160)
    const bytes = Buffer.from(result?.base64 ?? '', 'base64')
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
  })

  it('小于 256px 的图不放大', async () => {
    const result = await compressThumbnail(makePng(64, 32, false), 'png')
    expect(result?.width).toBe(64)
    expect(result?.height).toBe(32)
  })

  it('坏图返回 null，不抛错', async () => {
    await expect(compressThumbnail(Buffer.from('broken'), 'png')).resolves.toBeNull()
  })
})

describe('readVarThumbnail（真实 ZIP）', () => {
  let root = ''

  beforeAll(() => {
    root = tempDir()
    configureVamIndex(root)
  })

  afterAll(async () => {
    await closeVamIndex()
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('按封面优先级选图：根目录 thumbnail 胜过贴图', async () => {
    const dir = tempDir()
    const varPath = join(dir, 'Acme.Scene.1.var')
    writeFileSync(
      varPath,
      makeZip([
        { name: 'Custom/Clothing/Eyes/eyes.png', data: makePng(8, 8, false) },
        { name: 'thumbnail.png', data: makePng(16, 8, false) }
      ])
    )
    const result = await readVarThumbnail(varPath)
    expect(result?.mime).toBe('image/png')
    expect(result?.base64).toBe(makePng(16, 8, false).toString('base64'))
  })

  it('超大图压成 WebP，体积明显小于原图', async () => {
    const dir = tempDir()
    const varPath = join(dir, 'Acme.Scene.2.var')
    const source = makePng(512, 512, true)
    expect(source.byteLength).toBeGreaterThan(512 * 1024)
    writeFileSync(varPath, makeZip([{ name: 'Saves/scene/preview.png', data: source }]))

    const result = await readVarThumbnail(varPath)
    expect(result?.mime).toBe('image/webp')
    expect(result?.width).toBe(256)
    expect(result?.height).toBe(256)
    expect(result?.base64.length).toBeLessThan(source.toString('base64').length)
  })

  it('没有图片返回 null', async () => {
    const dir = tempDir()
    const varPath = join(dir, 'Acme.Empty.1.var')
    writeFileSync(varPath, makeZip([{ name: 'meta.json', data: Buffer.from('{}') }]))
    await expect(readVarThumbnail(varPath)).resolves.toBeNull()
  })
})
