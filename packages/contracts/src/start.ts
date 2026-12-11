export const LAUNCH_FILE_CANDIDATES = ['VaM (Desktop Mode).bat', 'VaM.exe', 'Vam.exe'] as const

/**
 * 1.2.2 `StartSetting` 弹窗里的内置启动文件三项（实测顺序与文案）：
 * `VaM.exe` / `VaM (Desktop Mode).bat` / `VaM (OpenVR).bat`。
 * 原版 `DEFAULT_START_FILE = 'VaM.exe'`，radio 默认选中它。
 */
export const BUILTIN_LAUNCH_FILES = [
  'VaM.exe',
  'VaM (Desktop Mode).bat',
  'VaM (OpenVR).bat'
] as const

/** 原版弹窗底部「打开 VaM (Config).bat」按钮指向的固定文件名。 */
export const CONFIG_LAUNCH_FILE = 'VaM (Config).bat'

export const LAUNCH_FILE_EXTENSIONS = ['.bat', '.cmd', '.exe'] as const

export const COMMON_FOLDER_CANDIDATES = [
  {
    id: 'addon-packages',
    labelKey: 'pages.start.folders.addonPackages',
    segments: ['AddonPackages']
  },
  {
    id: 'screenshots',
    labelKey: 'pages.start.folders.screenshots',
    segments: ['Saves', 'screenshots']
  },
  {
    id: 'translations',
    labelKey: 'pages.start.folders.translations',
    segments: ['..', 'zh-CN', 'Text']
  },
  { id: 'saves', labelKey: 'pages.start.folders.saves', segments: ['Saves'] },
  { id: 'custom', labelKey: 'pages.start.folders.custom', segments: ['Custom'] }
] as const

export function selectLaunchFileName(entries: readonly string[]): string | null {
  for (const candidate of LAUNCH_FILE_CANDIDATES) {
    const match = entries.find((entry) => entry.toLowerCase() === candidate.toLowerCase())
    if (match) return match
  }
  return null
}
