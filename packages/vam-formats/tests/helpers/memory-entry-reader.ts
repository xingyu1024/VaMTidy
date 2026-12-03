import type { ZipEntryInfo } from '../../src/zip/entry-reader'
import { EntryReader } from '../../src/zip/entry-reader'

export class MemoryEntryReader implements EntryReader {
  readonly reads: string[] = []
  closed = false

  constructor(
    private readonly files: Record<string, string | Buffer>,
    private readonly directories: string[] = [],
    private readonly readErrors: Record<string, string> = {}
  ) {}

  async list(): Promise<ZipEntryInfo[]> {
    const entries: ZipEntryInfo[] = this.directories.map((name) => ({
      name: name.endsWith('/') ? name : `${name}/`,
      compressedSize: 0,
      size: 0,
      crc: 0,
      offset: 0,
      isDir: true
    }))
    for (const [name, value] of Object.entries(this.files)) {
      const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8')
      entries.push({
        name,
        compressedSize: data.length,
        size: data.length,
        crc: 0,
        offset: 0,
        // 固定 DOS 时间（2026-11-22T11:20:40Z），模拟真实 zip 条目
        time: Date.UTC(2026, 10, 22, 11, 20, 40),
        isDir: false
      })
    }
    return entries
  }

  async read(name: string): Promise<Buffer> {
    this.reads.push(name)
    const error = this.readErrors[name]
    if (error) throw new Error(error)
    const value = this.files[name]
    if (value === undefined) throw new Error(`条目不存在：${name}`)
    return Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value, 'utf8')
  }

  async readText(name: string, maxBytes: number): Promise<string> {
    const data = await this.read(name)
    if (data.byteLength > maxBytes) throw new Error(`条目超过 ${maxBytes} 字节：${name}`)
    return data.toString('utf8')
  }

  async close(): Promise<void> {
    this.closed = true
  }
}
