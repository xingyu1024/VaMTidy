import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMessage } from 'naive-ui'
import {
  BUILTIN_LAUNCH_FILES,
  LAUNCH_FILE_EXTENSIONS,
  selectLaunchFileName,
  type DirDetailEntry,
  type GameLaunchResult
} from '@vamtidy/contracts'
import { api } from '../api'
import { loadGameDirectory } from '../db/repositories'
import { useAppStore } from '../stores/app'
import { useStartStore } from '../stores/start'
import { joinRoot } from '../utils/path'

/**
 * 开始页启动逻辑（原版 `StartSetting` + `refreshStartVaMPath`）。
 *
 * 原版启动目标是**库根下的文件名**：配置里存 `start-setting-radio`（内置三项之一）
 * 与按库根的自定义文件列表；`resolveStartVaMPath` 把文件名拼回库根，
 * 配置项不属于内置也不是自定义项时退回 `DEFAULT_START_FILE`（`VaM.exe`）。
 * 自动探测只在没有保存过选择时用于给出初始值。
 */
export function useGameLaunch() {
  const { t } = useI18n()
  const appStore = useAppStore()
  const startStore = useStartStore()
  const message = useMessage()
  const entries = ref<DirDetailEntry[]>([])
  const autoFileName = ref('')
  const launching = ref(false)
  const loading = ref(false)
  let refreshVersion = 0

  /** 库根内可用于启动的文件名（自定义列表的来源）。 */
  const launchFileNames = computed(() =>
    entries.value
      .filter(
        (entry) =>
          !entry.isDirectory &&
          LAUNCH_FILE_EXTENSIONS.some((extension) => entry.name.toLowerCase().endsWith(extension))
      )
      .map((entry) => entry.name)
  )

  /** 弹窗里的「选择启动文件」：内置三项 + 用户加过的自定义项。 */
  const launchFileOptions = computed(() => {
    const custom = startStore.currentLaunchPreference.customFiles.filter(
      (name) => !(BUILTIN_LAUNCH_FILES as readonly string[]).includes(name)
    )
    return [...BUILTIN_LAUNCH_FILES, ...custom]
  })

  /**
   * 当前生效的启动文件名：已选且仍合法（内置项或自定义列表里）→ 自动探测 → 空。
   * 与原版 `resolveStartVaMPath` 一致：配置里的项失效时退回默认探测结果。
   */
  const selectedFileName = computed(() => {
    const preference = startStore.currentLaunchPreference
    const known =
      preference.fileName &&
      ((BUILTIN_LAUNCH_FILES as readonly string[]).includes(preference.fileName) ||
        preference.customFiles.includes(preference.fileName))
    return known ? preference.fileName : autoFileName.value
  })

  const targetPath = computed(() => {
    const root = appStore.activeGameRoot
    if (!root || !selectedFileName.value) return ''
    return joinRoot(root, selectedFileName.value)
  })

  async function refresh(): Promise<void> {
    const version = ++refreshVersion
    const root = appStore.activeGameRoot
    loading.value = true
    entries.value = []
    autoFileName.value = ''
    if (!root) {
      loading.value = false
      return
    }
    try {
      await startStore.hydrate()
      const list = (await api.fs.readDir(root)) as DirDetailEntry[]
      if (version !== refreshVersion) return
      entries.value = list
      // 「管理游戏本体」里保存的 VaM.exe 优先于按文件名猜测的默认项
      const stored = await loadGameDirectory(root).catch(() => undefined)
      if (version !== refreshVersion) return
      const names = list.filter((entry) => !entry.isDirectory).map((entry) => entry.name)
      const storedName = stored?.vamPath?.replace(/\\/g, '/').split('/').pop() ?? ''
      const storedExists = storedName && names.includes(storedName)
      const fileName = storedExists ? storedName : selectLaunchFileName(names)
      if (version === refreshVersion) autoFileName.value = fileName ?? ''
    } catch {
      if (version !== refreshVersion) return
      entries.value = []
      autoFileName.value = ''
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

  return {
    entries,
    launchFileNames,
    launchFileOptions,
    selectedFileName,
    targetPath,
    launching,
    loading,
    refresh,
    launch
  }
}
