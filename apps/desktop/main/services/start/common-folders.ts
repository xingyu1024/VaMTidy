import { isAbsolute, normalize, resolve } from 'node:path'
import { AppError, ERROR_CODE, type CommonFolder } from '@vamtidy/contracts'
import { isInside, samePath } from '../../util/path-guard'

const BACKUP_VERSION = 1
const MAX_COMMON_FOLDERS = 32

export function isCommonFolderPathAllowed(
  roots: readonly string[],
  activeRoot: string,
  candidate: string
): boolean {
  if (roots.some((root) => isInside(root, candidate))) return true
  return samePath(candidate, resolve(activeRoot, '..', 'zh-CN', 'Text'))
}

export function serializeCommonFolders(folders: readonly CommonFolder[]): string {
  return JSON.stringify({ version: BACKUP_VERSION, folders }, null, 2)
}

export function parseCommonFolderBackup(
  content: string,
  activeRoot: string,
  roots: readonly string[]
): CommonFolder[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new AppError(ERROR_CODE.badFormat, '常用文件夹备份不是有效的 JSON 文件')
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('version' in parsed) ||
    parsed.version !== BACKUP_VERSION ||
    !('folders' in parsed) ||
    !Array.isArray(parsed.folders)
  ) {
    throw new AppError(ERROR_CODE.badFormat, '常用文件夹备份格式不受支持')
  }
  if (parsed.folders.length > MAX_COMMON_FOLDERS) {
    throw new AppError(
      ERROR_CODE.invalidArgument,
      `单个备份最多包含 ${MAX_COMMON_FOLDERS} 个文件夹`
    )
  }

  const folders: CommonFolder[] = []
  for (const value of parsed.folders) {
    if (typeof value !== 'object' || value === null) {
      throw new AppError(ERROR_CODE.badFormat, '备份中包含无效的文件夹条目')
    }
    const id = 'id' in value && typeof value.id === 'string' ? value.id.trim() : ''
    const label = 'label' in value && typeof value.label === 'string' ? value.label.trim() : ''
    const rawPath = 'path' in value && typeof value.path === 'string' ? value.path.trim() : ''
    if (!id || !label || !rawPath || !isAbsolute(rawPath)) {
      throw new AppError(ERROR_CODE.badFormat, '备份中的文件夹缺少 id、名称或绝对路径')
    }
    if (!isCommonFolderPathAllowed(roots, activeRoot, rawPath)) {
      throw new AppError(ERROR_CODE.pathOutsideRoot, `备份目录不在允许的范围内：${rawPath}`)
    }
    const path = normalize(rawPath)
    if (!folders.some((folder) => samePath(folder.path, path))) {
      folders.push({ id, label, path })
    }
  }
  return folders
}

export function mergeCommonFolders(
  existing: readonly CommonFolder[],
  incoming: readonly CommonFolder[]
): CommonFolder[] {
  const merged = [...existing]
  for (const folder of incoming) {
    if (!merged.some((item) => samePath(item.path, folder.path))) merged.push(folder)
  }
  if (merged.length > MAX_COMMON_FOLDERS) {
    throw new AppError(ERROR_CODE.invalidArgument, `常用文件夹最多保存 ${MAX_COMMON_FOLDERS} 项`)
  }
  return merged
}
