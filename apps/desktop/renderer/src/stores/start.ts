import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  COMMON_FOLDER_CANDIDATES,
  STORE_KEY,
  type CommonFolder,
  type CommonFoldersByRoot,
  type LaunchPreference,
  type LaunchPreferences
} from '@vamtidy/contracts'
import { api } from '../api'
import { loadCommonFolders, saveCommonFolders } from '../db/repositories'
import { i18n } from '../i18n'
import { joinRoot, sameWindowsPath } from '../utils/path'
import { useAppStore } from './app'
import { isRecord } from '@vamtidy/contracts'

function readCommonFolders(value: unknown): CommonFoldersByRoot {
  if (!isRecord(value)) return {}
  const result: CommonFoldersByRoot = {}
  for (const [root, folders] of Object.entries(value)) {
    if (!Array.isArray(folders)) continue
    result[root] = folders
      .filter(
        (folder): folder is CommonFolder =>
          isRecord(folder) &&
          typeof folder.id === 'string' &&
          typeof folder.label === 'string' &&
          typeof folder.path === 'string'
      )
      .slice(0, 32)
  }
  return result
}

function readLaunchPreferences(value: unknown): LaunchPreferences {
  if (!isRecord(value)) return {}
  const result: LaunchPreferences = {}
  for (const [root, preference] of Object.entries(value)) {
    if (!isRecord(preference)) continue
    const fileName = typeof preference.fileName === 'string' ? preference.fileName : ''
    const customFiles = Array.isArray(preference.customFiles)
      ? preference.customFiles.filter((item): item is string => typeof item === 'string')
      : []
    if (!fileName && customFiles.length === 0) continue
    result[root] = { fileName, customFiles }
  }
  return result
}

let hydration: Promise<void> | null = null

export const useStartStore = defineStore('start', () => {
  const appStore = useAppStore()
  const commonFoldersByRoot = ref<CommonFoldersByRoot>({})
  const launchPreferences = ref<LaunchPreferences>({})
  const announcementReadMap = ref<Record<string, number>>({})
  const ready = ref(false)

  const currentFolders = computed(() =>
    appStore.activeGameRoot ? (commonFoldersByRoot.value[appStore.activeGameRoot] ?? []) : []
  )
  const currentLaunchPreference = computed<LaunchPreference>(() =>
    appStore.activeGameRoot
      ? (launchPreferences.value[appStore.activeGameRoot] ?? { fileName: '', customFiles: [] })
      : { fileName: '', customFiles: [] }
  )

  /**
   * 常用文件夹的正本是 IndexedDB（`CommonDatabase.commonFolderTable`）。
   *
   * 旧的 `electron-store` 那份只用于**一次性迁移**：IDB 里该库根还没有行时导入，
   * 之后写路径只更新 IDB + 镜像。这样刷新/重启后读到的是同一份数据，
   * 而不是「界面写 IDB、重启读 electron-store」这种两处各说各话。
   */
  async function hydrate(force = false): Promise<void> {
    if (ready.value && !force) return
    if (hydration) return hydration
    hydration = (async () => {
      const [legacyFolders, preferences, readMap] = await Promise.all([
        api.store.get(STORE_KEY.commonFolders),
        api.store.get(STORE_KEY.launchPreferences),
        api.store.get(STORE_KEY.announcementReadMap)
      ])
      const legacy = readCommonFolders(legacyFolders)
      const migrated: CommonFoldersByRoot = {}
      for (const root of appStore.gameRoots) {
        let folders = await loadCommonFolders(root).catch(() => [] as CommonFolder[])
        if (folders.length === 0 && (legacy[root]?.length ?? 0) > 0) {
          folders = legacy[root]
          await saveCommonFolders(root, folders).catch(() => undefined)
        }
        migrated[root] = folders
      }
      commonFoldersByRoot.value = migrated
      launchPreferences.value = readLaunchPreferences(preferences)
      if (isRecord(readMap)) {
        announcementReadMap.value = Object.fromEntries(
          Object.entries(readMap).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number'
          )
        )
      }
      ready.value = true
    })()
    try {
      await hydration
    } finally {
      hydration = null
    }
  }

  async function reloadCommonFolders(): Promise<void> {
    const root = appStore.activeGameRoot
    if (!root) {
      commonFoldersByRoot.value = {}
      return
    }
    const folders = await loadCommonFolders(root)
    commonFoldersByRoot.value = { ...commonFoldersByRoot.value, [root]: folders }
  }

  /**
   * 常用文件夹的新家是 `CommonDatabase.commonFolderTable`（与 1.2.2 同表）。
   *
   * `electron-store` 的那份是**镜像**，不是副本的另一半：主进程的导入/导出与
   * 启动逻辑都在主进程侧，读不到 IndexedDB，所以每次写入都同步回写一次。
   * 镜像失败不回滚 IDB（界面已生效），但会抛给调用方提示。
   */
  async function setCurrentFolders(folders: CommonFolder[]): Promise<void> {
    const root = appStore.activeGameRoot
    if (!root) return
    const previous = commonFoldersByRoot.value
    commonFoldersByRoot.value = { ...previous, [root]: folders }
    try {
      await saveCommonFolders(root, folders)
    } catch (error) {
      commonFoldersByRoot.value = previous
      throw error
    }
    await api.store
      .set(STORE_KEY.commonFolders, JSON.parse(JSON.stringify(commonFoldersByRoot.value)))
      .catch(() => undefined)
  }

  /**
   * 新增游戏本体后按 1.2.2 的 `CommonFolderService.quickCreate` 语义，
   * 一次性写入标准常用文件夹（已有内容则不动）。
   */
  async function quickCreateCommonFolders(root: string): Promise<void> {
    const existing = await loadCommonFolders(root).catch(() => [] as CommonFolder[])
    if (existing.length > 0) return
    const stamp = Date.now().toString(36)
    const folders: CommonFolder[] = COMMON_FOLDER_CANDIDATES.map((candidate, index) => ({
      id: `${candidate.id}-${stamp}-${index}`,
      label: i18n.global.t(candidate.labelKey),
      path: joinRoot(root, ...candidate.segments)
    }))
    await saveCommonFolders(root, folders)
    commonFoldersByRoot.value = { ...commonFoldersByRoot.value, [root]: folders }
    if (appStore.activeGameRoot && sameWindowsPath(appStore.activeGameRoot, root)) {
      await reloadCommonFolders()
    }
  }

  async function setLaunchPreference(preference: LaunchPreference): Promise<void> {
    const root = appStore.activeGameRoot
    if (!root) return
    const previous = launchPreferences.value
    launchPreferences.value = { ...previous, [root]: preference }
    try {
      await api.store.set(
        STORE_KEY.launchPreferences,
        JSON.parse(JSON.stringify(launchPreferences.value))
      )
    } catch (error) {
      launchPreferences.value = previous
      throw error
    }
  }

  async function markAnnouncementRead(id: string): Promise<void> {
    if (announcementReadMap.value[id]) return
    const previous = announcementReadMap.value
    announcementReadMap.value = { ...previous, [id]: Date.now() }
    try {
      await api.store.set(
        STORE_KEY.announcementReadMap,
        JSON.parse(JSON.stringify(announcementReadMap.value))
      )
    } catch (error) {
      announcementReadMap.value = previous
      throw error
    }
  }

  return {
    ready,
    commonFoldersByRoot,
    launchPreferences,
    announcementReadMap,
    currentFolders,
    currentLaunchPreference,
    hydrate,
    reloadCommonFolders,
    setCurrentFolders,
    quickCreateCommonFolders,
    setLaunchPreference,
    markAnnouncementRead
  }
})
