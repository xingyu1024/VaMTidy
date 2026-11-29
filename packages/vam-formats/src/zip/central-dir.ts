import type { ZipEntryInfo } from './entry-reader'

export interface ZipDirectoryLocation {
  entryCount: number
  centralSize: number
  centralOffset: number
}

export function findEndOfCentralDirectory(tail: Uint8Array): ZipDirectoryLocation | null {
  const buffer = Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength)
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) !== 0x06054b50) continue
    const commentLength = buffer.readUInt16LE(i + 20)
    if (i + 22 + commentLength !== buffer.length) continue
    const entryCount = buffer.readUInt16LE(i + 10)
    const centralSize = buffer.readUInt32LE(i + 12)
    const centralOffset = buffer.readUInt32LE(i + 16)
    if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 中央目录')
    }
    return { entryCount, centralSize, centralOffset }
  }
  return null
}

export function parseZipCentralDirectory(
  centralDirectory: Uint8Array,
  entryCount: number
): ZipEntryInfo[] {
  const buffer = Buffer.from(
    centralDirectory.buffer,
    centralDirectory.byteOffset,
    centralDirectory.byteLength
  )
  const entries: ZipEntryInfo[] = []
  let offset = 0

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length) throw new Error('ZIP 中央目录已截断')
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('ZIP 中央目录签名无效')
    }
    const crc = buffer.readUInt32LE(offset + 16)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const size = buffer.readUInt32LE(offset + 24)
    if (compressedSize === 0xffffffff || size === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 条目大小')
    }
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    if (localOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 条目偏移')
    const nameStart = offset + 46
    const nameEnd = nameStart + nameLength
    const next = nameEnd + extraLength + commentLength
    if (nameEnd > buffer.length || next > buffer.length) throw new Error('ZIP 条目名称已截断')

    const name = buffer.subarray(nameStart, nameEnd).toString('utf8')
    entries.push({
      name,
      compressedSize,
      size,
      crc,
      offset: localOffset,
      isDir: name.endsWith('/')
    })
    offset = next
  }

  return entries
}
