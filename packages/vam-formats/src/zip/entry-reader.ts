export interface ZipEntryInfo {
  name: string
  compressedSize: number
  size: number
  crc: number
  offset: number
  isDir: boolean
}

export interface EntryReader {
  list(): Promise<ZipEntryInfo[]>
  read(name: string): Promise<Buffer>
  readText(name: string, maxBytes: number): Promise<string>
  close(): Promise<void>
}

export interface VarManifest {
  filePath: string
  fileSize: number
  fileMtimeMs: number
  entries: { path: string; size: number; crc: number }[]
  builtAt: number
}
