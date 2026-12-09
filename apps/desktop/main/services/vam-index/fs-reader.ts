import { open } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'
import {
  findEndOfCentralDirectory,
  parseZipCentralDirectory,
  type ZipEntryInfo
} from '@vamtidy/vam-formats'

async function readExact(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
  position: number
): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(
      buffer,
      offset,
      buffer.length - offset,
      position + offset
    )
    if (bytesRead === 0) throw new Error('ZIP 文件读取被截断')
    offset += bytesRead
  }
}

function fileError(error: unknown, filePath: string): AppError {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT') {
    return new AppError(ERROR_CODE.notFound, `文件不存在：${basename(filePath)}`)
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new AppError(ERROR_CODE.permissionDenied, `无法读取文件：${basename(filePath)}`)
  }
  return new AppError(ERROR_CODE.badFormat, `不是有效的 ZIP：${basename(filePath)}`)
}

export async function readZipEntries(filePath: string): Promise<ZipEntryInfo[]> {
  const path = resolve(filePath)
  const handle = await open(path, 'r').catch((error: unknown) => {
    throw fileError(error, path)
  })
  try {
    const { size } = await handle.stat()
    const tailLength = Math.min(size, 66_000)
    const tail = Buffer.alloc(tailLength)
    await readExact(handle, tail, size - tailLength)
    const location = findEndOfCentralDirectory(tail)
    if (!location) throw new AppError(ERROR_CODE.badFormat, `不是有效的 ZIP：${basename(path)}`)
    if (location.centralOffset + location.centralSize > size) {
      throw new AppError(ERROR_CODE.badFormat, `ZIP 中央目录越界：${basename(path)}`)
    }

    const centralDirectory = Buffer.alloc(location.centralSize)
    await readExact(handle, centralDirectory, location.centralOffset)
    return parseZipCentralDirectory(centralDirectory, location.entryCount)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw fileError(error, path)
  } finally {
    await handle.close()
  }
}
