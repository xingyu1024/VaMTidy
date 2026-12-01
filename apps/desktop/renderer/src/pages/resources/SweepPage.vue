<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NInput,
  NRadioButton,
  NRadioGroup,
  NTabPane,
  NTabs,
  NTag,
  useDialog,
  useMessage
} from 'naive-ui'
import type { DuplicateGroup, LibraryVarFile, MorphItem, MorphSummary } from '@vamtidy/contracts'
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
import BatchDiffPanel from '../../components/sweep/BatchDiffPanel.vue'
import { useAppStore } from '../../stores/app'
import { useLibraryStore } from '../../stores/library'
import { api } from '../../api'
import {
  findStaleVersions,
  findUnusedPackages,
  type StaleVersionEntry,
  type UnusedPackageEntry
} from '../../db/repositories'
import { formatBytes } from '../../utils/format'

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

/** 旧版本 / 不被需要两个标签的数据（A4）：纯查询，不触发磁盘扫描。 */
const stale = ref<StaleVersionEntry[]>([])
const unused = ref<UnusedPackageEntry[]>([])
const staleLoading = ref(false)
const unusedLoading = ref(false)

const staleFileCount = computed(() => stale.value.reduce((sum, entry) => sum + entry.stale.length, 0))
const unusedBytes = computed(() => unused.value.reduce((sum, row) => sum + row.size, 0))

async function loadStale(): Promise<void> {
  staleLoading.value = true
  try {
    stale.value = await findStaleVersions(appStore.activeGameRoot || undefined)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    staleLoading.value = false
  }
}

async function loadUnused(): Promise<void> {
  unusedLoading.value = true
  try {
    unused.value = await findUnusedPackages(appStore.activeGameRoot || undefined)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    unusedLoading.value = false
  }
}

// ── 变形分析（A6） ────────────────────────────────────────────────
//
// 只读中央目录条目名，不解包。扫描先找出「含 Custom/Atom/Person/Morphs/」的包，
// 再逐包建会话分析。因为主进程按会话限制路径，这里复用同一个会话做完一批。

interface MorphRow {
  varPath: string
  fileName: string
  summary: MorphSummary
  items: MorphItem[]
}

const morphRows = ref<MorphRow[]>([])
const morphRunning = ref(false)
const expandedMorph = ref<string[]>([])

const morphTotal = computed(() =>
  morphRows.value.reduce((sum, row) => sum + row.summary.morphCount, 0)
)

function toggleMorph(varPath: string): void {
  expandedMorph.value = expandedMorph.value.includes(varPath)
    ? expandedMorph.value.filter((path) => path !== varPath)
    : [...expandedMorph.value, varPath]
}

async function runMorphScan(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  morphRunning.value = true
  try {
    // 复用清单缓存列出候选包（与服饰索引同一条 walk）
    const candidates = (await api.var.listMorphPackages(root)) as {
      varPath: string
      fileName: string
    }[]
    if (candidates.length === 0) {
      morphRows.value = []
      return
    }
    const { sessionId } = (await api.capsule.morphBegin(
      candidates.map((row) => row.varPath)
    )) as { sessionId: string }
    const rows: MorphRow[] = []
    for (const candidate of candidates) {
      try {
        const summary = (await api.capsule.morphAnalyze(
          sessionId,
          candidate.varPath
        )) as MorphSummary
        if (summary.morphCount === 0) continue
        const items = (await api.capsule.morphList(
          sessionId,
          candidate.varPath
        )) as MorphItem[]
        rows.push({
          varPath: candidate.varPath,
          fileName: candidate.fileName,
          summary,
          items
        })
      } catch {
        // 单个包失败不中断整批（坏包/权限不足都可能）
      }
    }
    await api.capsule.morphEnd(sessionId)
    morphRows.value = rows.sort((a, b) => b.summary.morphCount - a.summary.morphCount)
    expandedMorph.value = []
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    morphRunning.value = false
  }
}

/** 切到这两个标签时自动加载一次（数据现成，无需用户再点）。 */
watch(activeTab, (tab) => {
  if (tab === 'old' && stale.value.length === 0 && !staleLoading.value) void loadStale()
  if (tab === 'unused' && unused.value.length === 0 && !unusedLoading.value) void loadUnused()
})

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

// ── 自动选择（A5 / capability-design §4.2） ──────────────────────
//
// 保存/删除目录由用户自己列（原版同语义：这些是他自己的目录组织习惯）。
// 体积偏好与「是否处理冲突组」同理。全部落 localStorage，不塞 electron-store
// ——只是清理页的临时偏好，跨设备同步没有意义。

interface AutoSelectSettings {
  saveDirs: string[]
  deleteDirs: string[]
  sizePreference: 'none' | 'largest' | 'smallest'
  includeConflict: boolean
}

const AUTO_SELECT_KEY = 'vamtidy.sweep.autoSelect'

function loadAutoSelectSettings(): AutoSelectSettings {
  const fallback: AutoSelectSettings = {
    saveDirs: [],
    deleteDirs: [],
    sizePreference: 'none',
    includeConflict: false
  }
  try {
    const raw = localStorage.getItem(AUTO_SELECT_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<AutoSelectSettings>
    return {
      saveDirs: Array.isArray(parsed.saveDirs)
        ? parsed.saveDirs.filter((value): value is string => typeof value === 'string')
        : [],
      deleteDirs: Array.isArray(parsed.deleteDirs)
        ? parsed.deleteDirs.filter((value): value is string => typeof value === 'string')
        : [],
      sizePreference:
        parsed.sizePreference === 'largest' || parsed.sizePreference === 'smallest'
          ? parsed.sizePreference
          : 'none',
      includeConflict: parsed.includeConflict === true
    }
  } catch {
    return fallback
  }
}

const autoSettings = ref<AutoSelectSettings>(loadAutoSelectSettings())
const autoRunning = ref(false)
const deleteDirInput = ref('')
const saveDirInput = ref('')

watch(
  autoSettings,
  (value) => {
    try {
      localStorage.setItem(AUTO_SELECT_KEY, JSON.stringify(value))
    } catch {
      // 配额满 / 隐私模式：偏好丢失不影响清理本身
    }
  },
  { deep: true }
)

/** 路径是否落在某个目录下（大小写不敏感，容忍 `\` 与 `/`）。 */
function underDir(filePath: string, dirs: readonly string[]): number {
  const target = filePath.replace(/\\/g, '/').toLowerCase()
  for (const [index, dir] of dirs.entries()) {
    const prefix = dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (prefix && (target === prefix || target.startsWith(`${prefix}/`))) return index
  }
  return -1
}

function addDir(kind: 'save' | 'delete'): void {
  // 用当前库根作为默认起点，用户可改；不做目录选择器（无对应通道）
  const raw = (kind === 'save' ? saveDirInput : deleteDirInput).value.trim()
  if (!raw) return
  const list = kind === 'save' ? autoSettings.value.saveDirs : autoSettings.value.deleteDirs
  if (!list.includes(raw)) list.push(raw)
  if (kind === 'save') saveDirInput.value = ''
  else deleteDirInput.value = ''
}

function removeDir(kind: 'save' | 'delete', index: number): void {
  const list = kind === 'save' ? autoSettings.value.saveDirs : autoSettings.value.deleteDirs
  list.splice(index, 1)
}

/**
 * 跑一次自动选择：把当前组与信号送给主进程，拿回「每组保留哪一个」，
 * 然后就地改各组 keeperPath，并勾选所有组（用户再确认删除）。
 */
async function runAutoSelect(): Promise<void> {
  if (groups.value.length === 0) return
  autoRunning.value = true
  try {
    const payload = {
      groups: groups.value.map((group) => ({
        type: group.type,
        candidates: group.files.map((file) => {
          const saveIndex = underDir(file.filePath, autoSettings.value.saveDirs)
          const deleteIndex = underDir(file.filePath, autoSettings.value.deleteDirs)
          return {
            path: file.filePath,
            size: file.size,
            saveMatched: saveIndex >= 0,
            // 不在删除列表 = 65535（不删），与主进程约定一致
            deletePriority: deleteIndex >= 0 ? deleteIndex : 65535
          }
        })
      })),
      sizePreference: autoSettings.value.sizePreference,
      includeConflict: autoSettings.value.includeConflict
    }
    const kept = (await api.capsule.autoSelect(payload)) as string[]
    const keepSet = new Set(kept)
    let applied = 0
    const next = groups.value.map((group) => {
      const hit = group.files.find((file) => keepSet.has(file.filePath))
      if (!hit) return group
      applied += 1
      return setDuplicateKeeper(group, hit.filePath)
    })
    libraryStore.setGroups(next)
    // 勾选被自动选择覆盖的组：用户看得到「接下来要删什么」
    selectedIds.value = next
      .filter((group) => group.files.some((file) => keepSet.has(file.filePath)))
      .map((group) => group.id)
    message.success(t('pages.sweep.autoSelectDone', { n: applied }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    autoRunning.value = false
  }
}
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

          <!-- 自动选择（A5）：保存目录 → 剔除待删目录 → 体积偏好 → 路径序 -->
          <h3 class="sweep__panel-title">{{ t('pages.sweep.autoSelectTitle') }}</h3>
          <p class="sweep__hint">{{ t('pages.sweep.autoSelectHint') }}</p>

          <div class="sweep__option">
            <span class="sweep__range-label">{{ t('pages.sweep.autoSize') }}</span>
            <NRadioGroup v-model:value="autoSettings.sizePreference" size="small">
              <NRadioButton value="none">{{ t('pages.sweep.autoSizeNone') }}</NRadioButton>
              <NRadioButton value="largest">{{ t('pages.sweep.autoSizeLargest') }}</NRadioButton>
              <NRadioButton value="smallest">{{ t('pages.sweep.autoSizeSmallest') }}</NRadioButton>
            </NRadioGroup>
          </div>

          <div class="sweep__option">
            <NCheckbox v-model:checked="autoSettings.includeConflict">
              {{ t('pages.sweep.autoIncludeConflict') }}
            </NCheckbox>
          </div>

          <div class="sweep__option">
            <span class="sweep__range-label">{{ t('pages.sweep.autoSaveDirs') }}</span>
            <div class="sweep__dir-row">
              <NInput
                v-model:value="saveDirInput"
                size="small"
                :placeholder="t('pages.sweep.autoDirPlaceholder')"
                @keyup.enter="addDir('save')"
              />
              <NButton size="small" secondary @click="addDir('save')">
                {{ t('pages.sweep.autoAddDir') }}
              </NButton>
            </div>
            <div v-for="(dir, index) in autoSettings.saveDirs" :key="dir" class="sweep__dir-item">
              <span class="sweep__dir-path" :title="dir">{{ dir }}</span>
              <button type="button" class="sweep__dir-remove" @click="removeDir('save', index)">
                ×
              </button>
            </div>
          </div>

          <div class="sweep__option">
            <span class="sweep__range-label">{{ t('pages.sweep.autoDeleteDirs') }}</span>
            <div class="sweep__dir-row">
              <NInput
                v-model:value="deleteDirInput"
                size="small"
                :placeholder="t('pages.sweep.autoDirPlaceholder')"
                @keyup.enter="addDir('delete')"
              />
              <NButton size="small" secondary @click="addDir('delete')">
                {{ t('pages.sweep.autoAddDir') }}
              </NButton>
            </div>
            <div
              v-for="(dir, index) in autoSettings.deleteDirs"
              :key="dir"
              class="sweep__dir-item"
            >
              <span class="sweep__dir-path" :title="dir">{{ dir }}</span>
              <button type="button" class="sweep__dir-remove" @click="removeDir('delete', index)">
                ×
              </button>
            </div>
          </div>

          <NButton
            size="small"
            block
            :loading="autoRunning"
            :disabled="groups.length === 0"
            @click="runAutoSelect"
          >
            {{ t('pages.sweep.autoSelectRun') }}
          </NButton>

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

    <!-- 旧版本包（A4）：纯查询，不需要扫描 —— basePackageTable 已有版本号 -->
    <SplitPageLayout v-else-if="activeTab === 'old'" :aside-width="320" class="sweep__layout">
      <template #toolbar>
        <NButton type="primary" :loading="staleLoading" @click="loadStale">
          {{ t('pages.sweep.oldRefresh') }}
        </NButton>
        <span v-if="stale.length" class="sweep__count vt-num">
          {{ t('pages.sweep.oldCount', { groups: stale.length, files: staleFileCount }) }}
        </span>
      </template>

      <div v-if="stale.length > 0" class="sweep__list">
        <div v-for="entry in stale" :key="entry.stale[0].fileName" class="sweep__morph">
          <div class="sweep__morph-row">
            <span class="sweep__morph-main">
              <span class="sweep__morph-title">
                <NTag size="small" :bordered="false" type="warning">
                  {{ t('pages.sweep.oldTag') }}
                </NTag>
                <span class="sweep__morph-filename">
                  {{ entry.stale[0].creator }}.{{ entry.stale[0].packageName }}
                </span>
              </span>
              <span class="sweep__morph-path">
                {{ t('pages.sweep.oldVersions', { list: entry.versions.join(' / ') }) }}
              </span>
            </span>
            <div class="sweep__morph-size vt-num">
              {{ formatBytes(entry.stale.reduce((sum, row) => sum + row.size, 0)) }}
            </div>
          </div>
          <div class="sweep__occurrences">
            <div v-for="row in entry.stale" :key="row.filePath" class="sweep__occ">
              <span class="sweep__occ-main">
                <span class="sweep__occ-name">{{ row.fileName }}</span>
                <span class="sweep__occ-path">{{ row.filePath }}</span>
              </span>
              <span class="sweep__occ-meta">
                <span class="sweep__occ-size vt-num">{{ formatBytes(row.size) }}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <EmptyState
        v-else-if="!hasRoot"
        :description="t('pages.sweep.needRoot')"
        :hint="t('pages.sweep.needRootHint')"
      />
      <EmptyState
        v-else
        :description="t('pages.sweep.oldEmpty')"
        :hint="t('pages.sweep.oldEmptyHint')"
      />
    </SplitPageLayout>

    <!-- 不被需要的包（A4）：预设依赖表里从未出现的包 -->
    <SplitPageLayout v-else-if="activeTab === 'unused'" :aside-width="320" class="sweep__layout">
      <template #toolbar>
        <NButton type="primary" :loading="unusedLoading" @click="loadUnused">
          {{ t('pages.sweep.unusedRefresh') }}
        </NButton>
        <span v-if="unused.length" class="sweep__count vt-num">
          {{ t('pages.sweep.unusedCount', { n: unused.length, size: formatBytes(unusedBytes) }) }}
        </span>
      </template>

      <div v-if="unused.length > 0" class="sweep__list">
        <div v-for="row in unused" :key="row.filePath" class="sweep__occ">
          <span class="sweep__occ-main">
            <span class="sweep__occ-name">{{ row.fileName }}</span>
            <span class="sweep__occ-path">{{ row.filePath }}</span>
          </span>
          <span class="sweep__occ-meta">
            <span class="sweep__occ-size vt-num">{{ formatBytes(row.size) }}</span>
          </span>
        </div>
      </div>

      <EmptyState
        v-else-if="!hasRoot"
        :description="t('pages.sweep.needRoot')"
        :hint="t('pages.sweep.needRootHint')"
      />
      <EmptyState
        v-else
        :description="t('pages.sweep.unusedEmpty')"
        :hint="t('pages.sweep.unusedEmptyHint')"
      />
    </SplitPageLayout>

    <!-- 变形分析（A6）：列出含变形的包，按包汇总条数与性别构成 -->
    <SplitPageLayout v-else-if="activeTab === 'morph'" :aside-width="320" class="sweep__layout">
      <template #toolbar>
        <NButton type="primary" :loading="morphRunning" :disabled="!hasRoot" @click="runMorphScan">
          {{ t('pages.sweep.morphScan') }}
        </NButton>
        <span v-if="morphRows.length" class="sweep__count vt-num">
          {{ t('pages.sweep.morphCount', { pkgs: morphRows.length, items: morphTotal }) }}
        </span>
      </template>

      <div v-if="morphRows.length > 0" class="sweep__list">
        <div v-for="row in morphRows" :key="row.varPath" class="sweep__morph">
          <div class="sweep__morph-row">
            <button type="button" class="sweep__morph-main" @click="toggleMorph(row.varPath)">
              <span class="sweep__morph-title">
                <NTag v-if="row.summary.isMorphOnly" size="small" :bordered="false" type="success">
                  {{ t('pages.sweep.morphOnly') }}
                </NTag>
                <span class="sweep__morph-filename">{{ row.fileName }}</span>
              </span>
              <span class="sweep__morph-path">
                {{ t('pages.sweep.morphBreakdown', {
                  female: row.summary.byGender.female,
                  male: row.summary.byGender.male,
                  other: row.summary.byGender.other
                }) }}
              </span>
            </button>
            <div class="sweep__morph-count vt-num">{{ row.summary.morphCount }}</div>
          </div>
          <div v-if="expandedMorph.includes(row.varPath)" class="sweep__occurrences">
            <div v-for="item in row.items" :key="item.relPath" class="sweep__occ">
              <span class="sweep__occ-main">
                <span class="sweep__occ-name">{{ item.name }}</span>
                <span class="sweep__occ-path">{{ item.relPath }}</span>
              </span>
              <span class="sweep__occ-meta">
                <NTag size="small" :bordered="false">{{ item.gender }}</NTag>
                <span class="sweep__occ-size vt-num">{{ formatBytes(item.size) }}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <EmptyState
        v-else-if="!hasRoot"
        :description="t('pages.sweep.needRoot')"
        :hint="t('pages.sweep.needRootHint')"
      />
      <EmptyState
        v-else
        :description="t('pages.sweep.morphEmpty')"
        :hint="t('pages.sweep.morphEmptyHint')"
      />
    </SplitPageLayout>

    <EmptyState v-else :description="t('pages.sweep.tabNotReady')" />

    <!-- 批量差异筛选（alignment-plan B6）：一次对比所选组并按状态筛 -->
    <Panel v-if="groups.length > 0" class="sweep__batch">
      <BatchDiffPanel :groups="groups" />
    </Panel>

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

.sweep__batch {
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

.sweep__dir-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.sweep__dir-item {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  margin-top: 4px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.sweep__dir-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__dir-remove {
  flex: none;
  padding: 0 4px;
  border: none;
  background: none;
  color: var(--vt-text-tertiary);
  font-size: var(--vt-font-size-md);
  cursor: pointer;
}

.sweep__dir-remove:hover {
  color: var(--vt-error, #ff4d4f);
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
