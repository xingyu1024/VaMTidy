import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  STORE_KEY,
  type CommonFolder,
  type CommonFoldersByRoot,
  type LaunchPreference,
  type LaunchPreferences
} from '@vamtidy/contracts'
import { api } from '../api'
import { useAppStore } from './app'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
    if (
      isRecord(preference) &&
      (preference.mode === 'auto' || preference.mode === 'custom') &&
      typeof preference.customPath === 'string'
    ) {
      result[root] = { mode: preference.mode, customPath: preference.customPath }
    }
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
    appStore.activeGameRoot ? commonFoldersByRoot.value[appStore.activeGameRoot] ?? [] : []
  )
  const currentLaunchPreference = computed<LaunchPreference>(() =>
    appStore.activeGameRoot
      ? launchPreferences.value[appStore.activeGameRoot] ?? { mode: 'auto', customPath: '' }
      : { mode: 'auto', customPath: '' }
  )

  async function hydrate(force = false): Promise<void> {
    if (ready.value && !force) return
    if (hydration) return hydration
    hydration = (async () => {
      const [folders, preferences, readMap] = await Promise.all([
        api.store.get(STORE_KEY.commonFolders),
        api.store.get(STORE_KEY.launchPreferences),
        api.store.get(STORE_KEY.announcementReadMap)
      ])
      commonFoldersByRoot.value = readCommonFolders(folders)
      launchPreferences.value = readLaunchPreferences(preferences)
      if (isRecord(readMap)) {
        announcementReadMap.value = Object.fromEntries(
          Object.entries(readMap).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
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
    commonFoldersByRoot.value = readCommonFolders(await api.store.get(STORE_KEY.commonFolders))
  }

  async function setCurrentFolders(folders: CommonFolder[]): Promise<void> {
    const root = appStore.activeGameRoot
    if (!root) return
    const previous = commonFoldersByRoot.value
    commonFoldersByRoot.value = { ...previous, [root]: folders }
    try {
      await api.store.set(
        STORE_KEY.commonFolders,
        JSON.parse(JSON.stringify(commonFoldersByRoot.value))
      )
    } catch (error) {
      commonFoldersByRoot.value = previous
      throw error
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
    setLaunchPreference,
    markAnnouncementRead
  }
})
