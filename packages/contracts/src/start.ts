export const LAUNCH_FILE_CANDIDATES = ['VaM (Desktop Mode).bat', 'VaM.exe', 'Vam.exe'] as const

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
