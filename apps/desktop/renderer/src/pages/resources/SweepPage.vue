<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NButton, NCheckbox, NTabPane, NTabs, NTag, useDialog, useMessage } from 'naive-ui'
import type { DuplicateGroup, LibraryVarFile } from '@vamtidy/contracts'
import {
  collectDuplicateDeletionPaths,
  setDuplicateKeeper
} from '@vamtidy/vam-formats'
import PageTitle from '../../components/common/PageTitle.vue'
import SplitPageLayout from '../../components/common/SplitPageLayout.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import TaskProgress from '../../components/common/TaskProgress.vue'
import VarDiffModal from '../../components/sweep/VarDiffModal.vue'
import { useAppStore } from '../../stores/app'
import { useLibraryStore } from '../../stores/library'
import { api } from '../../api'

/**
 * 清理工具（原版 sweep）。
 *
 * 结构差异（docs/parity/ui-ux-design.md O-2）：原版把「扫描选项 / 结果 /
 * 准备删除」三步挤在一屏，需上下滚动才能确认「将删什么」。这里改为
 * 左栏扫描选项 + 右侧结果 + 常驻底部汇总，扫描全程无需滚动即可看清。
 *
 * 视觉按 1.2.2 实测对齐：列表行为 morph-item（padding 6px 12px、底边分隔、
 * 计数 22px/700）；展开后的候选文件为 occurrence-item 卡片（圆角 6px、
 * padding 12px 16px、悬停主色边框）。
 *
 * 数据来自当前库根的递归 VAR 扫描；默认最新版本优先，用户可为每组
 * 改选保留项。删除前再次复核，确保同包名至少保留一个副本。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const libraryStore = useLibraryStore()
const dialog = useDialog()
const message = useMessage()

const scanOldVersions = ref(true)
const checkDependencies = ref(true)
const activeTab = ref<'duplicate' | 'unused' | 'old' | 'morph'>('duplicate')

const scanned = ref(false)
const deleting = ref(false)

const groups = computed<DuplicateGroup[]>(() =>
  libraryStore.result?.root === appStore.activeGameRoot ? libraryStore.result.groups : []
)
const scanning = computed(() => libraryStore.scanning)
const progress = computed(() => libraryStore.progress)
const progressPercent = computed(() =>
  progress.value.total && progress.value.total > 0
    ? Math.round((progress.value.done / progress.value.total) * 100)
    : null
)
const selectedIds = ref<string[]>([])
const expandedIds = ref<string[]>([])

/** 差异对比弹窗：组行「对比」进入，A/B 默认取组内前两个文件（D-22）。 */
const diffGroup = ref<DuplicateGroup | null>(null)
const showDiff = ref(false)

function openDiff(group: DuplicateGroup): void {
  diffGroup.value = group
  showDiff.value = true
}

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))
const fileByPath = computed(() => new Map(libraryStore.result?.files.map((file) => [file.filePath, file])))
const deletionPaths = computed(() => {
  try {
    return collectDuplicateDeletionPaths(
      groups.value,
      selectedIds.value,
      libraryStore.result?.files ?? [],
      checkDependencies.value
    )
  } catch {
    return []
  }
})
const selectedFileCount = computed(() => deletionPaths.value.length)
const selectedBytes = computed(() =>
  deletionPaths.value.reduce((sum, path) => sum + (fileByPath.value.get(path)?.size ?? 0), 0)
)

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function isSelected(id: string): boolean {
  return selectedIds.value.includes(id)
}

function toggleSelected(id: string): void {
  selectedIds.value = isSelected(id)
    ? selectedIds.value.filter((x) => x !== id)
    : [...selectedIds.value, id]
}

function isExpanded(id: string): boolean {
  return expandedIds.value.includes(id)
}

function toggleExpanded(id: string): void {
  expandedIds.value = isExpanded(id)
    ? expandedIds.value.filter((x) => x !== id)
    : [...expandedIds.value, id]
}

function groupBytes(group: DuplicateGroup): number {
  return group.files.reduce((s, f) => s + f.size, 0)
}

function chooseKeeper(group: DuplicateGroup, filePath: string): void {
  libraryStore.setGroups(
    groups.value.map((candidate) =>
      candidate.id === group.id ? setDuplicateKeeper(candidate, filePath) : candidate
    )
  )
}

function fileSize(file: LibraryVarFile): string {
  return formatBytes(file.size)
}

async function startScan(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  selectedIds.value = []
  expandedIds.value = []
  try {
    const result = await libraryStore.scan(
      root,
      {
        includeOldVersions: scanOldVersions.value,
        checkDependencies: checkDependencies.value
      },
      true
    )
    if (!result) return
    scanned.value = true
    if (result.issues.length > 0) {
      message.warning(t('pages.sweep.scanPartial', { n: result.issues.length }))
    }
    if (result.skippedSymlinks > 0) {
      message.info(t('pages.sweep.skippedSymlinks', { n: result.skippedSymlinks }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function confirmDelete(): void {
  if (selectedFileCount.value === 0) return
  let paths: string[]
  try {
    paths = collectDuplicateDeletionPaths(
      groups.value,
      selectedIds.value,
      libraryStore.result?.files ?? [],
      checkDependencies.value
    )
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
    return
  }
  if (paths.length === 0) return

  dialog.warning({
    title: t('pages.sweep.confirmDeleteTitle'),
    content: t('pages.sweep.confirmDeleteBody', {
      files: paths.length,
      size: formatBytes(selectedBytes.value)
    }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      deleting.value = true
      try {
        const results = (await api.fs.deleteFilesDetailed(paths)) as {
          path: string
          ok: boolean
          missing?: boolean
          reason?: string
        }[]
        const removed = results.filter((item) => item.ok || item.missing).map((item) => item.path)
        const failed = results.filter((item) => !item.ok && !item.missing)
        libraryStore.applyDeletion(removed)
        selectedIds.value = []
        expandedIds.value = []
        if (failed.length > 0) {
          message.error(
            t('pages.sweep.deletePartial', { deleted: removed.length, failed: failed.length })
          )
        } else {
          message.success(t('pages.sweep.deleteSuccess', { deleted: removed.length }))
        }
        return true
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
        return false
      } finally {
        deleting.value = false
      }
    }
  })
}

watch(
  () => appStore.activeGameRoot,
  () => {
    selectedIds.value = []
    expandedIds.value = []
    scanned.value = false
    showDiff.value = false
    diffGroup.value = null
  }
)
</script>

<template>
  <div class="sweep">
    <PageTitle :title="t('pages.sweep.title')" />

    <NTabs v-model:value="activeTab" type="line" size="small" class="sweep__tabs">
      <NTabPane name="duplicate">
        <template #tab>{{ t('pages.sweep.tabDuplicate') }}</template>
      </NTabPane>
      <NTabPane name="unused">
        <template #tab>{{ t('pages.sweep.tabUnused') }}</template>
      </NTabPane>
      <NTabPane name="old">
        <template #tab>{{ t('pages.sweep.tabOld') }}</template>
      </NTabPane>
      <NTabPane name="morph">
        <template #tab>{{ t('pages.sweep.tabMorph') }}</template>
      </NTabPane>
    </NTabs>

    <SplitPageLayout v-if="activeTab === 'duplicate'" :aside-width="320" class="sweep__layout">
      <template #aside>
        <Panel class="sweep__panel">
          <h3 class="sweep__panel-title">{{ t('pages.sweep.scanOptions') }}</h3>

          <div class="sweep__option">
            <NCheckbox v-model:checked="scanOldVersions">
              {{ t('pages.sweep.optionOldVersions') }}
            </NCheckbox>
          </div>
          <div class="sweep__option">
            <NCheckbox v-model:checked="checkDependencies">
              {{ t('pages.sweep.optionDependencies') }}
            </NCheckbox>
            <p class="sweep__hint">{{ t('pages.sweep.optionDependenciesHint') }}</p>
          </div>

          <div class="sweep__divider"></div>

          <div class="sweep__range">
            <span class="sweep__range-label">{{ t('pages.sweep.rangeLabel') }}</span>
            <span class="sweep__range-value">{{ appStore.activeGameRoot || '—' }}</span>
            <span class="sweep__hint">{{ t('pages.sweep.rangeHint') }}</span>
          </div>
        </Panel>
      </template>

      <template #toolbar>
        <NButton type="primary" :loading="scanning" :disabled="!hasRoot" @click="startScan">
          {{ t('pages.sweep.sweepNow') }}
        </NButton>
        <span class="sweep__toolbar-hint">
          {{ appStore.activeGameRoot || t('pages.start.noRoot') }}
        </span>
        <span v-if="scanned && groups.length" class="sweep__count vt-num">
          {{ t('pages.sweep.groupsFound', { n: groups.length }) }}
        </span>
      </template>

      <TaskProgress
        v-if="scanning"
        :percent="progressPercent"
        :done="progress.done"
        :total="progress.total ?? undefined"
        :label="progress.phase === 'hashing' ? t('pages.sweep.hashing') : t('pages.sweep.scanning')"
        :current="progress.current"
        :stop-text="t('pages.sweep.stopScan')"
        @stop="libraryStore.cancel()"
      />

      <!-- 结果列表：morph-item 行（原版实测） -->
      <div v-else-if="groups.length > 0" class="sweep__list">
        <div v-for="group in groups" :key="group.id" class="sweep__morph">
          <div class="sweep__morph-row">
            <NCheckbox
              :checked="isSelected(group.id)"
              class="sweep__morph-check"
              :aria-label="group.id"
              @update:checked="toggleSelected(group.id)"
            />
            <button type="button" class="sweep__morph-main" @click="toggleExpanded(group.id)">
              <span class="sweep__morph-title">
                <NTag
                  size="small"
                  :bordered="false"
                  :type="group.type === 'identical' ? 'default' : 'warning'"
                >
                  {{ group.type === 'identical' ? t('pages.sweep.typeIdentical') : t('pages.sweep.typeConflict') }}
                </NTag>
                <span class="sweep__morph-filename">{{ group.files[0]?.fileName }}</span>
              </span>
              <span class="sweep__morph-path">{{ group.files[0]?.dir }}</span>
            </button>
            <div class="sweep__morph-count">
              <div class="sweep__morph-count-num vt-num">{{ group.files.length }}</div>
              <div class="sweep__morph-count-label">{{ t('pages.varfile.fileName') }}</div>
            </div>
            <div class="sweep__morph-size vt-num">{{ formatBytes(groupBytes(group)) }}</div>
            <NButton
              size="small"
              secondary
              class="sweep__morph-diff"
              :disabled="group.files.length < 2"
              @click="openDiff(group)"
            >
              {{ t('pages.sweep.diff.action') }}
            </NButton>
          </div>

          <!-- 展开：候选文件 occurrence-item 卡片 -->
          <div v-if="isExpanded(group.id)" class="sweep__occurrences">
            <button
              v-for="file in group.files"
              :key="file.filePath"
              type="button"
              class="sweep__occ"
              :class="{ 'sweep__occ--keeper': file.filePath === group.keeperPath }"
              :aria-pressed="file.filePath === group.keeperPath"
              @click="chooseKeeper(group, file.filePath)"
            >
              <span class="sweep__occ-main">
                <span class="sweep__occ-name">{{ file.fileName }}</span>
                <span class="sweep__occ-path">{{ file.dir }}</span>
              </span>
              <span class="sweep__occ-meta">
                <span class="sweep__occ-size vt-num">{{ fileSize(file) }}</span>
                <span class="sweep__occ-hint">
                  {{ file.filePath === group.keeperPath ? t('pages.sweep.keep') : t('pages.sweep.setKeeper') }}
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>

      <EmptyState
        v-else-if="!hasRoot"
        :description="t('pages.sweep.needRoot')"
        :hint="t('pages.sweep.needRootHint')"
      >
        <template #action>
          <NButton type="primary" @click="router.push('/resources/libraryDir')">
            {{ t('pages.sweep.goLibrary') }}
          </NButton>
        </template>
      </EmptyState>

      <EmptyState
        v-else-if="scanned"
        :description="t('pages.sweep.noDuplicates')"
        :hint="t('pages.sweep.noDuplicatesHint')"
      >
        <template #action>
          <NButton secondary @click="startScan">{{ t('pages.sweep.sweepNow') }}</NButton>
        </template>
      </EmptyState>

      <EmptyState
        v-else
        :description="t('pages.sweep.resultPanel')"
        :hint="t('pages.sweep.rangeHint')"
      >
        <template #action>
          <NButton type="primary" :disabled="!hasRoot" @click="startScan">
            {{ t('pages.sweep.sweepNow') }}
          </NButton>
        </template>
      </EmptyState>

      <template #footer>
        <span class="sweep__summary">
          {{
            selectedFileCount > 0
              ? t('pages.sweep.selectedSummary', {
                  groups: selectedIds.length,
                  files: selectedFileCount,
                  size: formatBytes(selectedBytes)
                })
              : t('pages.sweep.nothingSelected')
          }}
        </span>
        <NButton type="error" :loading="deleting" :disabled="selectedFileCount === 0" @click="confirmDelete">
          {{ t('pages.sweep.deleteSelected') }}
        </NButton>
      </template>
    </SplitPageLayout>

    <EmptyState v-else :description="t('pages.sweep.tabNotReady')" />

    <VarDiffModal v-model:show="showDiff" :files="diffGroup?.files ?? []" />
  </div>
</template>

<style scoped>
.sweep {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.sweep__layout {
  flex: 1;
  min-height: 0;
}

.sweep__tabs {
  flex: none;
}

/* 工具栏里的库根提示，避免按钮独占一行显得空 */
.sweep__toolbar-hint {
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 扫描选项面板：由 SplitPageLayout 的左栏槽位承载；
 * 卡片底/边框由外层 Panel 提供（这里不再重复画边框，避免双层）。 */
.sweep__panel {
  flex: none;
}

.sweep__panel > :deep(.panel__body) {
  gap: var(--vt-space-3);
  padding: var(--vt-space-4);
}

.sweep__panel-title {
  margin: 0;
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

.sweep__hint {
  margin: var(--vt-space-1) 0 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.sweep__divider {
  height: 1px;
  background: var(--vt-divider);
}

.sweep__range {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.sweep__range-label {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.sweep__range-value {
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__count,
.sweep__summary {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

/* 主列表容器：原版 main-list（圆角 4px） */
.sweep__list {
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

/* 原版 morph-item：padding 6px 12px、底边分隔、gap 12px */
.sweep__morph {
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__morph:last-child {
  border-bottom: none;
}

.sweep__morph-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 6px var(--vt-space-3);
}

.sweep__morph-check {
  flex-shrink: 0;
}

.sweep__morph-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
}

.sweep__morph-title {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

/* 原版 morph-row__filename：14px/600 */
.sweep__morph-filename {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 morph-row__path：12px、opacity .55 */
.sweep__morph-path {
  display: block;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.55;
}

/* 原版 morph-row__count：22px/700 + 11px 标签 */
.sweep__morph-count {
  flex-shrink: 0;
  min-width: 76px;
  text-align: right;
}

.sweep__morph-count-num {
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
}

.sweep__morph-count-label {
  margin-top: 2px;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-primary);
  opacity: 0.55;
}

.sweep__morph-size {
  flex-shrink: 0;
  min-width: 90px;
  font-size: var(--vt-font-size-md);
  text-align: right;
  opacity: 0.7;
}

.sweep__morph-diff {
  flex-shrink: 0;
}

/* 展开区：occurrence-item 卡片 */
.sweep__occurrences {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  padding: 0 var(--vt-space-3) var(--vt-space-3) 40px;
}

/* 原版 occurrence-item：padding 12px 16px、圆角 6px、悬停主色边框 */
.sweep__occ {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  width: 100%;
  min-width: 0;
  padding: var(--vt-space-3) var(--vt-space-4);
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--vt-bg-modal);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-md);
  transition: border-color 0.2s ease, background-color 0.2s ease;
}

.sweep__occ:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

.sweep__occ:hover {
  background: var(--vt-bg-hover);
  border-color: var(--vt-primary);
}

.sweep__occ--keeper {
  background: color-mix(in srgb, var(--vt-primary) 8%, var(--vt-bg-modal));
  border-color: color-mix(in srgb, var(--vt-primary) 55%, var(--vt-border));
}

.sweep__occ--keeper:hover {
  border-color: var(--vt-primary);
}

.sweep__occ-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-1);
  min-width: 0;
}

.sweep__occ-name {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__occ-path {
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__occ-meta {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  align-items: flex-end;
  min-width: 120px;
}

.sweep__occ-size {
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
}

.sweep__occ-hint {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.sweep__occ--keeper .sweep__occ-hint {
  color: var(--vt-primary);
}
</style>
