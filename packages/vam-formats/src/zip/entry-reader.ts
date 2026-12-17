export interface ZipEntryInfo {
  name: string
  compressedSize: number
  size: number
  crc: number
  offset: number
  /** 条目修改时间（zip DOS 时间，ms）；缺省表示读取器拿不到 */
  time?: number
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
  entries: { path: string; size: number; crc: number; time?: number }[]
  /** 目录条目路径（类型判定需要：原版 `parseCategory` 会命中只有目录没有文件的包） */
  dirs?: string[]
  builtAt: number
}

/**
 * 原版「创建时间」= 包内 `meta.json` 条目的 zip 修改时间（打包时间）。
 * 2026-12-03 实测 `wuai.凡人修仙传-宋玉.1.var`：原版 IDB `metaCreateTime`
 * `2026-11-22T11:20:40Z` = zip 条目时间；文件 birthtime 11-25 / mtime 11-22 均不等。
 * 清单里拿不到（旧缓存、无 meta.json、条目无 time）时返回 `fallbackMs`。
 */
export function pickMetaCreateTime(
  manifest: Pick<VarManifest, 'entries'>,
  fallbackMs: number
): number {
  const meta = manifest.entries.find((e) => e.path.toLowerCase().endsWith('meta.json'))
  return typeof meta?.time === 'number' && Number.isFinite(meta.time) ? meta.time : fallbackMs
}
