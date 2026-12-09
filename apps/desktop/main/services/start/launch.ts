import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  AppError,
  ERROR_CODE,
  LAUNCH_FILE_CANDIDATES,
  LAUNCH_FILE_EXTENSIONS,
  selectLaunchFileName,
  type GameLaunchRequest,
  type GameLaunchResult,
  type LaunchPreference
} from '@vamtidy/contracts'
import { assertInside, samePath } from '../../util/path-guard'

export type OpenPath = (path: string) => Promise<string>

export async function launchGame(
  request: GameLaunchRequest,
  roots: readonly string[],
  preferences: Readonly<Record<string, LaunchPreference>>,
  openPath: OpenPath
): Promise<GameLaunchResult> {
  if (!request || typeof request.root !== 'string' || !request.root.trim()) {
    throw new AppError(ERROR_CODE.invalidArgument, '请选择 VaM 库根目录')
  }

  const root = roots.find((candidate) => samePath(candidate, request.root))
  if (!root) {
    throw new AppError(ERROR_CODE.pathOutsideRoot, '启动目标不在已配置的 VaM 库根内')
  }

  const preference = preferences[root]
  let targetPath: string | null = null

  if (typeof request.targetPath === 'string' && request.targetPath.trim()) {
    targetPath = assertInside(root, request.targetPath, '启动文件')
  } else if (preference?.mode === 'custom') {
    if (!preference.customPath) {
      throw new AppError(ERROR_CODE.invalidArgument, '自定义启动文件不能为空')
    }
    targetPath = assertInside(root, preference.customPath, '启动文件')
  } else {
    const entries = await readdir(root)
    const fileName = selectLaunchFileName(entries)
    if (fileName) targetPath = join(root, fileName)
  }

  if (!targetPath) {
    throw new AppError(
      ERROR_CODE.notFound,
      '未找到 VaM 启动文件',
      `可在启动设置中指定 ${LAUNCH_FILE_CANDIDATES[0]} 或 VaM.exe`
    )
  }

  if (
    !LAUNCH_FILE_EXTENSIONS.some((extension) => extname(targetPath).toLowerCase() === extension)
  ) {
    throw new AppError(ERROR_CODE.invalidArgument, '启动文件必须是 .exe、.bat 或 .cmd 文件')
  }

  const targetStat = await stat(targetPath).catch(() => null)
  if (!targetStat?.isFile()) {
    throw new AppError(ERROR_CODE.notFound, `启动文件不存在：${targetPath}`)
  }

  const failure = await openPath(targetPath)
  if (failure) {
    throw new AppError(
      ERROR_CODE.internal,
      `VaM 启动失败：${failure}`,
      '请检查文件是否可执行，或改用自定义启动文件'
    )
  }

  return { launched: true, targetPath }
}
