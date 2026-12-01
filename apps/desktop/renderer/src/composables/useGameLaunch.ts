import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMessage } from 'naive-ui'
import {
  LAUNCH_FILE_EXTENSIONS,
  selectLaunchFileName,
  type DirDetailEntry,
  type GameLaunchResult
} from '@vamtidy/contracts'
import { api } from '../api'
import { useAppStore } from '../stores/app'
import { useStartStore } from '../stores/start'
import { joinRoot } from '../utils/path'

export function useGameLaunch() {
  const { t } = useI18n()
  const appStore = useAppStore()
  const startStore = useStartStore()
  const message = useMessage()
  const entries = ref<DirDetailEntry[]>([])
  const autoTargetPath = ref('')
  const launching = ref(false)
  const loading = ref(false)
  let refreshVersion = 0

  const availableFiles = computed(() =>
    entries.value.filter(
      (entry) =>
        !entry.isDirectory &&
        LAUNCH_FILE_EXTENSIONS.some((extension) => entry.name.toLowerCase().endsWith(extension))
    )
  )
  const targetPath = computed(() => {
    const preference = startStore.currentLaunchPreference
    if (preference.mode === 'custom') return preference.customPath
    return autoTargetPath.value
  })

  async function refresh(): Promise<void> {
    const version = ++refreshVersion
    const root = appStore.activeGameRoot
    loading.value = true
    entries.value = []
    autoTargetPath.value = ''
    if (!root) {
      loading.value = false
      return
    }
    try {
      await startStore.hydrate()
      const list = (await api.fs.readDir(root)) as DirDetailEntry[]
      if (version !== refreshVersion) return
      entries.value = list
      const fileName = selectLaunchFileName(
        list.filter((entry) => !entry.isDirectory).map((entry) => entry.name)
      )
      if (fileName) {
        const target = joinRoot(root, fileName)
        if (version === refreshVersion) autoTargetPath.value = target
      }
    } catch {
      if (version !== refreshVersion) return
      entries.value = []
      autoTargetPath.value = ''
    } finally {
      if (version === refreshVersion) loading.value = false
    }
  }

  async function launch(): Promise<GameLaunchResult | null> {
    if (launching.value) return null
    if (!appStore.activeGameRoot) {
      message.error(t('pages.start.noRoot'))
      return null
    }
    launching.value = true
    try {
      await refresh()
      if (!targetPath.value) {
        message.error(t('pages.start.launchMissing'))
        return null
      }
      const result = (await api.game.launch({
        root: appStore.activeGameRoot,
        targetPath: targetPath.value
      })) as GameLaunchResult
      message.success(t('pages.start.launchStarted'))
      return result
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error))
      return null
    } finally {
      launching.value = false
    }
  }

  watch(
    () => appStore.activeGameRoot,
    () => void refresh(),
    { immediate: true }
  )

  return { availableFiles, targetPath, launching, loading, refresh, launch }
}
