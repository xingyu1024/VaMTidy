<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NInputNumber, NModal, NSpin, useMessage } from 'naive-ui'
import { api } from '../../api'

/**
 * 依赖补全 · 浏览器批量下载 —— 对齐 1.2.2 `BrowserDownloadingModal`。
 *
 * 原版把 Hub 下载链接每隔 N 秒分批交给默认浏览器打开，本进程只维护
 * 批次/倒计时状态；真正的下载进度由浏览器负责，因此这里没有文件进度条。
 */
const props = defineProps<{
  show: boolean
  urls: string[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

const { t } = useI18n()
const message = useMessage()

const intervalSeconds = ref(15)
const batchSize = ref(5)
const remaining = ref(10)
const running = ref(false)
const paused = ref(false)
const indexStart = ref(0)
const indexEnd = ref(0)
const closing = ref(false)

let unsubscribers: (() => void)[] = []

const total = computed(() => props.urls.length)

function resetState(): void {
  remaining.value = intervalSeconds.value
  running.value = false
  paused.value = false
  indexStart.value = 1
  indexEnd.value = Math.min(batchSize.value, total.value)
}

function unsubscribe(): void {
  for (const stop of unsubscribers) stop()
  unsubscribers.length = 0
}

function subscribe(): void {
  unsubscribe()
  unsubscribers.push(
    api.download.onBatchDownloaded((progress) => {
      indexStart.value = progress.indexStart
      indexEnd.value = progress.indexEnd
    }),
    api.download.onCountdownTick((tick) => {
      remaining.value = tick.remaining
    }),
    api.download.onBrowserComplete(() => {
      running.value = false
      paused.value = false
      resetState()
      message.success(t('pages.download.listDownloadComplete'))
    })
  )
}

async function startOrResume(): Promise<void> {
  if (running.value) return
  running.value = true
  if (paused.value) {
    paused.value = false
    await api.download.resume().catch(() => undefined)
    return
  }
  remaining.value = intervalSeconds.value
  indexStart.value = 1
  indexEnd.value = Math.min(batchSize.value, total.value)
  try {
    await api.download.start({
      urls: [...props.urls],
      intervalSeconds: intervalSeconds.value,
      batchSize: batchSize.value
    })
  } catch (error) {
    running.value = false
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function pause(): Promise<void> {
  if (!running.value) return
  running.value = false
  paused.value = true
  await api.download.pause().catch(() => undefined)
}

async function reset(): Promise<void> {
  running.value = false
  paused.value = false
  await api.download.stop().catch(() => undefined)
  resetState()
}

async function close(): Promise<void> {
  if (closing.value) return
  closing.value = true
  try {
    running.value = false
    paused.value = false
    await api.download.stop().catch(() => undefined)
    resetState()
    unsubscribe()
    emit('update:show', false)
  } finally {
    closing.value = false
  }
}

async function skipWait(): Promise<void> {
  await api.download.skip().catch(() => undefined)
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      resetState()
      subscribe()
    } else {
      unsubscribe()
    }
  },
  { immediate: true }
)

watch(intervalSeconds, (value) => {
  if (!running.value) remaining.value = value
})

watch(batchSize, (value) => {
  if (!running.value && total.value > 0) {
    indexEnd.value = Math.min(value, total.value)
  }
})

onUnmounted(() => {
  unsubscribe()
  void api.download.stop().catch(() => undefined)
})
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.download.listAutoTitle', { n: total })"
    :closable="false"
    :mask-closable="false"
    :close-on-esc="false"
    style="width: 600px"
  >
    <div class="browser-download">
      <div class="browser-download__row">
        <span>{{ t('pages.download.listInterval') }}</span>
        <NInputNumber
          v-model:value="intervalSeconds"
          :min="1"
          style="max-width: 100px"
        />
        <span class="browser-download__hint">
          {{ t('pages.download.listIntervalHint', { n: intervalSeconds }) }}
        </span>
      </div>

      <div class="browser-download__row">
        <span>{{ t('pages.download.listBatch') }}</span>
        <NInputNumber
          v-model:value="batchSize"
          :min="1"
          :max="30"
          style="max-width: 100px"
        />
        <span class="browser-download__hint">
          {{ t('pages.download.listBatchHint', { n: batchSize }) }}
        </span>
      </div>

      <div class="browser-download__row">
        <span>
          {{
            t('pages.download.listCurrentRange', {
              start: indexStart,
              end: indexEnd
            })
          }}
        </span>
        <span v-if="indexEnd >= total" class="browser-download__hint">
          {{ t('pages.download.listWaitEnd', { n: remaining }) }}
        </span>
        <span v-else class="browser-download__hint">
          {{ t('pages.download.listWaitNext', { n: remaining }) }}
        </span>
        <NButton v-if="running" size="small" @click="skipWait">
          {{ t('pages.download.listSkipWait') }}
        </NButton>
      </div>

      <NAlert type="info" :bordered="false">
        {{ t('pages.download.listBrowserSaveHint') }}
      </NAlert>
    </div>

    <template #footer>
      <div class="browser-download__footer">
        <NButton v-if="!running" type="success" @click="startOrResume">
          {{ t('pages.download.listStart') }}
        </NButton>
        <NButton v-else type="error" @click="pause">
          {{ t('pages.download.listPause') }}
        </NButton>
        <NButton secondary @click="reset">
          {{ t('pages.download.listReset') }}
        </NButton>
        <NButton secondary :loading="closing" @click="close">
          {{ t('pages.download.listClose') }}
        </NButton>
        <NSpin v-if="running" :size="14" />
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.browser-download {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.browser-download__row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  font-size: 13px;
}

.browser-download__hint {
  color: var(--vt-text-tertiary);
}

.browser-download__footer {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: center;
}
</style>
