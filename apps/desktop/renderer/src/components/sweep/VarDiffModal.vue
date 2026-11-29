<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NDataTable, NModal, NSelect, NTag } from 'naive-ui'
import type { LibraryVarFile, VarDiffEntry, VarDiffResult } from '@vamtidy/contracts'
import { api } from '../../api'

/**
 * VAR 内容差异对比弹窗（P4，capability-design.md §3）。
 *
 * 原版在清理页选中组内两个文件后自动对比前两个；本仓清理页是
 * 「保留项选择」模型，改为组行「对比」按钮进入弹窗，A/B 可换选（D-22）。
 * 结果语义与原版一致：仅B有 / 仅A有 / 有修改 / 未变化，
 * 内容条目全等但文件体积不同时提示「差异可能来自 ZIP 打包方式」。
 */

const props = defineProps<{
  show: boolean
  files: LibraryVarFile[]
}>()

const emit = defineEmits<{ 'update:show': [value: boolean] }>()

const { t } = useI18n()

const pathA = ref<string | null>(null)
const pathB = ref<string | null>(null)
const result = ref<VarDiffResult | null>(null)
const loading = ref(false)
const error = ref('')
const filter = ref<'all' | 'added' | 'removed' | 'modified'>('all')
let requestSeq = 0

const fileOptions = computed(() =>
  props.files.map((file) => ({ label: `${file.fileName} · ${file.dir}`, value: file.filePath }))
)

const rows = computed<VarDiffEntry[]>(() => {
  const current = result.value
  if (!current) return []
  if (filter.value === 'added') return current.added
  if (filter.value === 'removed') return current.removed
  if (filter.value === 'modified') return current.modified
  return [...current.added, ...current.removed, ...current.modified].sort((a, b) =>
    a.path.localeCompare(b.path)
  )
})

const hasContentDiff = computed(() => {
  const summary = result.value?.summary
  if (!summary) return false
  return summary.addedCount + summary.removedCount + summary.modifiedCount > 0
})

/**
 * 内容条目全等时区分「打包差异」与「完全一致」：优先用扫描哈希
 * （同尺寸不同字节也能分辨），无哈希时退回文件体积比较。
 */
const sameBytes = computed(() => {
  const a = props.files.find((file) => file.filePath === pathA.value)
  const b = props.files.find((file) => file.filePath === pathB.value)
  if (a?.hash && b?.hash) return a.hash === b.hash
  const current = result.value
  return current !== null && current.fileSizeA === current.fileSizeB
})

const packagingOnly = computed(
  () => result.value !== null && !hasContentDiff.value && !sameBytes.value
)
const fullyIdentical = computed(
  () => result.value !== null && !hasContentDiff.value && sameBytes.value
)

const filterOptions = computed(() => {
  const summary = result.value?.summary
  return [
    {
      label: `${t('pages.sweep.diff.filterAll')} (${summary ? summary.addedCount + summary.removedCount + summary.modifiedCount : 0})`,
      value: 'all'
    },
    {
      label: `${t('pages.sweep.diff.statusAdded')} (${summary?.addedCount ?? 0})`,
      value: 'added'
    },
    {
      label: `${t('pages.sweep.diff.statusRemoved')} (${summary?.removedCount ?? 0})`,
      value: 'removed'
    },
    {
      label: `${t('pages.sweep.diff.statusModified')} (${summary?.modifiedCount ?? 0})`,
      value: 'modified'
    }
  ]
})

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function statusLabel(status: VarDiffEntry['status']): string {
  if (status === 'added') return t('pages.sweep.diff.statusAdded')
  if (status === 'removed') return t('pages.sweep.diff.statusRemoved')
  return t('pages.sweep.diff.statusModified')
}

function statusType(status: VarDiffEntry['status']): 'success' | 'error' | 'warning' {
  if (status === 'added') return 'success'
  if (status === 'removed') return 'error'
  return 'warning'
}

function sizeText(row: VarDiffEntry): string {
  if (row.status === 'added') return formatBytes(row.sizeB)
  if (row.status === 'removed') return formatBytes(row.sizeA)
  return `${formatBytes(row.sizeA)} → ${formatBytes(row.sizeB)}`
}

const columns = computed(() => [
  {
    title: t('pages.sweep.diff.colStatus'),
    key: 'status',
    width: 96,
    render: (row: VarDiffEntry) =>
      h(NTag, { size: 'small', bordered: false, type: statusType(row.status) }, { default: () => statusLabel(row.status) })
  },
  {
    title: t('pages.sweep.diff.colPath'),
    key: 'path',
    ellipsis: { tooltip: true },
    render: (row: VarDiffEntry) => h('span', { class: 'var-diff__path' }, row.path)
  },
  {
    title: t('pages.sweep.diff.colSize'),
    key: 'size',
    width: 150,
    render: (row: VarDiffEntry) => h('span', { class: 'vt-num' }, sizeText(row))
  }
])

async function run(): Promise<void> {
  if (!pathA.value || !pathB.value) return
  const seq = ++requestSeq
  loading.value = true
  error.value = ''
  try {
    const next = (await api.capsule.varDiffEntries(pathA.value, pathB.value)) as VarDiffResult
    if (seq === requestSeq) result.value = next
  } catch (err) {
    if (seq === requestSeq) {
      result.value = null
      error.value = err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

function swap(): void {
  const previous = pathA.value
  pathA.value = pathB.value
  pathB.value = previous
}

watch(
  () => props.show,
  (open) => {
    if (open) {
      pathA.value = props.files[0]?.filePath ?? null
      pathB.value = props.files[1]?.filePath ?? null
      filter.value = 'all'
      void run()
    } else {
      requestSeq += 1
      result.value = null
      error.value = ''
      loading.value = false
    }
  }
)

watch([pathA, pathB], () => {
  if (props.show) void run()
})
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.sweep.diff.title')"
    class="var-diff"
    @update:show="emit('update:show', $event)"
  >
    <div class="var-diff__pickers">
      <label class="var-diff__picker">
        <span class="var-diff__picker-label">{{ t('pages.sweep.diff.sideA') }}</span>
        <NSelect v-model:value="pathA" size="small" :options="fileOptions" />
      </label>
      <NButton size="small" secondary class="var-diff__swap" @click="swap">
        {{ t('pages.sweep.diff.swap') }}
      </NButton>
      <label class="var-diff__picker">
        <span class="var-diff__picker-label">{{ t('pages.sweep.diff.sideB') }}</span>
        <NSelect v-model:value="pathB" size="small" :options="fileOptions" />
      </label>
    </div>

    <NAlert v-if="error" type="error" :title="t('pages.sweep.diff.failed')" class="var-diff__alert">
      {{ error }}
    </NAlert>

    <template v-if="result">
      <div class="var-diff__summary">
        <span class="var-diff__stat var-diff__stat--added">
          {{ t('pages.sweep.diff.statusAdded') }}
          <strong class="vt-num">{{ result.summary.addedCount }}</strong>
        </span>
        <span class="var-diff__stat var-diff__stat--removed">
          {{ t('pages.sweep.diff.statusRemoved') }}
          <strong class="vt-num">{{ result.summary.removedCount }}</strong>
        </span>
        <span class="var-diff__stat var-diff__stat--modified">
          {{ t('pages.sweep.diff.statusModified') }}
          <strong class="vt-num">{{ result.summary.modifiedCount }}</strong>
        </span>
        <span class="var-diff__stat">
          {{ t('pages.sweep.diff.summaryUnchanged') }}
          <strong class="vt-num">{{ result.summary.unchangedCount }}</strong>
        </span>
        <span class="var-diff__entries vt-num">
          {{ t('pages.sweep.diff.entryCount', { a: result.totalA, b: result.totalB }) }}
        </span>
      </div>

      <NAlert v-if="packagingOnly" type="info" class="var-diff__alert">
        {{ t('pages.sweep.diff.identicalContent') }}
      </NAlert>
      <NAlert v-else-if="fullyIdentical" type="success" class="var-diff__alert">
        {{ t('pages.sweep.diff.fullyIdentical') }}
      </NAlert>

      <div v-if="hasContentDiff" class="var-diff__filter">
        <NSelect v-model:value="filter" size="small" :options="filterOptions" />
      </div>

      <NDataTable
        v-if="hasContentDiff"
        :columns="columns"
        :data="rows"
        :bordered="false"
        :loading="loading"
        size="small"
        :max-height="320"
        virtual-scroll
        class="var-diff__table"
      />
    </template>

    <div v-else-if="loading" class="var-diff__loading">
      {{ t('pages.sweep.diff.loading') }}
    </div>

    <template #footer>
      <div class="var-diff__footer">
        <span class="var-diff__hint">{{ t('pages.sweep.diff.crcHint') }}</span>
        <NButton size="small" @click="emit('update:show', false)">{{ t('common.close') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.var-diff {
  width: min(920px, calc(100vw - 48px));
}

.var-diff__pickers {
  display: flex;
  gap: var(--vt-space-2);
  align-items: flex-end;
  margin-bottom: var(--vt-space-3);
}

.var-diff__picker {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-1);
  min-width: 0;
}

.var-diff__picker-label {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.var-diff__swap {
  flex-shrink: 0;
}

.var-diff__alert {
  margin-bottom: var(--vt-space-3);
}

.var-diff__summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  margin-bottom: var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.var-diff__stat strong {
  margin-left: 4px;
  font-size: var(--vt-font-size-lg);
}

.var-diff__stat--added strong {
  color: var(--vt-success);
}

.var-diff__stat--removed strong {
  color: var(--vt-error);
}

.var-diff__stat--modified strong {
  color: var(--vt-warning);
}

.var-diff__entries {
  margin-left: auto;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.var-diff__filter {
  width: 180px;
  margin-bottom: var(--vt-space-2);
}

.var-diff__path {
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
}

.var-diff__loading {
  padding: var(--vt-space-5) 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
  text-align: center;
}

.var-diff__footer {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.var-diff__hint {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>