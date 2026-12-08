<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NIcon,
  NModal,
  NRadio,
  NRadioGroup,
  NSpin,
  NTag,
  useMessage
} from 'naive-ui'
import AppIcon from './AppIcon.vue'
import { api } from '../../api'
import { formatBytes } from '../../utils/format'
import {
  isDependencySatisfied,
  isOutdatedLatestDependency
} from '../../utils/preset-dependencies'
import { useAppStore } from '../../stores/app'
import type { HubPackageInfo } from '@vamtidy/contracts'

/**
 * 下载清单（原版 `DownloadPackagesModal`）。
 *
 * 两种入口共用同一套下载方式与进度：
 * - 依赖补全：传 `dependencies`，先与已安装包做版本比较，再查 Hub；
 * - 指定包下载：传 `packages`（搜索结果里已带下载地址），不再二次查询。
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

interface DependencyRow {
  name: string
  hubFilename: string
  downloadUrl: string
  size: number
  available: boolean
}

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const resolving = ref(false)
const downloading = ref(false)
const lookupFailed = ref(false)
const rows = ref<DependencyRow[]>([])
const method = ref<'internal' | 'browser'>('internal')
let resolveToken = 0

const explicit = computed(() => Array.isArray(props.packages) && props.packages.length > 0)
const downloadable = computed(() => rows.value.filter((row) => row.available))
const totalSize = computed(() =>
  downloadable.value.reduce((sum, row) => sum + (Number.isFinite(row.size) ? row.size : 0), 0)
)

function close(): void {
  if (downloading.value) return
  emit('update:show', false)
}

function packageRows(): DependencyRow[] {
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

async function resolveDependencies(): Promise<void> {
  const token = ++resolveToken
  rows.value = []
  lookupFailed.value = false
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
    rows.value = names
      .map((name, index): DependencyRow | null => {
        const info = infos[index] ?? null
        const available = Boolean(
          info && info.filename !== 'null' && info.downloadUrl && info.downloadUrl !== 'null'
        )
        if (isDependencySatisfied(name, installed)) {
          if (!available || !isOutdatedLatestDependency(name, installed, info!.filename)) {
            return null
          }
        }
        return {
          name,
          hubFilename: available ? info!.filename : name,
          downloadUrl: available ? info!.downloadUrl : '',
          size: Number(info?.file_size) || 0,
          available
        }
      })
      .filter((row): row is DependencyRow => row !== null)
  } finally {
    if (token === resolveToken) resolving.value = false
  }
}

watch(
  () => props.show,
  (show) => {
    if (show) void resolveDependencies()
  }
)

async function startDownload(): Promise<void> {
  const urls = downloadable.value.map((row) => row.downloadUrl)
  if (urls.length === 0 || downloading.value) return

  if (method.value === 'browser') {
    downloading.value = true
    try {
      const started = await api.download.start({ urls, intervalSeconds: 15, batchSize: 5 })
      message.success(t('pages.download.listBrowserStarted', { n: started.total }))
      downloading.value = false
      close()
    } catch (error) {
      downloading.value = false
      message.error(error instanceof Error ? error.message : String(error))
    }
    return
  }

  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  downloading.value = true
  try {
    const result = await api.download.varFiles(urls, `${root.replace(/[\\/]+$/, '')}/AddonPackages`)
    if (result.completed > 0) {
      message.success(t('pages.download.listDone', { n: result.completed }))
      await appStore.runLibrarySync(true).catch(() => undefined)
    }
    if (result.failed > 0) {
      message.warning(
        t('pages.download.listPartial', { done: result.completed, failed: result.failed })
      )
    }
    downloading.value = false
    close()
  } catch (error) {
    downloading.value = false
    message.error(error instanceof Error ? error.message : String(error))
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.download.listTitle')"
    :mask-closable="false"
    :closable="!downloading"
    style="width: 500px"
    @update:show="(value: boolean) => !downloading && emit('update:show', value)"
  >
    <NSpin :show="resolving">
      <div class="deps-modal">
        <div class="deps-modal__size-block">
          <p class="deps-modal__label">{{ t('pages.download.listSize') }}</p>
          <p class="deps-modal__size vt-num">{{ formatBytes(totalSize) }}</p>
          <p class="deps-modal__summary">
            {{
              explicit
                ? t('pages.download.listPackageSummary', {
                    n: rows.length,
                    m: downloadable.length
                  })
                : t('pages.download.listDependencySummary', {
                    n: rows.length,
                    m: downloadable.length
                  })
            }}
          </p>
          <p v-if="!resolving && rows.length > 0 && downloadable.length === 0" class="deps-modal__muted">
            {{ t('pages.download.listNone') }}
          </p>
          <p v-if="lookupFailed" class="deps-modal__muted">
            {{ t('pages.download.listLookupFailed') }}
          </p>
        </div>

        <ul v-if="rows.length > 0" class="deps-modal__list">
          <li v-for="row in rows" :key="row.name" class="deps-modal__row">
            <span class="deps-modal__name" :title="row.hubFilename">{{ row.hubFilename }}</span>
            <NTag size="small" :bordered="false" :type="row.available ? 'success' : 'default'">
              {{
                row.available
                  ? t('pages.download.listReady')
                  : t('pages.download.listUnavailable')
              }}
            </NTag>
          </li>
        </ul>

        <div class="deps-modal__method">
          <span class="deps-modal__label">{{ t('pages.download.listMethod') }}</span>
          <NRadioGroup v-model:value="method" :disabled="downloading">
            <NRadio value="internal">{{ t('pages.download.listInternal') }}</NRadio>
            <NRadio value="browser">{{ t('pages.download.listBrowser') }}</NRadio>
          </NRadioGroup>
        </div>

        <p v-if="downloading" class="deps-modal__progress">
          <NIcon :size="14"><AppIcon name="download" /></NIcon>
          {{ t('pages.download.listDownloading') }}
        </p>
      </div>
    </NSpin>

    <template #footer>
      <div class="deps-modal__footer">
        <NButton secondary :disabled="downloading" @click="close">
          {{ t('pages.download.listCancel') }}
        </NButton>
        <NButton
          type="primary"
          :loading="downloading"
          :disabled="resolving || downloadable.length === 0"
          @click="startDownload"
        >
          <template #icon><NIcon :size="14"><AppIcon name="download" /></NIcon></template>
          {{ t('pages.download.listStart') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.deps-modal {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 140px;
}

.deps-modal__size-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.deps-modal__label {
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.deps-modal__size {
  margin: 0;
  font-size: 40px;
  font-weight: 600;
  line-height: 1.15;
  color: transparent;
  background: linear-gradient(90deg, var(--vt-primary), #7a3df2);
  background-clip: text;
  -webkit-background-clip: text;
}

.deps-modal__summary {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.deps-modal__muted {
  margin: 0;
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.deps-modal__list {
  max-height: 200px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.deps-modal__row {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.deps-modal__row:last-child {
  border-bottom: 0;
}

.deps-modal__name {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.deps-modal__method {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.deps-modal__progress {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.deps-modal__footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
