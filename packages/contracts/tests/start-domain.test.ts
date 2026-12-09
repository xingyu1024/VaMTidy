import { describe, expect, it } from 'vitest'
import {
  COMMON_FOLDER_CANDIDATES,
  LAUNCH_FILE_CANDIDATES,
  selectLaunchFileName
} from '../src/start'

describe('开始页启动文件选择', () => {
  it('优先选择实测的桌面模式批处理，而不是 VaM.exe', () => {
    expect(selectLaunchFileName(['VaM.exe', 'VaM (Desktop Mode).bat'])).toBe(
      'VaM (Desktop Mode).bat'
    )
  })

  it('按 Windows 大小写不敏感规则匹配', () => {
    expect(selectLaunchFileName(['vam (desktop mode).BAT'])).toBe('vam (desktop mode).BAT')
  })

  it('没有候选文件时返回 null', () => {
    expect(selectLaunchFileName(['AddonPackages', 'Saves'])).toBeNull()
  })

  it('候选顺序固定且首先使用截图中的桌面模式脚本', () => {
    expect(LAUNCH_FILE_CANDIDATES[0]).toBe('VaM (Desktop Mode).bat')
    expect(LAUNCH_FILE_CANDIDATES).toContain('VaM.exe')
  })
})

describe('开始页常用文件夹候选', () => {
  it('使用实测的 screenshots 大小写与翻译文本相对路径', () => {
    expect(COMMON_FOLDER_CANDIDATES).toEqual([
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
    ])
  })
})
