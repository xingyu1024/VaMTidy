import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { isInside } from '../../util/path-guard'

/**
 * VaM 服饰用户标签的旁车文件（`.prefs`）。
 *
 * 1.2.2 的 `saveUserTags` **不写 `.vam`**：它把虚拟路径 `Custom/Clothing/.../x.vam`
 * 换成 `x.prefs`，落在 `<gameRoot>/Custom/Clothing/...` 下（VAR 内的服饰也一样，
 * 不修改包体）。文件是 JSON：
 * `{ "replaceBuiltInTags": "false", "userTags": "a,b" }`。
 * 本模块只接受 `Custom/Clothing` 下的相对 `.vam` 路径；绝对路径、`..` 越界和
 * 其他目录一律拒绝。写入用临时文件 + rename，失败不会截断旧文件。
 */
export interface ClothingPrefs {
  userTags: string[]
  replaceBuiltInTags: boolean
  /** 文件存在且解析成功；false 时调用方可以回退到索引里的旧标签。 */
  found: boolean
}

const MAX_PREFS_BYTES = 64 * 1024

const EMPTY_PREFS: ClothingPrefs = { userTags: [], replaceBuiltInTags: false, found: false }

export function normalizeUserTags(tags: readonly unknown[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of tags) {
    if (typeof value !== 'string') continue
    const tag = value.trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
  }
  return out
}

/**
 * 虚拟 `.vam` 路径 → 真实 `.prefs` 路径。
 *
 * 只做路径计算，不碰磁盘；返回 null 表示拒绝。`gameRoot` 由主进程用配置库根
 * 校验后传入，渲染层不能借这个函数写库根之外。
 */
export function resolveClothingPrefsPath(gameRoot: string, vamPath: string): string | null {
  if (!gameRoot || typeof vamPath !== 'string') return null
  const raw = vamPath.trim()
  if (!raw || isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith('\\\\')) return null
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/')
  if (!/^custom\/clothing(?:\/|$)/i.test(normalized) || !/\.vam$/i.test(normalized)) return null

  const clothingRoot = resolve(gameRoot, 'Custom', 'Clothing')
  const prefsPath = resolve(gameRoot, normalized.replace(/\.vam$/i, '.prefs'))
  return isInside(clothingRoot, prefsPath) && prefsPath !== clothingRoot ? prefsPath : null
}

export async function readClothingPrefs(gameRoot: string, vamPath: string): Promise<ClothingPrefs> {
  const prefsPath = resolveClothingPrefsPath(gameRoot, vamPath)
  if (!prefsPath) return EMPTY_PREFS
  try {
    const info = await stat(prefsPath)
    if (!info.isFile() || info.size > MAX_PREFS_BYTES) return EMPTY_PREFS
    const raw: unknown = JSON.parse(await readFile(prefsPath, 'utf8'))
    if (typeof raw !== 'object' || raw === null) return EMPTY_PREFS
    const row = raw as { userTags?: unknown; replaceBuiltInTags?: unknown }
    const rawTags =
      typeof row.userTags === 'string'
        ? row.userTags.split(',')
        : Array.isArray(row.userTags)
          ? row.userTags
          : []
    return {
      userTags: normalizeUserTags(rawTags),
      replaceBuiltInTags:
        row.replaceBuiltInTags === true || row.replaceBuiltInTags === 'true',
      found: true
    }
  } catch {
    return EMPTY_PREFS
  }
}

/**
 * 写旁车标签并返回实际路径；`null` 表示路径不合法。
 *
 * 空标签且不替换内置标签时删除旁车（与原版一致）。写入失败会抛出，由 IPC
 * 层转成错误；临时文件在 finally 清理。
 */
export async function writeClothingPrefs(
  gameRoot: string,
  vamPath: string,
  userTags: readonly unknown[],
  replaceBuiltInTags: boolean
): Promise<string | null> {
  const prefsPath = resolveClothingPrefsPath(gameRoot, vamPath)
  if (!prefsPath) return null
  const tags = normalizeUserTags(userTags)
  if (tags.length === 0 && !replaceBuiltInTags) {
    await rm(prefsPath, { force: true })
    return prefsPath
  }

  await mkdir(dirname(prefsPath), { recursive: true })
  const temporary = `${prefsPath}.${process.pid}.${Date.now()}.tmp`
  try {
    const body = JSON.stringify(
      { replaceBuiltInTags: String(Boolean(replaceBuiltInTags)), userTags: tags.join(',') },
      null,
      2
    )
    await writeFile(temporary, body, 'utf8')
    await rename(temporary, prefsPath)
    return prefsPath
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  } finally {
    // rename 成功后临时文件已不存在；失败路径已在上面的 catch 清掉。
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}
