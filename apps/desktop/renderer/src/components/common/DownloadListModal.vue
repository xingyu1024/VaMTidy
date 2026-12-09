<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NAlert,
  NButton,
  NCheckbox,
  NIcon,
  NModal,
  NRadio,
  NRadioGroup,
  NSpin,
  useMessage
} from 'naive-ui'
import AppIcon from './AppIcon.vue'
import BrowserDownloadModal from './BrowserDownloadModal.vue'
import InternalDownloadModal from './InternalDownloadModal.vue'
import { api } from '../../api'
import { formatBytes } from '../../utils/format'
import { missingDownloadDependencies } from '../../utils/preset-dependencies'
import { STORE_KEY, type HubPackageInfo } from '@vamtidy/contracts'

/**
 * 下载清单（原版 `DownloadPackagesModal` / `InfoModal`）。
 *
 * 两种入口共用同一套「下载方式 → 路径/浏览器确认 → 下载」流程：
 * - 依赖补全：传 `dependencies`，按原版 `DownloadUtil.getFilenamesLake` 口径
 *   与已安装包比较，只把真正缺失且 Hub 可下载的包放进清单；
 * - 指定包下载：传 `packages`（搜索结果里已带下载地址），不再二次查询。
 *
 * 下载动作拆成两个独立弹窗，对齐原版：
 * - 内置下载器：600 宽进度弹窗，展示总进度 / 速度 / ETA / 失败明细；
 * - 浏览器下载：600 宽批次弹窗，可调间隔与批量，支持暂停/重置/跳过等待。
 */

export interface DownloadListPackage {
  filename: string
  downloadUrl: string
  fileSize?: string | number
}

const props = defineProps<{
  show: boolean
  dependencies?: string[]
  installed?: ReadonlySet<string>
  packages?: DownloadListPackage[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

interface DownloadRow {
  name: string
  hubFilename: string
  downloadUrl: string
  size: number
  available: boolean
}

const { t } = useI18n()
const message = useMessage()

const resolving = ref(false)
const lookupFailed = ref(false)
const rows = ref<DownloadRow[]>([])
const method = ref<'internal' | 'browser'>('internal')
const agreed = ref(false)
const savePath = ref('')
const internalOpen = ref(false)
const browserOpen = ref(false)
let resolveToken = 0

/** `packages` 显式传入即为「指定包下载」；否则按依赖补全处理。 */
const explicit = computed(() => props.packages !== undefined)
const downloadable = computed(() => rows.value.filter((row) => row.available))
const totalSize = computed(() =>
  downloadable.value.reduce((sum, row) => sum + (Number.isFinite(row.size) ? row.size : 0), 0)
)
const downloadUrls = computed(() => downloadable.value.map((row) => row.downloadUrl))
const downloadFilenames = computed(() => downloadable.value.map((row) => row.hubFilename))
const startDisabled = computed(
  () =>
    resolving.value ||
    downloadable.value.length === 0 ||
    (explicit.value && method.value === 'browser' && !agreed.value)
)
const startLabel = computed(() =>
  explicit.value && method.value === 'browser'
    ? t('pages.download.listNext')
    : t('pages.download.listStart')
)
const summaryText = computed(() =>
  explicit.value
    ? t('pages.download.listPackageSummary', {
        n: rows.value.length,
        m: downloadable.value.length
      })
    : t('pages.download.listDependencySummary', {
        n: rows.value.length,
        m: downloadable.value.length
      })
)

function close(): void {
  emit('update:show', false)
}

function packageRows(): DownloadRow[] {
  return (props.packages ?? []).map((item) => ({
    name: item.filename,
    hubFilename: item.filename,
    downloadUrl: item.downloadUrl,
    size: Number(item.fileSize) || 0,
    available: Boolean(item.downloadUrl && item.downloadUrl !== 'null')
  }))
}

async function lookupInfos(names: string[]): Promise<(HubPackageInfo | null)[]> {
  const out: (HubPackageInfo | null)[] = []
  for (let offset = 0; offset < names.length; offset += 500) {
    const chunk = names.slice(offset, offset + 500)
    try {
      const infos = await api.download.info(chunk)
      if (!infos) {
        lookupFailed.value = true
        out.push(...chunk.map(() => null))
      } else {
        out.push(...infos)
      }
    } catch {
      lookupFailed.value = true
      out.push(...chunk.map(() => null))
    }
  }
  return out
}

async function resolveRows(): Promise<void> {
  const token = ++resolveToken
  rows.value = []
  lookupFailed.value = false
  resolving.value = false
  if (explicit.value) {
    rows.value = packageRows()
    return
  }

  const installed = props.installed ?? new Set<string>()
  const names = [...new Set((props.dependencies ?? []).map((name) => name.trim()).filter(Boolean))]
  if (names.length === 0) return

  resolving.value = true
  try {
    const infos = await lookupInfos(names)
    if (token !== resolveToken) return
    const missing = missingDownloadDependencies(names, installed, infos)
    rows.value = missing.map(({ name, info }) => {
      const available = Boolean(
        info && info.filename !== 'null' && info.downloadUrl && info.downloadUrl !== 'null'
      )
      return {
        name,
        hubFilename: info && info.filename !== 'null' ? info.filename : name,
        downloadUrl: available ? info!.downloadUrl : '',
        size: Number(info?.file_size) || 0,
        available
      }
    })
    if (lookupFailed.value) message.error(t('pages.download.listLookupFailed'))
  } finally {
    if (token === resolveToken) resolving.value = false
  }
}

async function loadSavePath(): Promise<void> {
  try {
    const value = await api.store.get(STORE_KEY.downloadDependencySavePath)
    savePath.value = typeof value === 'string' ? value : ''
  } catch {
    savePath.value = ''
  }
}

async function choosePath(): Promise<void> {
  try {
    const dir = await api.path.selectFolder()
    if (!dir) return
    savePath.value = dir
    await api.store.set(STORE_KEY.downloadDependencySavePath, dir)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function openHub(): Promise<void> {
  await api.system.openUrl('https://hub.virtamate.com/').catch(() => undefined)
}

function startDownload(): void {
  if (resolving.value) return
  if (downloadable.value.length === 0) {
    message.warning(t('pages.download.listNoDownloadable'))
    return
  }
  if (method.value === 'internal') {
    if (!savePath.value) {
      message.warning(t('pages.download.listNoPath'))
      return
    }
    internalOpen.value = true
  } else {
    browserOpen.value = true
  }
  emit('update:show', false)
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      void resolveRows()
      void loadSavePath()
    }
  },
  { immediate: true }
)
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.download.listTitle')"
    :mask-closable="false"
    :style="{ width: explicit ? '600px' : '500px' }"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <NSpin :show="resolving">
      <div class="download-list">
        <div class="download-list__size-block">
          <span class="download-list__label">
            {{ explicit ? t('pages.download.listTotalSize') : t('pages.download.listSize') }}
          </span>
          <p v-if="resolving || totalSize > 0" class="download-list__size vt-num">
            {{ formatBytes(totalSize) }}
          </p>
          <p v-else class="download-list__size-empty">{{ t('pages.download.listNone') }}</p>
          <p class="download-list__summary">{{ summaryText }}</p>
        </div>

        <div v-if="!resolving && downloadable.length > 0" class="download-list__items">
          <div
            v-for="row in downloadable"
            :key="row.name"
            class="download-list__item"
            :title="row.hubFilename"
          >
            {{ row.hubFilename }}
          </div>
        </div>

        <div class="download-list__method">
          <div class="download-list__method-head">
            <span class="download-list__label">{{ t('pages.download.listMethod') }}</span>
            <NRadioGroup v-model:value="method">
              <NRadio value="internal">{{ t('pages.download.listInternal') }}</NRadio>
              <NRadio value="browser">{{ t('pages.download.listBrowser') }}</NRadio>
            </NRadioGroup>
          </div>

          <div v-if="method === 'internal'" class="download-list__path">
            <NButton size="small" @click="choosePath">
              {{ t('pages.download.listSavePath') }}
            </NButton>
            <span class="download-list__path-text" :title="savePath">
              {{ savePath || t('pages.download.listPathPlaceholder') }}
            </span>
          </div>

          <div v-else class="download-list__browser">
            <NAlert
              :title="t('pages.download.listBrowserStepsTitle')"
              :type="agreed ? 'success' : 'info'"
              :bordered="false"
            >
              {{ t('pages.download.listBrowserSteps') }}
            </NAlert>
            <div class="download-list__browser-actions">
              <NButton size="small" @click="openHub">
                {{ t('pages.download.listOpenHub') }}
              </NButton>
              <NCheckbox v-model:checked="agreed">
                {{ t('pages.download.listAgree') }}
              </NCheckbox>
            </div>
          </div>
        </div>
      </div>
    </NSpin>

    <template #footer>
      <div class="download-list__footer">
        <NButton secondary @click="close">{{ t('pages.download.listCancel') }}</NButton>
        <NButton
          type="primary"
          :disabled="startDisabled"
          @click="startDownload"
        >
          <template #icon>
            <NIcon :size="14"><AppIcon name="download" /></NIcon>
          </template>
          {{ startLabel }}
        </NButton>
      </div>
    </template>
  </NModal>

  <InternalDownloadModal
    v-model:show="internalOpen"
    :urls="downloadUrls"
    :filenames="downloadFilenames"
    :path="savePath"
  />
  <BrowserDownloadModal v-model:show="browserOpen" :urls="downloadUrls" />
</template>

<style scoped>
.download-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 140px;
}

.download-list__size-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.download-list__label {
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.download-list__size {
  margin: 0;
  font-size: 40px;
  font-weight: 600;
  line-height: 1.15;
  color: transparent;
  background: linear-gradient(90deg, #3a7df2 7%, #ff5194 100%);
  background-clip: text;
  -webkit-background-clip: text;
}

.download-list__size-empty {
  margin: 0;
  font-size: 40px;
  line-height: 1.15;
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.download-list__summary {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.download-list__items {
  max-height: 200px;
  padding: 8px 12px;
  overflow-y: auto;
  background: var(--vt-bg-sunken);
  border-radius: var(--vt-radius-sm);
}

.download-list__item {
  overflow: hidden;
  font-size: 13px;
  line-height: 24px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.download-list__method {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.download-list__method-head {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}

.download-list__path {
  display: flex;
  gap: 12px;
  align-items: center;
}

.download-list__path-text {
  max-width: 70%;
  overflow: hidden;
  font-size: 12px;
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.download-list__browser {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.download-list__browser-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  justify-content: center;
}

.download-list__footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
