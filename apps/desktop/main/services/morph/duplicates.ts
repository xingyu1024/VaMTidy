import { createHash } from 'node:crypto'
import { getVamManifestCache, readZipEntry } from '../vam-index'

/**
 * 变形重复检测的指纹接口（对齐 1.2.2 `MorphDuplicateService`）。
 *
 * 原版只认 `Custom/Atom/Person/Morphs/` 下的 `.vmb` 文件：
 * - `scanMorphFingerprints(varPath)` 返回每个 `.vmb` 的相对 key + 中央目录
 *   的 CRC32/size；渲染层先用它们分组，再对候选组调用 hash 确认。
 * - `hashMorphVmb(varPath, key)` 返回该条目内容的 SHA-1。
 *
 * 不整包解压；只在确认候选组时读取单条目字节。坏包返回 `{ok:false}` / `null`，
 * 由渲染层跳过，不阻断整批扫描。
 */

const MORPH_PREFIX = 'custom/atom/person/morphs/'

export interface MorphFingerprint {
  /** `Custom/Atom/Person/Morphs/` 之后的相对路径（小写、去掉 `.vmb`） */
  key: string
  crc: number
  size: number
}

export interface MorphFingerprintScan {
  ok: boolean
  morphs: MorphFingerprint[]
}

export async function scanMorphFingerprints(varPath: string): Promise<MorphFingerprintScan> {
  try {
    const manifest = await getVamManifestCache().get(varPath)
    const morphs: MorphFingerprint[] = []
    for (const entry of manifest.entries) {
      const lower = entry.path.toLowerCase()
      if (!lower.endsWith('.vmb')) continue
      const index = lower.indexOf(MORPH_PREFIX)
      if (index === -1) continue
      morphs.push({
        key: lower.slice(index + MORPH_PREFIX.length).replace(/\.vmb$/, ''),
        crc: entry.crc ?? 0,
        size: entry.size ?? 0
      })
    }
    return { ok: true, morphs }
  } catch {
    return { ok: false, morphs: [] }
  }
}

export async function hashMorphVmb(varPath: string, key: string): Promise<string | null> {
  if (typeof key !== 'string' || key.trim() === '') return null
  const wanted = `${MORPH_PREFIX}${key.toLowerCase().replace(/\.vmb$/, '')}.vmb`
  try {
    const manifest = await getVamManifestCache().get(varPath)
    const entry = manifest.entries.find((candidate) => candidate.path.toLowerCase() === wanted)
    if (!entry) return null
    const data = await readZipEntry(varPath, entry.path)
    return createHash('sha1').update(data).digest('hex')
  } catch {
    return null
  }
}
