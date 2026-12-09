<script setup lang="ts">
import { computed, h, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDataTable, NProgress, NSelect, NTag, type DataTableColumns } from 'naive-ui'
import { ERROR_CODE, type DuplicateGroup, type VarDiffBatchItem } from '@vamtidy/contracts'
import { api } from '../../api'

/**
 * 批量差异对比（alignment-plan B6）。
 *
 * 回归：`capsule.varDiffEntriesBatch` 早已实现并有单测，但**没有任何页面
 * 消费它**——清理页只能一组一组点「对比」。这里把所选组一次性批量对比，
 * 并按状态筛选，正是原版的「按差异筛选分组」。
 *
 * 上限 500 组（与主进程 `varDiffEntriesBatch` 的守卫一致）；每组失败会以
 * `{ error }` 返回，不打断其余组。
 */

const props = defineProps<{
  groups: DuplicateGroup[]
}>()

const { t } = useI18n()

const running = ref(false)
const canceling = ref(false)
const canceled = ref(false)
const sessionId = ref('')
const error = ref('')
const results = ref<BatchRow[]>([])
/** O-4：主进程每组完成时推 `{ scope: 'varDiff', done, total }`（D-21）。 */
const progress = ref<{ done: number; total: number } | null>(null)

const percent = computed(() =>
  progress.value && progress.value.total > 0
    ? Math.round((progress.value.done / progress.value.total) * 100)
    : null
)

// 与下载页共用 push.download.message；只认 varDiff 作用域，字符串文案直接忽略。
const unsubscribeProgress = api.download.onMessage((payload) => {
  if (typeof payload !== 'object' || payload === null) return
  const message = payload as { scope?: unknown; done?: unknown; total?: unknown }
  if (message.scope !== 'varDiff') return
  if (typeof message.done !== 'number' || typeof message.total !== 'number') return
  progress.value = { done: message.done, total: message.total }
})

onBeforeUnmount(() => unsubscribeProgress())

interface BatchRow {
  id: string
  packageName: string
  status: 'identical' | 'packaging' | 'content-diff' | 'error'
  added: number
  removed: number
  modified: number
  fileCount: number
  sizeBytes: number
  message: string
}

const MAX_GROUPS = 500

/** 只对比有 ≥2 个成员的组（单个文件无可对比）。 */
const candidates = computed(() => props.groups.filter((group) => group.files.length >= 2))

const statusOptions = computed(() => [
  { label: t('pages.sweep.batch.all'), value: 'all' },
  { label: t('pages.sweep.batch.contentDiff'), value: 'content-diff' },
  { label: t('pages.sweep.batch.packaging'), value: 'packaging' },
  { label: t('pages.sweep.batch.identical'), value: 'identical' },
  { label: t('pages.sweep.batch.error'), value: 'error' }
])
const statusFilter = ref<string>('all')

const filtered = computed(() =>
  statusFilter.value === 'all'
    ? results.value
    : results.value.filter((row) => row.status === statusFilter.value)
)

function toRow(group: DuplicateGroup, item: VarDiffBatchItem): BatchRow {
  const base = {
    id: group.id,
    packageName: group.packageName,
    fileCount: group.files.length,
    sizeBytes: group.files.reduce((sum, file) => sum + file.size, 0)
  }
  if ('error' in item) {
    return { ...base, status: 'error', added: 0, removed: 0, modified: 0, message: item.error }
  }
  const diff = item.summary.addedCount + item.summary.removedCount + item.summary.modifiedCount
  if (diff > 0) {
    return {
      ...base,
      status: 'content-diff',
      added: item.summary.addedCount,
      removed: item.summary.removedCount,
      modified: item.summary.modifiedCount,
      message: ''
    }
  }
  // 条目全等：体积相同才算完全一致，否则只是打包差异
  const sameSize = item.fileSizeA === item.fileSizeB
  return {
    ...base,
    status: sameSize ? 'identical' : 'packaging',
    added: 0,
    removed: 0,
    modified: 0,
    message: ''
  }
}

function statusTag(row: BatchRow) {
  const map = {
    'content-diff': { type: 'warning' as const, label: t('pages.sweep.batch.contentDiff') },
    packaging: { type: 'info' as const, label: t('pages.sweep.batch.packaging') },
    identical: { type: 'success' as const, label: t('pages.sweep.batch.identical') },
    error: { type: 'error' as const, label: t('pages.sweep.batch.error') }
  }
  const entry = map[row.status]
  return h(
    NTag,
    { size: 'small', type: entry.type, bordered: false },
    { default: () => entry.label }
  )
}

const columns = computed<DataTableColumns<BatchRow>>(() => [
  { title: t('pages.sweep.batch.package'), key: 'packageName', ellipsis: { tooltip: true } },
  { title: t('pages.sweep.batch.status'), key: 'status', width: 130, render: statusTag },
  {
    title: t('pages.sweep.batch.counts'),
    key: 'counts',
    width: 170,
    render: (row) =>
      row.status === 'error' ? row.message : `+${row.added} / -${row.removed} / ~${row.modified}`
  },
  {
    title: t('pages.sweep.batch.files'),
    key: 'fileCount',
    width: 90,
    render: (row) => String(row.fileCount)
  }
])

async function run(): Promise<void> {
  const targets = candidates.value.slice(0, MAX_GROUPS)
  if (targets.length === 0) return
  const id = crypto.randomUUID()
  sessionId.value = id
  running.value = true
  canceled.value = false
  error.value = ''
  results.value = []
  progress.value = { done: 0, total: Math.min(targets.length, MAX_GROUPS) }
  try {
    // 每组取前两个文件对比（组内保留项由用户在列表里另选）
    const pairs: [string, string][] = targets.map((group) => [
      group.files[0].filePath,
      group.files[1].filePath
    ])
    const batch = await api.capsule.varDiffEntriesBatch(pairs, id)
    results.value = targets.map((group, index) => toRow(group, batch[index]))
  } catch (caught) {
    if ((caught as { code?: string }).code === ERROR_CODE.aborted) {
      canceled.value = true
    } else {
      error.value = caught instanceof Error ? caught.message : String(caught)
    }
  } finally {
    running.value = false
    canceling.value = false
    sessionId.value = ''
    progress.value = null
  }
}

async function cancel(): Promise<void> {
  const id = sessionId.value
  if (!running.value || !id) return
  canceling.value = true
  try {
    await api.capsule.cancelVarDiffBatch(id)
  } catch {
    // 批次可能刚好结束；run() 的 finally 会清理按钮状态。
  } finally {
    canceling.value = false
  }
}
</script>

<template>
  <div class="batch-diff">
    <div class="batch-diff__bar">
      <NButton
        size="small"
        :loading="running"
        :disabled="candidates.length === 0 || running"
        @click="run"
      >
        {{ t('pages.sweep.batch.run') }}
      </NButton>
      <NButton size="small" secondary :loading="canceling" :disabled="!running" @click="cancel">
        {{ t('pages.sweep.batch.cancel') }}
      </NButton>
      <span class="batch-diff__hint vt-num">
        {{ t('pages.sweep.batch.candidates', { n: candidates.length }) }}
      </span>
      <div class="batch-diff__spacer" />
      <NSelect
        v-model:value="statusFilter"
        size="small"
        class="batch-diff__filter"
        :options="statusOptions"
        :disabled="results.length === 0"
      />
    </div>

    <div v-if="running" class="batch-diff__progress">
      <NProgress type="line" :percentage="percent ?? 0" :show-indicator="false" :height="6" />
      <span v-if="progress" class="batch-diff__progress-text vt-num">
        {{ progress.done }} / {{ progress.total }}
      </span>
    </div>

    <p v-if="error" class="batch-diff__error">{{ error }}</p>
    <p v-else-if="canceled" class="batch-diff__hint">{{ t('pages.sweep.batch.canceled') }}</p>
    <NDataTable
      v-else-if="filtered.length > 0"
      :columns="columns"
      :data="filtered"
      :row-key="(row: BatchRow) => row.id"
      size="small"
      :bordered="false"
      :max-height="360"
      virtual-scroll
    />
    <p v-else class="batch-diff__hint">
      {{ results.length === 0 ? t('pages.sweep.batch.idle') : t('pages.sweep.batch.none') }}
    </p>
  </div>
</template>

<style scoped>
.batch-diff {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.batch-diff__bar {
  display: flex;
  align-items: center;
  gap: var(--vt-space-2);
}

.batch-diff__spacer {
  flex: 1;
}

.batch-diff__filter {
  width: 160px;
}

.batch-diff__hint {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.batch-diff__progress {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.batch-diff__progress :deep(.n-progress) {
  flex: 1;
}

.batch-diff__progress-text {
  flex: none;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.batch-diff__error {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-error);
}
</style>
