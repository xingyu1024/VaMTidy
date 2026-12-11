import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CommonFolder, LaunchPreference } from '@vamtidy/contracts'
import { launchGame } from '../../main/services/start/launch'
import {
  isCommonFolderPathAllowed,
  mergeCommonFolders,
  parseCommonFolderBackup,
  serializeCommonFolders
} from '../../main/services/start/common-folders'

const temporaryDirectories: string[] = []

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'vamtidy-start-'))
  temporaryDirectories.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('开始页游戏启动', () => {
  it('自动选择桌面模式脚本并通过系统关联启动', async () => {
    const root = await createRoot()
    await writeFile(join(root, 'VaM.exe'), '')
    await writeFile(join(root, 'VaM (Desktop Mode).bat'), '')
    const openPath = vi.fn().mockResolvedValue('')

    const result = await launchGame({ root }, [root], {}, openPath)

    expect(result).toEqual({ launched: true, targetPath: join(root, 'VaM (Desktop Mode).bat') })
    expect(openPath).toHaveBeenCalledWith(join(root, 'VaM (Desktop Mode).bat'))
  })

  it('按已保存的启动文件名启动（内置项）', async () => {
    const root = await createRoot()
    await writeFile(join(root, 'VaM.exe'), '')
    await writeFile(join(root, 'VaM (OpenVR).bat'), '')
    const preferences: Record<string, LaunchPreference> = {
      [root]: { fileName: 'VaM (OpenVR).bat', customFiles: [] }
    }
    const openPath = vi.fn().mockResolvedValue('')

    await launchGame({ root }, [root], preferences, openPath)

    expect(openPath).toHaveBeenCalledWith(join(root, 'VaM (OpenVR).bat'))
  })

  it('按已保存的自定义启动文件名启动', async () => {
    const root = await createRoot()
    await writeFile(join(root, 'CustomLauncher.exe'), '')
    const preferences: Record<string, LaunchPreference> = {
      [root]: { fileName: 'CustomLauncher.exe', customFiles: ['CustomLauncher.exe'] }
    }
    const openPath = vi.fn().mockResolvedValue('')

    await launchGame({ root }, [root], preferences, openPath)

    expect(openPath).toHaveBeenCalledWith(join(root, 'CustomLauncher.exe'))
  })

  it('选择既非内置也非自定义项时退回默认 VaM.exe', async () => {
    const root = await createRoot()
    await writeFile(join(root, 'VaM.exe'), '')
    const preferences: Record<string, LaunchPreference> = {
      [root]: { fileName: 'Ghost.exe', customFiles: [] }
    }
    const openPath = vi.fn().mockResolvedValue('')

    await launchGame({ root }, [root], preferences, openPath)

    expect(openPath).toHaveBeenCalledWith(join(root, 'VaM.exe'))
  })

  it('拒绝库根外的启动文件', async () => {
    const root = await createRoot()
    const outside = await createRoot()
    const targetPath = join(outside, 'VaM.exe')
    await writeFile(targetPath, '')
    const openPath = vi.fn()

    await expect(launchGame({ root, targetPath }, [root], {}, openPath)).rejects.toMatchObject({
      code: 'path_outside_root'
    })
    expect(openPath).not.toHaveBeenCalled()
  })

  it('拒绝不支持的扩展名和不存在的文件', async () => {
    const root = await createRoot()
    const textPath = join(root, 'notes.txt')
    await writeFile(textPath, '')
    const openPath = vi.fn()

    await expect(
      launchGame({ root, targetPath: textPath }, [root], {}, openPath)
    ).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(
      launchGame({ root, targetPath: join(root, 'missing.exe') }, [root], {}, openPath)
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(openPath).not.toHaveBeenCalled()
  })

  it('系统启动失败时不伪造成功', async () => {
    const root = await createRoot()
    await writeFile(join(root, 'VaM.exe'), '')
    const openPath = vi.fn().mockResolvedValue('access denied')

    await expect(launchGame({ root }, [root], {}, openPath)).rejects.toMatchObject({
      code: 'internal'
    })
  })
})

describe('开始页常用文件夹备份', () => {
  const folder = (id: string, path: string): CommonFolder => ({ id, label: id, path })

  it('序列化并解析自主 JSON 格式', async () => {
    const root = await createRoot()
    const folders = [folder('saves', join(root, 'Saves'))]

    expect(parseCommonFolderBackup(serializeCommonFolders(folders), root, [root])).toEqual(folders)
  })

  it('拒绝库根外目录，但允许实测的内置翻译目录', async () => {
    const root = await createRoot()
    const parent = join(root, '..')
    const translation = join(parent, 'zh-CN', 'Text')
    const outside = join(parent, 'other')

    expect(isCommonFolderPathAllowed([root], root, translation)).toBe(true)
    expect(isCommonFolderPathAllowed([root], root, outside)).toBe(false)
    expect(() =>
      parseCommonFolderBackup(
        JSON.stringify({ version: 1, folders: [folder('outside', outside)] }),
        root,
        [root]
      )
    ).toThrow()
  })

  it('按路径去重并保留先出现的名称', async () => {
    const root = await createRoot()
    const path = join(root, 'Saves')
    const backup = JSON.stringify({
      version: 1,
      folders: [folder('first', path), folder('second', path)]
    })

    expect(parseCommonFolderBackup(backup, root, [root])).toEqual([folder('first', path)])
  })

  it('导入时合并而不是覆盖已有文件夹', () => {
    const existing = [folder('saves', 'C:\\VAM\\Saves')]
    const incoming = [folder('saves', 'c:\\vam\\saves'), folder('custom', 'C:\\VAM\\Custom')]

    expect(mergeCommonFolders(existing, incoming)).toEqual([existing[0], incoming[1]])
  })

  it('拒绝损坏 JSON、错误版本和超过 32 项的备份', async () => {
    const root = await createRoot()
    expect(() => parseCommonFolderBackup('{', root, [root])).toThrow()
    expect(() => parseCommonFolderBackup('{"version":2,"folders":[]}', root, [root])).toThrow()
    const folders = Array.from({ length: 33 }, (_, index) =>
      folder(`f${index}`, join(root, `f${index}`))
    )
    expect(() =>
      parseCommonFolderBackup(JSON.stringify({ version: 1, folders }), root, [root])
    ).toThrow()
  })
})
