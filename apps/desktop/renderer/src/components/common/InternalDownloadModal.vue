<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NIcon, NModal, NProgress, useMessage } from 'naive-ui'
import AppIcon from './AppIcon.vue'
import { api } from '../../api'
import { useAppStore } from '../../stores/app'
import type { DownloadIndexFailure, DownloadRetryInfo } from '@vamtidy/contracts'

/**
 * 依赖补全 · 内置下载器进度弹窗 —— 对齐 1.2.2 `InternalDownloadingModal`。
 *
 * 打开即调用 `download.varFiles`（原版语义：先选路径，再进本弹窗开始下载），
 * 进度、速度、ETA、当前文件、跳过/失败明细全部来自推送事件。
 */
const props = defineProps<{
  show: boolean
  urls: string[]
  filenames: string[]
  path: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  finished: []
}>()

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const total = ref(0)
const done = ref(0)
const percent = ref(0)
const speed = ref(0)
const eta = ref(0)
const messageText = ref('')
const currentFile = ref('')
const retrying = ref('')
const skipped = ref(0)
const failed = ref<DownloadIndexFailure[]>([])
const showDetails = ref(false)
const running = ref(false)
const closing = ref(false)

let unsubscribers: (() => void)[] = []
let runToken = 0

const inProgress = computed(() => total.value > 0 && done.value < total.value)
const progressStatus = computed(() => (inProgress.value ? undefined : 'success'))
const overallPercent = computed(() =>
  total.value > 0 ? Math.floor((done.value / total.value) * 100) : 0
)

function formatSpeed(kbps: number): string {
  if (kbps < 900) return t('pages.download.listSpeedKb', { n: kbps.toFixed(1) })
  return t('pages.download.listSpeedMb', { n: (kbps / 1024).toFixed(1) })
}

function formatEta(seconds: number): string {
  if (seconds <= 0) return ''
  if (seconds < 60) return t('pages.download.listTimeSeconds', { n: seconds })
  if (seconds < 3600) {
    return t('pages.download.listTimeMinutes', {
      m: Math.floor(seconds / 60),
      s: seconds % 60
    })
  }
  return t('pages.download.listTimeHours', {
    h: Math.floor(seconds / 3600),
    m: Math.floor((seconds % 3600) / 60)
  })
}

function reset(): void {
  total.value = 0
  done.value = 0
  percent.value = 0
  speed.value = 0
  eta.value = 0
  messageText.value = ''
  currentFile.value = ''
  retrying.value = ''
  skipped.value = 0
  failed.value = []
  showDetails.value = false
  running.value = false
  closing.value = false
}

function unsubscribe(): void {
  for (const stop of unsubscribers) stop()
  unsubscribers.length = 0
}

function subscribe(): void {
  unsubscribe()
  unsubscribers.push(
    api.download.onProgressIndex((value) => {
      done.value = Number(value) || 0
    }),
    api.download.onProgress((value) => {
      percent.value = Number(value) || 0
    }),
    api.download.onMessage((text) => {
      if (typeof text === 'string') messageText.value = text
    }),
    api.download.onSpeed((kbps) => {
      speed.value = Number(kbps) || 0
    }),
    api.download.onEta((seconds) => {
      eta.value = Number(seconds) || 0
    }),
    api.download.onFilename((filename) => {
      currentFile.value = String(filename)
    }),
    api.download.onRetrying((info: DownloadRetryInfo) => {
      retrying.value = t('pages.download.listRetrying', {
        attempt: info.attempt,
        max: info.maxRetries
      })
    }),
    api.download.onIndexFailed((failure) => {
      failed.value.push(failure)
      retrying.value = ''
    }),
    api.download.onSkipped(() => {
      skipped.value += 1
    }),
    api.download.onFinished(() => {
      done.value = total.value
      percent.value = 100
      retrying.value = ''
    })
  )
}

async function start(): Promise<void> {
  const token = ++runToken
  reset()
  if (props.urls.length === 0) {
    message.error(t('pages.download.listNoDownloadInfo'))
    emit('update:show', false)
    return
  }
  total.value = props.urls.length
  subscribe()
  running.value = true
  try {
    const result = await api.download.varFiles([...props.urls], props.path, [...props.filenames])
    if (token !== runToken) return
    done.value = total.value
    percent.value = 100
    if (result.failed > 0) {
      message.warning(
        t('pages.download.listPartial', { done: result.completed, failed: result.failed })
      )
    } else {
      message.success(t('pages.download.listDownloadComplete'))
    }
    running.value = false
    unsubscribe()
    void appStore.runLibrarySync(true).catch(() => undefined)
    emit('finished')
  } catch (error) {
    if (token === runToken && !closing.value) {
      message.error(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (token === runToken) {
      running.value = false
      unsubscribe()
    }
  }
}

async function close(): Promise<void> {
  if (closing.value) return
  closing.value = true
  runToken += 1
  try {
    if (running.value) {
      await api.download.cancel().catch(() => undefined)
      message.warning(t('pages.download.listCanceled'))
    }
  } finally {
    running.value = false
    unsubscribe()
    closing.value = false
    emit('update:show', false)
  }
}

async function openDownloadFolder(): Promise<void> {
  await api.path.openFolder(props.path).catch(() => undefined)
}

watch(
  () => props.show,
  (show) => {
    if (show) void start()
    else {
      runToken += 1
      unsubscribe()
    }
  },
  { immediate: true }
)

onUnmounted(() => {
  runToken += 1
  unsubscribe()
})
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.download.listInternalTitle')"
    :closable="false"
    :mask-closable="false"
    :close-on-esc="false"
    style="width: 600px; min-height: 250px"
  >
    <div class="internal-download">
      <p class="internal-download__total">
        {{ t('pages.download.listTotalProgress', { done, total }) }}
      </p>
      <NProgress
        type="line"
        :height="24"
        :border-radius="4"
        :percentage="overallPercent"
        :processing="inProgress"
        :status="progressStatus"
      />

      <template v-if="running">
        <div class="internal-download__line">
          <span>{{
            t('pages.download.listDownloadPercent', { percent: Math.round(percent) })
          }}</span>
          <span class="internal-download__muted">{{ messageText }}</span>
        </div>
        <div class="internal-download__meta">
          <span v-if="speed > 0">{{ formatSpeed(speed) }}</span>
          <span v-if="eta > 0" class="internal-download__muted">
            {{ t('pages.download.listRemaining', { time: formatEta(eta) }) }}
          </span>
        </div>
      </template>

      <NAlert v-if="retrying" type="warning" :bordered="false" class="internal-download__alert">
        {{ retrying }}
      </NAlert>

      <p v-if="running && currentFile" class="internal-download__line">
        <span>{{ t('pages.download.listDownloadingFile') }}</span>
        <span class="internal-download__muted">{{ currentFile }}</span>
      </p>

      <p v-if="skipped > 0" class="internal-download__muted">
        {{ t('pages.download.listSkipped', { n: skipped }) }}
      </p>

      <div v-if="failed.length > 0" class="internal-download__failures">
        <div class="internal-download__failures-head">
          <span class="internal-download__error">
            {{ t('pages.download.listFailedCount', { n: failed.length }) }}
          </span>
          <NButton text size="small" @click="showDetails = !showDetails">
            {{
              showDetails
                ? t('pages.download.listHideDetails')
                : t('pages.download.listShowDetails')
            }}
          </NButton>
        </div>
        <div v-if="showDetails" class="internal-download__failure-list">
          <div v-for="item in failed" :key="item.index" class="internal-download__failure">
            <div class="internal-download__failure-title">
              {{ t('pages.download.listFailedFile', { n: item.index + 1 }) }}
            </div>
            <div class="internal-download__failure-url">{{ item.url }}</div>
            <div class="internal-download__failure-error">{{ item.error }}</div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="internal-download__footer">
        <NButton :type="inProgress ? undefined : 'primary'" :loading="closing" @click="close">
          {{ t('pages.download.listClose') }}
        </NButton>
        <NButton @click="openDownloadFolder">
          <template #icon>
            <NIcon :size="14"><AppIcon name="folder" /></NIcon>
          </template>
          {{ t('pages.download.listOpenDownloadDir') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.internal-download {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.internal-download__total {
  margin: 0;
  font-size: 13px;
}

.internal-download__line {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 0;
  font-size: 13px;
}

.internal-download__muted {
  color: var(--vt-text-tertiary);
}

.internal-download__meta {
  display: flex;
  gap: 12px;
  font-size: 12px;
  color: var(--vt-text-secondary);
}

.internal-download__alert {
  margin-top: 4px;
}

.internal-download__failures {
  margin-top: 4px;
}

.internal-download__failures-head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.internal-download__error {
  color: var(--vt-error);
  font-size: 13px;
}

.internal-download__failure-list {
  max-height: 200px;
  margin-top: 8px;
  overflow-y: auto;
}

.internal-download__failure {
  margin-bottom: 6px;
  padding: 8px;
  background: rgb(232 128 128 / 12%);
  border-left: 3px solid var(--vt-error);
  border-radius: 4px;
}

.internal-download__failure-title {
  margin-bottom: 4px;
  font-size: 13px;
  font-weight: 500;
}

.internal-download__failure-url,
.internal-download__failure-error {
  font-size: 12px;
  color: var(--vt-text-secondary);
  word-break: break-all;
}

.internal-download__footer {
  display: flex;
  gap: 8px;
  justify-content: center;
}
</style>
