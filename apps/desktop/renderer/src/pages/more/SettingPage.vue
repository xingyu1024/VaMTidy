<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NIcon,
  NInputNumber,
  NRadio,
  NRadioGroup,
  NSelect,
  NSwitch,
  useDialog,
  useMessage
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import SettingsCard from '../../components/common/SettingsCard.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import {
  clearCollections,
  clearDemandIndex,
  clearPackageIndex,
  clearPresetIndex
} from '../../db/repositories'
import { api } from '../../api'
import {
  STORE_KEY,
  normalizeDependencyScanMode,
  type DependencyScanMode,
  type LocaleCode
} from '@vamtidy/contracts'

/**
 * 设置。
 *
 * 视觉按 1.2.2 实测表单卡重做：卡片圆角 4px、分组头部 13px/600、
 * 行内「标签左 + 控件右」、说明 12px 次要色。替代 Naive NCard bordered 观感。
 */

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

/** 正在清空哪一段（按钮 loading）；同时只允许一个。 */
const clearing = ref<'packages' | 'presets' | 'demand' | 'collections' | null>(null)
/** 原版「基础设置」第一项：无图模式（模糊所有缩略图）。 */
const noImageMode = ref(false)
/** 原版「网络设置」：线路 A / B（本仓两线路都走同一白名单，仅记录选择）。 */
const networkLine = ref<'a' | 'b'>('a')

const checkUpdateOnStart = ref(true)
const concurrency = ref(3)
const speedLimit = ref(0)
const preciseDependencies = ref<DependencyScanMode>('fallback')

const dependencyModeOptions = computed(() => [
  { label: t('pages.setting.dependencyModeOff'), value: 'off' as const },
  { label: t('pages.setting.dependencyModeFallback'), value: 'fallback' as const },
  { label: t('pages.setting.dependencyModeFull'), value: 'full' as const }
])

const localeOptions = computed(() => [
  { label: '简体中文', value: 'zh-CN' },
  { label: 'English', value: 'en-US' }
])

/**
 * 清空包索引（1.2.2 的 `clearPackageDatabase`）。
 *
 * 回归（alignment-plan A8）：这块原先的按钮绑 `appStore.hydrate()`——
 * **hydrate 只读配置，什么都没清**，配文案还写着「本仓无独立解析数据库」，
 * 而实际已有 5 个 IndexedDB 库。现在真的清、并且清完自动重扫。
 */
function clearPackages(): void {
  dialog.warning({
    title: t('pages.setting.clearPackages'),
    content: t('pages.setting.clearConfirm'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      clearing.value = 'packages'
      try {
        await clearPackageIndex()
        await appStore.refreshDatabaseCount()
        // 清空后立即重扫，与 1.2.2「清空并重扫」一致
        await appStore.startLibrarySync(true)
        message.success(t('pages.setting.clearDone'))
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
      } finally {
        clearing.value = null
      }
      return true
    }
  })
}

function clearPresets(): void {
  dialog.warning({
    title: t('pages.setting.clearPresets'),
    content: t('pages.setting.clearConfirm'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      clearing.value = 'presets'
      try {
        await clearPresetIndex()
        message.success(t('pages.setting.clearDone'))
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
      } finally {
        clearing.value = null
      }
      return true
    }
  })
}

/** 清空按需启动数据库（原版数据管理的第三颗按钮）。 */
function clearDemand(): void {
  dialog.warning({
    title: t('pages.setting.clearDemand'),
    content: t('pages.setting.clearConfirm'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      clearing.value = 'demand'
      try {
        await clearDemandIndex()
        message.success(t('pages.setting.clearDone'))
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
      } finally {
        clearing.value = null
      }
      return true
    }
  })
}

function clearCollectionsData(): void {
  dialog.warning({
    title: t('pages.setting.clearCollections'),
    content: t('pages.setting.clearConfirm'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      clearing.value = 'collections'
      try {
        await clearCollections()
        await clearDemandIndex()
        message.success(t('pages.setting.clearDone'))
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
      } finally {
        clearing.value = null
      }
      return true
    }
  })
}

onMounted(async () => {
  try {
    const onStart = await api.store.get(STORE_KEY.checkUpdateOnStart)
    if (typeof onStart === 'boolean') checkUpdateOnStart.value = onStart
    const c = await api.store.get(STORE_KEY.downloadConcurrency)
    if (typeof c === 'number') concurrency.value = c
    const s = await api.store.get(STORE_KEY.downloadSpeedLimitKBps)
    if (typeof s === 'number') speedLimit.value = s
    const p = await api.store.get(STORE_KEY.preciseDependenciesMode)
    preciseDependencies.value = normalizeDependencyScanMode(p)
    const noImage = await api.store.get(STORE_KEY.noImageMode)
    if (typeof noImage === 'boolean') noImageMode.value = noImage
    const line = await api.store.get(STORE_KEY.netLine)
    if (line === 'b') networkLine.value = 'b'
  } catch {
    // 使用默认值
  }
})

async function persist(): Promise<void> {
  try {
    await api.store.set(STORE_KEY.checkUpdateOnStart, checkUpdateOnStart.value)
    await api.store.set(STORE_KEY.downloadConcurrency, concurrency.value)
    await api.store.set(STORE_KEY.downloadSpeedLimitKBps, speedLimit.value)
    await api.settings.setPreciseDependenciesMode(preciseDependencies.value)
    await api.store.set(STORE_KEY.noImageMode, noImageMode.value)
    await api.store.set(STORE_KEY.netLine, networkLine.value)
    // 无图模式立即作用于全局（CSS 变量 + html 属性，缩略图统一 blur）
    document.documentElement.dataset.noImage = noImageMode.value ? 'on' : 'off'
    message.success(t('common.save'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function onLocale(value: LocaleCode): Promise<void> {
  await appStore.setLocale(value)
}

/**
 * 恢复默认设置（既有能力，U26 重排时被漏掉）。
 *
 * 只重置偏好，不动任何文件与索引：语言回中文、检查更新开、并发 3、限速 0、
 * 依赖模式回「部分开启」、无图模式关、线路回 A。
 */
async function resetDefaults(): Promise<void> {
  try {
    await appStore.setLocale('zh-CN')
    checkUpdateOnStart.value = true
    concurrency.value = 3
    speedLimit.value = 0
    preciseDependencies.value = 'fallback'
    noImageMode.value = false
    networkLine.value = 'a'
    await persist()
    message.success(t('pages.setting.resetDefaultsDone'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

const openingLogs = ref(false)

/** 打开本地日志目录（原版「日志与诊断」的等价入口，主进程已有通道）。 */
async function openLogs(): Promise<void> {
  openingLogs.value = true
  try {
    await api.app.openLogsFolder()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    openingLogs.value = false
  }
}
</script>

<template>
  <section class="setting-page">
    <PageTitle :title="t('pages.setting.title')">
      <template #actions>
        <NButton type="primary" size="small" @click="persist">{{ t('common.save') }}</NButton>
      </template>
    </PageTitle>

    <div class="setting-page__body">
      <!-- 基础设置（原版 992×414）：无图模式 / 精确依赖模式（三态 radio）/ 日志与诊断 -->
      <SettingsCard :title="t('pages.setting.basic')">
        <div class="field">
          <div class="field__text">
            <div class="field__label">{{ t('pages.setting.noImageMode') }}</div>
            <div class="field__hint">{{ t('pages.setting.noImageModeHint') }}</div>
          </div>
          <NSwitch v-model:value="noImageMode" size="small" />
        </div>

        <div class="field field--column">
          <div class="field__text">
            <div class="field__label">{{ t('pages.setting.preciseDependencies') }}</div>
          </div>
          <NRadioGroup v-model:value="preciseDependencies" class="dep-modes">
            <label v-for="opt in dependencyModeOptions" :key="opt.value" class="dep-mode">
              <NRadio :value="opt.value" size="small">{{ opt.label }}</NRadio>
              <span class="dep-mode__hint">{{
                t(
                  `pages.setting.dependencyMode${opt.value === 'off' ? 'Off' : opt.value === 'fallback' ? 'Fallback' : 'Full'}Hint`
                )
              }}</span>
            </label>
          </NRadioGroup>
        </div>

        <div class="field">
          <div class="field__text">
            <div class="field__label">{{ t('pages.setting.logAndDiag') }}</div>
            <div class="field__hint">{{ t('pages.setting.logAndDiagHint') }}</div>
          </div>
          <NButton size="small" secondary :loading="openingLogs" @click="openLogs">
            <template #icon
              ><NIcon :size="16"><AppIcon name="folder" /></NIcon
            ></template>
            {{ t('pages.setting.openLogs') }}
          </NButton>
        </div>
      </SettingsCard>

      <!-- 网络设置（原版 992×93）：选择线路 A / B + 说明 -->
      <SettingsCard :title="t('pages.setting.network')">
        <div class="field field--inline">
          <span class="field__label">{{ t('pages.setting.lineLabel') }}</span>
          <NRadioGroup v-model:value="networkLine" size="small">
            <NRadio value="a">{{ t('pages.setting.lineA') }}</NRadio>
            <NRadio value="b">{{ t('pages.setting.lineB') }}</NRadio>
          </NRadioGroup>
          <span class="field__hint field__hint--inline">{{ t('pages.setting.lineHint') }}</span>
        </div>
      </SettingsCard>

      <!-- 数据管理（原版 992×143）：说明 + 四个清空按钮一行 -->
      <SettingsCard :title="t('pages.setting.dataManagement')">
        <p class="field__hint setting-desc">{{ t('pages.setting.dataManagementHint') }}</p>
        <div class="setting-page__data-actions">
          <NButton size="small" secondary :loading="clearing === 'packages'" @click="clearPackages">
            {{ t('pages.setting.clearPackages') }}
          </NButton>
          <NButton size="small" secondary :loading="clearing === 'presets'" @click="clearPresets">
            {{ t('pages.setting.clearPresets') }}
          </NButton>
          <NButton size="small" secondary :loading="clearing === 'demand'" @click="clearDemand">
            {{ t('pages.setting.clearDemand') }}
          </NButton>
          <NButton
            size="small"
            secondary
            :loading="clearing === 'collections'"
            @click="clearCollectionsData"
          >
            {{ t('pages.setting.clearCollections') }}
          </NButton>
        </div>
      </SettingsCard>

      <!-- 通用与下载（原版无对应卡；本仓既有配置项保留，排在最末） -->
      <SettingsCard :title="t('pages.setting.general')">
        <div class="field">
          <span class="field__label">{{ t('pages.setting.language') }}</span>
          <NSelect
            :value="appStore.locale"
            :options="localeOptions"
            size="small"
            style="width: 180px"
            @update:value="onLocale"
          />
        </div>
        <div class="field">
          <span class="field__label">{{ t('pages.setting.checkUpdateOnStart') }}</span>
          <NSwitch v-model:value="checkUpdateOnStart" size="small" />
        </div>
        <div class="field">
          <span class="field__label">{{ t('pages.setting.concurrency') }}</span>
          <NInputNumber
            v-model:value="concurrency"
            :min="1"
            :max="10"
            size="small"
            style="width: 120px"
          />
        </div>
        <div class="field">
          <span class="field__label">{{ t('pages.setting.speedLimit') }}</span>
          <NInputNumber
            v-model:value="speedLimit"
            :min="0"
            :step="128"
            size="small"
            style="width: 160px"
          />
        </div>
      </SettingsCard>

      <!-- 恢复默认设置（只重置偏好，不动文件与索引） -->
      <SettingsCard :title="t('pages.setting.resetDefaults')">
        <div class="field">
          <div class="field__text">
            <div class="field__label">{{ t('pages.setting.resetDefaults') }}</div>
            <div class="field__hint">{{ t('pages.setting.resetDefaultsHint') }}</div>
          </div>
          <NButton size="small" secondary @click="resetDefaults">
            <template #icon
              ><NIcon :size="16"><AppIcon name="refresh" /></NIcon
            ></template>
            {{ t('pages.setting.resetDefaults') }}
          </NButton>
        </div>
      </SettingsCard>
    </div>
  </section>
</template>

<style scoped>
.setting-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.setting-page__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  width: 100%;
  min-height: 0;
  overflow: auto;
}

.setting-page__body > .settings-card {
  flex: none;
}

/* 行：标签左 + 控件右，行间分隔 */
.field {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-2-5) 0;
  border-bottom: 1px solid var(--vt-divider);
}

.field:first-child {
  padding-top: 0;
}

.field:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.field--top {
  align-items: flex-start;
}

.field--column {
  flex-direction: column;
  gap: var(--vt-space-3);
  align-items: stretch;
}

.dep-modes {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.dep-mode {
  display: flex;
  gap: var(--vt-space-3);
  align-items: baseline;
}

.dep-mode__hint {
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.field__text {
  min-width: 0;
}

.field__label {
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-primary);
}

.field__hint {
  margin-top: 2px;
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.setting-desc {
  margin: 0 0 var(--vt-space-3);
}

/* 原版「数据管理」四个清空按钮同一行（原版 111/124/152/124 宽） */
.setting-page__data-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
}

/* 原版「网络设置」单行：标签 + 两个 radio + 说明 */
.field--inline {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.field__hint--inline {
  margin-left: var(--vt-space-2);
}
</style>
