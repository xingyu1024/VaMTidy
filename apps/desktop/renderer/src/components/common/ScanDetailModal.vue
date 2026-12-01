<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NDataTable,
  NList,
  NListItem,
  NModal,
  NProgress,
  NSpace,
  NSpin,
  NStep,
  NSteps,
  NText,
  useDialog,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import { useAppStore } from '../../stores/app'
import { clearPackageIndex } from '../../db/repositories'
import AppIcon from './AppIcon.vue'

/**
 * 后台扫描详情弹窗（1.2.2 的 `ScanDetailModal`）。
 *
 * 原版展示解析调度器的处理进度与日志；本仓的解析在 `var.parse` 里逐包完成，
 * 没有独立的解析器队列。这里保留原版的步骤条/进度/状态/资源库表格结构，
 * 数据取当前库根与 `syncState`，不伪造不存在的解析日志。
 */

interface RootRow {
  root: string
  status: string
  info: string
}

const appStore = useAppStore()
const { t } = useI18n()
const dialog = useDialog()
const message = useMessage()

const show = computed({
  get: () => appStore.showScanDetailModal,
  set: (value: boolean) => appStore.setShowScanDetailModal(value)
})

const task = computed(() =>
  appStore.backgroundTasks.find((item) => item.id === appStore.packageSyncTaskId)
)
const hasError = computed(() => task.value?.status === 'error')

/** 原版的步骤映射：扫描 -> 1，解析/依赖 -> 2，其余 -> 3。 */
const step = computed(() => {
  if (appStore.syncState.phase === 'scanning') return 1
  if (appStore.syncState.phase === 'dependencies') return 2
  if (hasError.value) return 1
  return 3
})

const progress = computed(() => {
  if (appStore.syncState.phase === 'idle' && appStore.lastLibrarySyncSummary) {
    const total = appStore.lastLibrarySyncSummary.total
    return { done: total, total }
  }
  return { done: appStore.syncState.done, total: appStore.syncState.total }
})

const percentage = computed(() =>
  progress.value.total > 0
    ? Math.round((progress.value.done / progress.value.total) * 100)
    : 0
)

const statusText = computed(() => {
  if (appStore.syncState.paused) return t('shell.scanDetail.statusPaused')
  if (hasError.value) return t('shell.scanDetail.statusFailed')
  if (appStore.syncState.phase === 'scanning') return t('shell.scanDetail.statusScanning')
  if (appStore.syncState.phase === 'dependencies') {
    return t('shell.scanDetail.statusDependencies')
  }
  return t('shell.scanDetail.statusIdle')
})

const currentText = computed(() => task.value?.message ?? t('shell.scanDetail.waiting'))

const rootRows = computed<RootRow[]>(() => {
  const busy = appStore.syncState.phase !== 'idle'
  return appStore.gameRoots.map((root) => {
    const active = root === appStore.activeGameRoot
    return {
      root,
      info: root,
      status: active
        ? appStore.syncState.paused
          ? t('shell.scanDetail.rowPaused')
          : busy
            ? t('shell.scanDetail.rowActive')
            : appStore.lastLibrarySyncSummary
              ? t('shell.scanDetail.rowDone')
              : t('shell.scanDetail.rowWaiting')
        : t('shell.scanDetail.rowWaiting')
    }
  })
})

const columns = computed<DataTableColumns<RootRow>>(() => [
  { title: t('shell.scanDetail.columnStatus'), key: 'status', width: 90 },
  {
    title: t('shell.scanDetail.columnLibrary'),
    key: 'root',
    ellipsis: { tooltip: true }
  },
  {
    title: t('shell.scanDetail.columnInfo'),
    key: 'info',
    width: 240,
    ellipsis: { tooltip: true }
  }
])

function rowKey(row: RootRow): string {
  return row.root
}

function rescan(): void {
  dialog.warning({
    title: t('shell.scanDetail.rescanTitle'),
    content: t('shell.scanDetail.rescanContent'),
    positiveText: t('shell.scanDetail.rescanPositive'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      if (!appStore.activeGameRoot) {
        message.warning(t('pages.start.noRoot'))
        return
      }
      try {
        appStore.cancelSync()
        await clearPackageIndex()
        await appStore.refreshDatabaseCount()
        message.success(t('shell.scanDetail.rescanSuccess'))
        await appStore.startLibrarySync(true)
      } catch (error) {
        console.error('[scan-detail] 重新扫描失败', error)
        message.error(t('shell.scanDetail.rescanFailed'))
      }
    }
  })
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    class="scan-detail-modal"
    :title="t('shell.scanDetail.title')"
    style="width: 800px; max-width: 90vw"
    :mask-closable="true"
  >
    <NSteps :current="step" status="process" size="small" style="margin-bottom: 24px">
      <NStep
        :title="t('shell.scanDetail.stepScan')"
        :description="t('shell.scanDetail.stepScanDesc')"
      />
      <NStep
        :title="t('shell.scanDetail.stepParse')"
        :description="t('shell.scanDetail.stepParseDesc')"
      />
      <NStep
        :title="t('shell.scanDetail.stepDone')"
        :description="t('shell.scanDetail.stepDoneDesc')"
      />
    </NSteps>

    <div v-if="step === 1">
      <NList v-if="appStore.gameRoots.length > 0" bordered>
        <NListItem v-for="root in appStore.gameRoots" :key="root">
          <template #prefix>
            <NSpin
              v-if="root === appStore.activeGameRoot && appStore.syncState.phase !== 'idle'"
              :size="14"
            />
            <AppIcon v-else name="folder" :size="16" />
          </template>
          <NText :depth="root === appStore.activeGameRoot ? 1 : 3">{{ root }}</NText>
        </NListItem>
      </NList>
      <NText v-else depth="3">{{ t('shell.scanDetail.noLibraries') }}</NText>

      <div class="scan-detail__hint">
        <NText v-if="hasError" type="error">{{ currentText }}</NText>
        <NText v-else-if="appStore.syncState.paused">{{ currentText }}</NText>
        <NText v-else depth="3">{{ t('shell.scanDetail.scanningDisk') }}</NText>
      </div>
    </div>

    <div v-else>
      <NProgress
        type="line"
        :percentage="percentage"
        indicator-placement="inside"
        :processing="appStore.syncState.phase !== 'idle' && !appStore.syncState.paused"
        :status="appStore.syncState.paused ? 'warning' : hasError ? 'error' : 'default'"
        :color="
          appStore.syncState.paused || hasError ? undefined : appStore.primaryColor
        "
        style="margin-bottom: 24px"
      />

      <NSpace vertical :size="16" style="margin-bottom: 16px">
        <div>
          <NText depth="3">{{ t('shell.scanDetail.overallStatus') }}</NText>
          <NText strong>{{ statusText }}</NText>
        </div>
        <div>
          <NText depth="3">{{ t('shell.scanDetail.progressLabel') }}</NText>
          <NText strong>{{ progress.done }} / {{ progress.total }}</NText>
        </div>
        <div>
          <NText depth="3">{{ t('shell.scanDetail.errorsSkipped') }}</NText>
          <NText strong>
            {{ appStore.lastLibrarySyncSummary?.failed ?? '—' }} /
            {{ appStore.lastLibrarySyncSummary?.skipped ?? '—' }}
          </NText>
        </div>
      </NSpace>

      <div v-if="step === 2" class="scan-detail__current">
        <NText depth="3">{{ t('shell.scanDetail.currentProcessing') }}</NText>
        <NText class="scan-detail__current-text" ellipsis>{{ currentText }}</NText>
      </div>

      <NDataTable
        :columns="columns"
        :data="rootRows"
        :max-height="200"
        size="small"
        :row-key="rowKey"
      >
        <template #empty>
          <NText depth="3">{{ t('shell.scanDetail.noLibraries') }}</NText>
        </template>
      </NDataTable>
    </div>

    <template #footer>
      <NSpace justify="end">
        <NButton @click="rescan">{{ t('shell.scanDetail.rescan') }}</NButton>
        <NButton
          v-if="appStore.syncState.paused"
          type="primary"
          @click="appStore.resumeSync()"
        >
          {{ t('shell.scanDetail.resumeScan') }}
        </NButton>
        <NButton
          v-else-if="appStore.canPauseSync"
          type="warning"
          @click="appStore.pauseSync()"
        >
          {{ t('shell.scanDetail.pauseScan') }}
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.scan-detail__hint {
  margin-top: 16px;
}

.scan-detail__current {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
  min-width: 0;
}

.scan-detail__current-text {
  min-width: 0;
}
</style>
