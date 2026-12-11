<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NModal, NRadio, NSpace, NText, useMessage } from 'naive-ui'
import { CONFIG_LAUNCH_FILE } from '@vamtidy/contracts'
import { useAppStore } from '../../stores/app'
import { useStartStore } from '../../stores/start'
import { api } from '../../api'
import { joinRoot } from '../../utils/path'

/**
 * 「启动设置」弹窗（原版 `StartSetting`）。
 *
 * 1.2.2 实测（CDP 直连，1200×800 / 浅色）：
 * - `n-modal preset=card`、**400 宽、min-height 250**、无边框（`bordered: false`）、
 *   可关闭（标题右侧 ×），标题「启动设置」18/500。
 * - 内容 `n-space vertical gap 16`：
 *   1) **单选组**（`n-radio-group` + 竖排 gap 12）两块：
 *      「选择启动文件」（标题 14px + 三个内置项 `VaM.exe` /
 *      `VaM (Desktop Mode).bat` / `VaM (OpenVR).bat`，radio 竖排换行 gap 8）
 *      与「自定义启动文件」（下面列自定义项，空时显示「暂无内容」）；
 *   2) `n-button` 默认「打开 VaM (Config).bat」——点击在资源管理器打开库根下该文件；
 *   3) `n-button` 默认「手动添加启动文件」——选一个可执行文件并加入自定义列表。
 * - **无底部按钮**：选 radio 即写入 `start-setting-radio` 并立刻生效（选点即存）。
 * - 配置键按库根：自定义列表存 `start-setting-custom-radiogroup-ios-<库根 id>`。
 */

const props = defineProps<{
  show: boolean
  /** 内置三项 + 已添加的自定义项（radio 选项）。 */
  options: readonly string[]
  /** 库根内可用的启动文件名（手动添加时的候选校验）。 */
  availableFiles: readonly string[]
  /** 当前生效的启动文件名。 */
  selected: string
}>()

const emit = defineEmits<{ 'update:show': [value: boolean]; saved: [] }>()

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()
const startStore = useStartStore()

const builtinOptions = computed(() => props.options.slice(0, 3))
const customOptions = computed(() => props.options.slice(3))
const saving = ref(false)
const picked = ref('')

watch(
  () => props.show,
  (show) => {
    if (show) picked.value = props.selected
  }
)

/** 选点即存：与原版 radio 的 onChange 一致，没有确认按钮。 */
async function selectFile(fileName: string): Promise<void> {
  if (saving.value) return
  picked.value = fileName
  saving.value = true
  try {
    await startStore.setLaunchPreference({
      fileName,
      customFiles: [...startStore.currentLaunchPreference.customFiles]
    })
    emit('saved')
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}

async function openConfigFile(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  message.info(t('pages.start.launchSettings.opening'))
  try {
    await api.path.openFile(joinRoot(root, CONFIG_LAUNCH_FILE))
  } catch {
    message.error(t('pages.start.launchSettings.openFailed'))
  }
}

async function addCustomFile(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  const pickedPath = (await api.path.selectFile([
    { name: 'Launcher', extensions: ['exe', 'bat', 'cmd'] }
  ])) as string | null
  if (typeof pickedPath !== 'string' || !pickedPath) return
  const fileName = pickedPath.replace(/\\/g, '/').split('/').pop() ?? ''
  // 本仓按「库根 + 文件名」记录启动目标（主进程启动要过库根守卫），
  // 因此只接受库根第一层的启动文件；原版存绝对路径，可指向任意位置。
  const inRoot = props.availableFiles.some((name) => name.toLowerCase() === fileName.toLowerCase())
  if (!fileName || !inRoot) {
    message.error(t('pages.start.launchSettings.outsideRoot'))
    return
  }
  if (props.options.includes(fileName)) return
  try {
    await startStore.setLaunchPreference({
      fileName,
      customFiles: [...startStore.currentLaunchPreference.customFiles, fileName]
    })
    emit('saved')
  } catch {
    message.error(t('pages.start.launchSettings.addFailed'))
  }
}

/** 原版每个自定义项右侧一颗 tiny 红色「删除」：删掉该项，选中态回落到内置默认项。 */
async function removeCustomFile(fileName: string): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    const customFiles = startStore.currentLaunchPreference.customFiles.filter(
      (item) => item !== fileName
    )
    const next =
      startStore.currentLaunchPreference.fileName === fileName
        ? { fileName: '', customFiles }
        : { fileName: startStore.currentLaunchPreference.fileName, customFiles }
    await startStore.setLaunchPreference(next)
    if (picked.value === fileName) picked.value = ''
    emit('saved')
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :bordered="false"
    class="launch-settings"
    style="width: min(400px, calc(100vw - 48px)); min-height: 250px"
    :title="t('pages.start.launchSettings.label')"
    @update:show="emit('update:show', $event)"
  >
    <!-- 原版内容区一个 n-space 竖排 gap 16：两块单选 + 两颗默认按钮，无 footer -->
    <NSpace vertical :size="16">
      <!-- 原版 `n-radio-group` 内两个子块之间 12 -->
      <NSpace vertical :size="12">
        <NSpace vertical :size="4">
          <NText>{{ t('pages.start.launchSettings.selectLabel') }}</NText>
          <!-- Naive 的横向 space 数组是 [横向, 纵向]，原版 gap: 8px 12px -->
          <NSpace :size="[12, 8]">
            <NRadio
              v-for="option in builtinOptions"
              :key="option"
              :checked="picked === option"
              :value="option"
              @update:checked="selectFile(option)"
            >
              {{ option }}
            </NRadio>
          </NSpace>
        </NSpace>

        <NSpace vertical :size="4">
          <NText>{{ t('pages.start.launchSettings.customLabel') }}</NText>
          <NSpace v-if="customOptions.length > 0" vertical :size="8">
            <div v-for="option in customOptions" :key="option" class="launch-settings__custom">
              <NRadio
                :checked="picked === option"
                :value="option"
                @update:checked="selectFile(option)"
              >
                {{ option }}
              </NRadio>
              <NButton text type="error" size="tiny" @click.stop="removeCustomFile(option)">
                {{ t('pages.start.launchSettings.delete') }}
              </NButton>
            </div>
          </NSpace>
          <NText v-else depth="3">{{ t('pages.start.launchSettings.empty') }}</NText>
        </NSpace>
      </NSpace>

      <div>
        <NButton @click="openConfigFile">{{ t('pages.start.launchSettings.openConfig') }}</NButton>
      </div>
      <div>
        <NButton @click="addCustomFile">{{ t('pages.start.launchSettings.addManual') }}</NButton>
      </div>
    </NSpace>
  </NModal>
</template>

<style scoped>
/* 原版自定义项：radio + 右侧 tiny 红色「删除」（gap 8，等高 22） */
.launch-settings__custom {
  display: flex;
  gap: 8px;
  align-items: center;
  min-height: 22px;
}
</style>
