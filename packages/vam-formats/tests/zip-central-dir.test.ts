import { describe, expect, it } from 'vitest'
import { findEndOfCentralDirectory, parseZipCentralDirectory } from '../src/zip/central-dir'

function centralEntry(
  name: string,
  size: number,
  crc: number,
  offset: number,
  isDirectory = false
): Buffer {
  const nameBytes = Buffer.from(isDirectory ? `${name}/` : name, 'utf8')
  const extra = Buffer.from([1, 2, 3, 4])
  const comment = Buffer.from('entry')
  const record = Buffer.alloc(46 + nameBytes.length + extra.length + comment.length)
  record.writeUInt32LE(0x02014b50, 0)
  record.writeUInt32LE(crc, 16)
  record.writeUInt32LE(size, 20)
  record.writeUInt32LE(size, 24)
  record.writeUInt16LE(nameBytes.length, 28)
  record.writeUInt16LE(extra.length, 30)
  record.writeUInt16LE(comment.length, 32)
  record.writeUInt32LE(offset, 42)
  nameBytes.copy(record, 46)
  extra.copy(record, 46 + nameBytes.length)
  comment.copy(record, 46 + nameBytes.length + extra.length)
  return record
}

function endRecord(entryCount: number, centralSize: number, comment: Buffer): Buffer {
  const record = Buffer.alloc(22 + comment.length)
  record.writeUInt32LE(0x06054b50, 0)
  record.writeUInt16LE(entryCount, 8)
  record.writeUInt16LE(entryCount, 10)
  record.writeUInt32LE(centralSize, 12)
  record.writeUInt32LE(0, 16)
  record.writeUInt16LE(comment.length, 20)
  comment.copy(record, 22)
  return record
}

describe('ZIP 中央目录', () => {
  it('解析名称、大小、CRC、目录标记和本地偏移', () => {
    const central = Buffer.concat([
      centralEntry('Custom/Atom', 128, 0x12345678, 40),
      centralEntry('Custom', 0, 0, 0, true)
    ])
    const entries = parseZipCentralDirectory(central, 2)

    expect(entries).toEqual([
      {
        name: 'Custom/Atom',
        compressedSize: 128,
        size: 128,
        crc: 0x12345678,
        offset: 40,
        isDir: false
      },
      {
        name: 'Custom/',
        compressedSize: 0,
        size: 0,
        crc: 0,
        offset: 0,
        isDir: true
      }
    ])
  })

  it('定位 EOCD，并跳过注释中的伪签名', () => {
    const fakeSignature = Buffer.alloc(22)
    fakeSignature.writeUInt32LE(0x06054b50, 0)
    fakeSignature.writeUInt16LE(0xffff, 20)
    const comment = Buffer.concat([Buffer.from('comment'), fakeSignature])
    const tail = endRecord(3, 456, comment)

    expect(findEndOfCentralDirectory(tail)).toEqual({
      entryCount: 3,
      centralSize: 456,
      centralOffset: 0
    })
  })

  it('EOCD 缺失时返回 null', () => {
    expect(findEndOfCentralDirectory(Buffer.alloc(64))).toBeNull()
  })

  it('中央目录签名损坏时拒绝解析', () => {
    const central = centralEntry('meta.json', 10, 1, 0)
    central.writeUInt32LE(0, 0)
    expect(() => parseZipCentralDirectory(central, 1)).toThrow(/中央目录/)
  })

  it('条目使用 ZIP64 哨兵大小时拒绝解析', () => {
    const central = centralEntry('meta.json', 10, 1, 0)
    central.writeUInt32LE(0xffffffff, 24)
    expect(() => parseZipCentralDirectory(central, 1)).toThrow(/ZIP64/)
  })

  it('条目名称越界时拒绝解析', () => {
    const central = centralEntry('meta.json', 10, 1, 0)
    central.writeUInt16LE(0xffff, 28)
    expect(() => parseZipCentralDirectory(central, 1)).toThrow(/截断/)
  })
})
