<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NCheckbox,
  NDropdown,
  NEmpty,
  NIcon,
  NInput,
  NList,
  NListItem,
  NModal,
  NPagination,
  NProgress,
  NScrollbar,
  NSelect,
  NTooltip,
  NTreeSelect,
  useMessage,
  type TreeSelectOption
} from 'naive-ui'
import Panel from '../common/Panel.vue'
import AppIcon from '../common/AppIcon.vue'
import MissingDepsRow from './MissingDepsRow.vue'
import CollectionPickerModal from '../collection/CollectionPickerModal.vue'
import VarDetailDrawer, { type VarRow } from '../var/VarDetailDrawer.vue'
import { api } from '../../api'
import {
  queryDependentsOf,
  queryPackageDependencies,
  queryPackages,
  type PackageRecord
} from '../../db/repositories'
import {
  buildBulkCsvContent,
  buildBulkTxtContent,
  buildFolderTree,
  buildInstalledIndex,
  buildModalCsvContent,
  buildModalTxtContent,
  collectMissingPackages,
  filterMissingRows,
  formatStamp,
  safeFilenameSegment,
  uniqueMissingDeps,
  type FolderNode,
  type MissingPackageRow
} from '../../utils/missing-deps'
import { VAR_CATEGORY_ORDER } from '@vamtidy/vam-formats'
import { useAppStore } from '../../stores/app'

/**
 * 检索缺失依赖（对齐 1.2.2 `MissingDependencies` 组件族，`assets/index-Bvc58wix.js`）。
 *
 * 原版版面（实测）：
 *   1. 工具条卡：`开始扫描`（primary，loading 时禁用）· `扫描范围` ·
 *      `已选 N 个库目录`；扫描中卡内追加 `进度文案 + 百分比`、`已扫/总数`、
 *      `停止扫描`（warning secondary）与细进度条；
 *   2. 结果卡（有结果时）：工具条（搜索/类型多选/目录树选 + 右侧「操作选中 (N)」
 *      下拉：发送到下载模块 / 导出 TXT / 导出 CSV）→ 分页行 → 全选行
 *      （`全选当前页` + 全选当前结果/反选/全不选 + 统计文案）→ 逐行列表 → 底部分页；
 *   3. 空态卡：叶子图标 32 + 24px「点击"开始扫描"来查找缺失依赖的包」+
 *      灰字「可以在"扫描范围"中设置要扫描的库目录。」，高度 `calc(100vh - 325px)`；
 *   4. 三个弹窗：扫描范围（复选列表）、搜索包名（输入 + 搜索按钮）、
 *      缺失依赖（单包清单 + 复制/导出 TXT/导出 CSV）。
 *
 * 数据：`packageDependencyTable`（同步时写入）+ `basePackageTable`（已安装集合），
 * 全部走渲染层 Dexie 查询，不新增 IPC。
 */

const props = defineProps<{
  /** 生效的扫描范围（库根绝对路径）；由页面负责维护 */
  roots: string[]
  /** 当前活动库根（未选范围时回落） */
  activeRoot: string
}>()

const emit = defineEmits<{
  'update:roots': [roots: string[]]
  /** 「发送到下载模块」：把选中行的缺失依赖交给包依赖下载标签 */
  'send-to-download': [payload: { deps: string[]; sources: { name: string; filepath: string }[] }]
}>()

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

/** 生效范围：勾选优先，否则回落到活动库根（原版同样只认已选集合）。 */
const effectiveRoots = computed(() =>
  props.roots.length > 0 ? props.roots : props.activeRoot ? [props.activeRoot] : []
)

// ── 扫描状态 ────────────────────────────────────────────────────────
const scanning = ref(false)
const stopRequested = ref(false)
const progressDone = ref(0)
const progressTotal = ref(0)
const progressTip = ref('')
const rows = ref<MissingPackageRow[]>([])
let scanToken = 0

const percentage = computed(() =>
  progressTotal.value === 0 ? 0 : Math.floor((progressDone.value / progressTotal.value) * 100)
)

/** 扫描批次大小（原版 50）：每批之间让出主线程，进度条与「停止」可响应。 */
const SCAN_BATCH = 50

async function runScan(): Promise<void> {
  const roots = effectiveRoots.value
  if (roots.length === 0) {
    message.warning(t('pages.download.missing.needScope'))
    return
  }
  const token = ++scanToken
  scanning.value = true
  stopRequested.value = false
  progressDone.value = 0
  progressTotal.value = 0
  progressTip.value = t('pages.download.missing.scanFinding')
  // 原版扫描开始即清空结果（卡内回到大空态）
  rows.value = []

  try {
    const packages = await queryPackages(roots)
    if (token !== scanToken) return
    if (packages.length === 0) {
      progressTip.value = t('pages.download.missing.scanNoPackages')
      progressDone.value = 0
      progressTotal.value = 0
      rows.value = []
      message.info(t('pages.download.missing.scanNoPackages'))
      return
    }
    progressTotal.value = packages.length
    progressTip.value = t('pages.download.missing.scanAnalyzing')

    // 已安装集合按**全部**已入库包判定（原版判的是「索引里有路径」，
    // 与扫描范围无关：范围外的包同样能满足依赖）。
    const allPackages = await queryPackages()
    if (token !== scanToken) return
    const installed = buildInstalledIndex(allPackages)

    const dependencyMap = await queryPackageDependencies(
      packages.map((pkg: PackageRecord) => pkg.fileName)
    )
    if (token !== scanToken) return

    const collected: MissingPackageRow[] = []
    let stopped = false
    for (let offset = 0; offset < packages.length; offset += SCAN_BATCH) {
      if (token !== scanToken) return
      if (stopRequested.value) {
        stopped = true
        break
      }
      const batch = packages.slice(offset, offset + SCAN_BATCH)
      collected.push(
        ...collectMissingPackages(
          batch.map((record) => ({
            record,
            dependencies: dependencyMap.get(record.fileName.replace(/\.var$/i, '')) ?? []
          })),
          installed
        )
      )
      progressDone.value = Math.min(offset + batch.length, packages.length)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    if (token !== scanToken) return

    // 每批各自排过序，合并后整体再排一次（缺失数降序 → 文件名升序）
    collected.sort(
      (a, b) => b.missingDeps.length - a.missingDeps.length || a.fileName.localeCompare(b.fileName)
    )
    rows.value = collected
    progressDone.value = stopped ? progressDone.value : packages.length
    progressTip.value = stopped
      ? t('pages.download.missing.scanStopped')
      : t('pages.download.missing.scanDone')

    if (stopped) {
      message.warning(
        t('pages.download.missing.scanStoppedSummary', {
          done: progressDone.value,
          total: packages.length,
          found: collected.length
        })
      )
    } else {
      message.success(t('pages.download.missing.scanDoneSummary', { found: collected.length }))
    }
    void loadThumbnails()
  } catch (error) {
    if (token !== scanToken) return
    rows.value = []
    progressTip.value = ''
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (token === scanToken) {
      scanning.value = false
      stopRequested.value = false
    }
  }
}

function stopScan(): void {
  // 原版只置停止标志，进度文案保持当前步骤，结束前不显示「正在停止」
  stopRequested.value = true
}

/**
 * 缩略图：只给当前页的行补图（原版同样按页并发 5 取 `getThumbnail`）。
 * 用 `thumbnail` 字段回填，行组件直接读，避免额外的响应式结构。
 */
const THUMB_CONCURRENCY = 5
const thumbLoading = new Set<string>()
let thumbToken = 0

async function loadThumbnails(): Promise<void> {
  const token = ++thumbToken
  const list = pageData.value.filter((item) => !item.thumbnail && !thumbLoading.has(item.filePath))
  if (list.length === 0) return
  for (const item of list) thumbLoading.add(item.filePath)
  let cursor = 0
  const workers = Array.from({ length: Math.min(THUMB_CONCURRENCY, list.length) }, async () => {
    while (cursor < list.length) {
      const item = list[cursor++]
      if (token !== thumbToken) return
      try {
        const result = (await api.var.thumbnail(item.filePath)) as {
          base64: string
          mime: string
        } | null
        if (token !== thumbToken) return
        if (result) item.thumbnail = `data:${result.mime};base64,${result.base64}`
      } catch {
        // 单张失败保留占位
      } finally {
        thumbLoading.delete(item.filePath)
      }
    }
  })
  await Promise.all(workers)
}

// ── 筛选（搜索弹窗 + 类型多选 + 目录树） ────────────────────────────
const searchText = ref('')
const searchTextTemp = ref('')
const showSearchModal = ref(false)
const searchInputRef = ref<InstanceType<typeof NInput> | null>(null)
const categorySelect = ref<string[]>([])
const folderSelect = ref<string[]>([])

const categoryOptions = computed(() =>
  VAR_CATEGORY_ORDER.map((category) => ({
    label: t(`pages.varfile.categories.${category}`),
    value: category
  })).concat([{ label: t('pages.download.missing.categoryOther'), value: 'other' }])
)

/** 目录树节点 → NTreeSelect 选项（结构兼容，递归保留层级）。 */
function toTreeOption(node: FolderNode): TreeSelectOption {
  const option: TreeSelectOption = { label: node.label, key: node.key }
  if (node.children?.length) option.children = node.children.map(toTreeOption)
  return option
}

const folderOptions = computed(() => buildFolderTree(rows.value).map(toTreeOption))

const filteredRows = computed(() =>
  filterMissingRows(rows.value, {
    searchText: searchText.value,
    categories: categorySelect.value,
    folders: folderSelect.value
  })
)

const hasFilter = computed(
  () =>
    searchText.value.trim().length > 0 ||
    categorySelect.value.length > 0 ||
    folderSelect.value.length > 0
)

function openSearch(): void {
  searchTextTemp.value = searchText.value
  showSearchModal.value = true
}

function applySearch(): void {
  searchText.value = searchTextTemp.value.trim()
  showSearchModal.value = false
}

function clearSearch(): void {
  searchText.value = ''
  searchTextTemp.value = ''
  if (showSearchModal.value) showSearchModal.value = false
}

function onCategoryUpdate(value: string[]): void {
  categorySelect.value = value
}

function onCategoryClear(): void {
  categorySelect.value = []
}

// 搜索弹窗打开后聚焦输入框（原版 `watch(showSearchModal)` + nextTick focus）
watch(showSearchModal, async (show) => {
  if (!show) return
  await new Promise((resolve) => setTimeout(resolve, 0))
  searchInputRef.value?.focus()
})

// ── 分页（原版 20/页，翻页回到结果卡顶部） ──────────────────────────
const page = ref(1)
const pageSize = ref(20)
const resultCardRef = ref<InstanceType<typeof Panel> | null>(null)

const pageCount = computed(() =>
  filteredRows.value.length === 0 ? 1 : Math.ceil(filteredRows.value.length / pageSize.value)
)

const pageData = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredRows.value.slice(start, start + pageSize.value)
})

/** 筛选结果变化时回到第 1 页（原版 `initPagination`）。 */
watch(
  () => filteredRows.value.length,
  () => {
    page.value = 1
  }
)

watch([page, pageSize], () => {
  void loadThumbnails()
})

function scrollToResultTop(): void {
  const element = resultCardRef.value?.$el as HTMLElement | undefined
  element?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
}

function onPageChange(next: number): void {
  page.value = next
  scrollToResultTop()
}

// ── 选择（按 filePath 记，翻页/筛选都不丢） ────────────────────────
const selectedPaths = ref<Set<string>>(new Set())

const selectedRows = computed(() =>
  rows.value.filter((item) => selectedPaths.value.has(item.filePath))
)

const selectedUniqueDeps = computed(() => uniqueMissingDeps(rows.value, selectedPaths.value))

const pageAllSelected = computed(
  () =>
    pageData.value.length > 0 &&
    pageData.value.every((item) => selectedPaths.value.has(item.filePath))
)

const pageIndeterminate = computed(() => {
  const count = pageData.value.filter((item) => selectedPaths.value.has(item.filePath)).length
  return count > 0 && count < pageData.value.length
})

function setRowSelected(filePath: string, selected: boolean): void {
  const next = new Set(selectedPaths.value)
  if (selected) next.add(filePath)
  else next.delete(filePath)
  selectedPaths.value = next
}

function togglePageAll(selected: boolean): void {
  const next = new Set(selectedPaths.value)
  for (const item of pageData.value) {
    if (selected) next.add(item.filePath)
    else next.delete(item.filePath)
  }
  selectedPaths.value = next
}

/** 「全选当前结果」：选中**当前筛选条件下**的全部行（原版 `handleSelectAllResults`）。 */
function selectAllResults(): void {
  selectedPaths.value = new Set(filteredRows.value.map((item) => item.filePath))
}

function unselectAllResults(): void {
  selectedPaths.value = new Set()
}

/** 「反选」：在当前结果范围内取补（原版 `handleInvertSelection`）。 */
function invertSelection(): void {
  const next = new Set(selectedPaths.value)
  for (const item of filteredRows.value) {
    if (next.has(item.filePath)) next.delete(item.filePath)
    else next.add(item.filePath)
  }
  selectedPaths.value = next
}

// ── 详情抽屉（原版点「详情」打开右侧 480 抽屉展示 VAR 文件详情） ────
const showVarDetail = ref(false)
const detailFilePath = ref('')

const detailRow = computed<VarRow | null>(() => {
  const target = detailFilePath.value
  if (!target) return null
  const found = rows.value.find((item) => item.filePath === target)
  if (!found) return null
  return {
    filePath: found.record.filePath,
    fileName: found.record.fileName,
    creator: found.record.creator,
    packageName: found.record.packageName,
    version: found.record.version,
    isLatest: found.record.isLatest,
    size: found.record.size,
    mtime: found.record.mtime,
    contentTypes: found.record.contentTypes,
    categoryList: found.record.categoryList ?? [],
    category: found.record.category,
    parsingStatus: found.record.parsingStatus,
    isSymlink: false,
    isAddon: true,
    dependenciesCount: found.record.dependenciesCount,
    requiredBy: found.record.requiredBy,
    createTime: found.record.createTime
  }
})

/** 抽屉里「依赖关系」要用的两段数据：本包依赖、被谁需要。 */
const detailDeps = ref<string[]>([])
const detailDependents = ref<string[]>([])
const detailDepsLoading = ref(false)

async function loadDetailDeps(filePath: string): Promise<void> {
  const found = rows.value.find((item) => item.filePath === filePath)
  if (!found) return
  detailDepsLoading.value = true
  try {
    const [depsMap, dependents] = await Promise.all([
      queryPackageDependencies([found.fileName]),
      queryDependentsOf(found.fileName)
    ])
    if (detailFilePath.value !== filePath) return
    detailDeps.value = depsMap.get(found.stem) ?? []
    detailDependents.value = dependents
  } catch {
    if (detailFilePath.value !== filePath) return
    detailDeps.value = []
    detailDependents.value = []
  } finally {
    if (detailFilePath.value === filePath) detailDepsLoading.value = false
  }
}

function openVarDetail(filePath: string): void {
  detailFilePath.value = filePath
  detailDeps.value = []
  detailDependents.value = []
  showVarDetail.value = true
  void loadDetailDeps(filePath)
}

/** 抽屉缩略图：与结果行共用同一份 data URL 缓存。 */
function thumbOf(filePath: string): string | undefined {
  return rows.value.find((item) => item.filePath === filePath)?.thumbnail || undefined
}

/** 抽屉「+ 加入更多合集」：把当前行文件名交给合集选择器。 */
const showCollectionPicker = ref(false)
const collectionFilenames = computed(() => (detailRow.value ? [detailRow.value.fileName] : []))

function openCollectionPicker(): void {
  if (collectionFilenames.value.length === 0) return
  showCollectionPicker.value = true
}

// ── 单包缺失清单弹窗 ───────────────────────────────────────────────
const showMissingModal = ref(false)
const missingModalItem = ref<MissingPackageRow | null>(null)

function openMissingModal(item: MissingPackageRow): void {
  missingModalItem.value = item
  showMissingModal.value = true
}

function clearMissingModalItem(): void {
  missingModalItem.value = null
}

/** 原版 `copyModalMissingDepsToClipboard`：复制的是整份 TXT 内容（含表头行）。 */
async function copyModalDeps(): Promise<void> {
  const item = missingModalItem.value
  if (!item) return
  try {
    await navigator.clipboard.writeText(buildModalTxtContent(item))
    message.success(t('pages.download.missing.copied'))
  } catch {
    message.error(t('pages.download.missing.copyFailed'))
  }
}

async function exportModalTxt(): Promise<void> {
  const item = missingModalItem.value
  if (!item) return
  try {
    const saved = await api.path.saveTextFile(
      `缺失依赖-${safeFilenameSegment(item.fileName)}-${formatStamp()}.txt`,
      buildModalTxtContent(item)
    )
    if (saved) message.success(t('pages.download.missing.exported'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function exportModalCsv(): Promise<void> {
  const item = missingModalItem.value
  if (!item) return
  try {
    const saved = await api.path.saveTextFile(
      `缺失依赖-${safeFilenameSegment(item.fileName)}-${formatStamp()}.csv`,
      buildModalCsvContent(item)
    )
    if (saved) message.success(t('pages.download.missing.exported'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

// ── 批量操作下拉（原版「操作选中 (N)」） ────────────────────────────
const batchOptions = computed(() => [
  { label: t('pages.download.missing.sendToDownload'), key: 'download' },
  { type: 'divider' as const, key: 'd1' },
  { label: t('pages.download.missing.exportTxt'), key: 'txt' },
  { label: t('pages.download.missing.exportCsv'), key: 'csv' }
])

function onBatchSelect(key: string): void {
  if (key === 'download') requestSendToDownload()
  else if (key === 'txt') void exportBulkTxt()
  else if (key === 'csv') void exportBulkCsv()
}

async function exportBulkTxt(): Promise<void> {
  const selected = selectedRows.value
  if (selected.length === 0) return
  try {
    const saved = await api.path.saveTextFile(
      `缺失依赖列表-${formatStamp()}.txt`,
      buildBulkTxtContent(selected, selectedUniqueDeps.value)
    )
    if (saved) message.success(t('pages.download.missing.exported'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function exportBulkCsv(): Promise<void> {
  const selected = selectedRows.value
  if (selected.length === 0) return
  try {
    const saved = await api.path.saveTextFile(
      `缺失依赖列表-${formatStamp()}.csv`,
      buildBulkCsvContent(selected)
    )
    if (saved) message.success(t('pages.download.missing.exported'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/**
 * 「发送到下载模块」：原版先弹确认（跳转后本次扫描结果不保留），
 * 确认后把去重依赖与来源包一起交给包依赖下载标签。
 */
const showSendConfirm = ref(false)

function requestSendToDownload(): void {
  if (selectedRows.value.length === 0) {
    message.warning(t('pages.download.missing.selectPackagesFirst'))
    return
  }
  showSendConfirm.value = true
}

function confirmSendToDownload(): void {
  showSendConfirm.value = false
  const sources = selectedRows.value.map((item) => ({
    name: item.stem,
    filepath: item.filePath
  }))
  emit('send-to-download', { deps: selectedUniqueDeps.value, sources })
  message.success(
    t('pages.download.missing.sentToDownload', {
      packages: sources.length,
      deps: selectedUniqueDeps.value.length
    })
  )
}

// ── 扫描范围弹窗（原版 ScanOptionsModal：勾选即时生效，footer 只有「关闭窗口」） ──
const showScopeModal = ref(false)

function openScopeModal(): void {
  showScopeModal.value = true
}

function toggleScopeRoot(root: string, selected: boolean): void {
  const next = new Set(props.roots)
  if (selected) next.add(root)
  else next.delete(root)
  // 原版把勾选结果直接写回 addonIds 的 v-model，没有「确定」按钮
  emit('update:roots', [...next])
}

/** 弹窗里显示库目录名（原版 label 是 AddonLibrary.name），title 保留全路径。 */
function rootLabel(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, '')
  const segments = trimmed.split(/[\\/]/)
  return segments[segments.length - 1] || root
}

const scopeLabel = computed(() => effectiveRoots.value.length)

onMounted(() => {
  // 原版 onMounted：getAll() 后把**全部**库目录设为默认扫描范围（不是只选活动库根）
  if (props.roots.length === 0) {
    const all = appStore.gameRoots
    if (all.length > 0) emit('update:roots', [...all])
    else if (props.activeRoot) emit('update:roots', [props.activeRoot])
  }
})

onUnmounted(() => {
  // 让进行中的扫描失效，避免卸载后写状态
  scanToken += 1
  thumbToken += 1
})
</script>

<template>
  <div class="missing-deps">
    <!-- 工具条卡 -->
    <Panel class="missing-deps__toolbar">
      <div class="missing-deps__toolbar-row">
        <div class="missing-deps__toolbar-left">
          <NButton type="primary" :loading="scanning" :disabled="scanning" @click="runScan">
            <template #icon>
              <NIcon :size="15"><AppIcon name="search" /></NIcon>
            </template>
            {{ t('pages.download.missing.startScan') }}
          </NButton>
          <NButton @click="openScopeModal">{{ t('pages.download.missing.scanScope') }}</NButton>
          <span class="missing-deps__scope">
            <span class="missing-deps__scope-muted">{{
              t('pages.download.missing.selected')
            }}</span>
            <span class="missing-deps__scope-num vt-num">{{ scopeLabel }}</span>
            <span class="missing-deps__scope-muted">{{
              t('pages.download.missing.scopeUnit')
            }}</span>
          </span>
        </div>
      </div>
    </Panel>

    <!-- 扫描进度卡（原版是独立第二张卡：文案+百分比 / done-total+停止 / 进度条） -->
    <Panel v-if="scanning" class="missing-deps__progress">
      <div class="missing-deps__progress-row">
        <span class="missing-deps__progress-tip"> {{ progressTip }} {{ percentage }}% </span>
        <div class="missing-deps__progress-right">
          <span class="missing-deps__progress-count vt-num">
            {{ progressDone }} / {{ progressTotal }}
          </span>
          <NButton
            size="small"
            type="warning"
            secondary
            :disabled="stopRequested"
            @click="stopScan"
          >
            <template #icon>
              <NIcon :size="14"><AppIcon name="close" /></NIcon>
            </template>
            {{
              stopRequested
                ? t('pages.download.missing.stopping')
                : t('pages.download.missing.stopScan')
            }}
          </NButton>
        </div>
      </div>
      <NProgress
        type="line"
        :percentage="percentage"
        :show-indicator="false"
        processing
        class="missing-deps__progress-bar"
      />
    </Panel>

    <!-- 结果卡：无结果时卡内是原版大空态 -->
    <Panel class="missing-deps__result">
      <div v-if="rows.length === 0" class="missing-deps__empty-inner">
        <NIcon :size="32" class="missing-deps__empty-icon"><AppIcon name="leaf" /></NIcon>
        <h2 class="missing-deps__empty-title">{{ t('pages.download.missing.emptyTitle') }}</h2>
        <p class="missing-deps__empty-hint">{{ t('pages.download.missing.emptyHint') }}</p>
      </div>

      <div v-else class="missing-deps__result-body">
        <!-- 工具条：搜索 / 类型 / 目录 + 右侧批量操作 -->
        <div class="missing-deps__result-toolbar">
          <div class="missing-deps__result-tools">
            <NButton v-if="!searchText" @click="openSearch">
              <template #icon>
                <NIcon :size="15"><AppIcon name="search" /></NIcon>
              </template>
              {{ t('pages.download.missing.search') }}
            </NButton>
            <NButton v-else secondary type="primary" @click="clearSearch">
              <template #icon>
                <NIcon :size="15"><AppIcon name="search" /></NIcon>
              </template>
              <template #default>
                <NIcon :size="14"><AppIcon name="close" /></NIcon>
              </template>
            </NButton>
            <NSelect
              :value="categorySelect"
              :options="categoryOptions"
              multiple
              clearable
              class="missing-deps__category-select"
              :placeholder="t('pages.download.missing.filterCategory')"
              @update:value="onCategoryUpdate"
              @clear="onCategoryClear"
            />
            <NTreeSelect
              v-model:value="folderSelect"
              :options="folderOptions"
              multiple
              clearable
              show-path
              :leaf-only="false"
              :max-tag-count="1"
              class="missing-deps__folder-select"
              :placeholder="t('pages.download.missing.filterFolder')"
            />
          </div>

          <NDropdown
            v-if="selectedPaths.size > 0"
            trigger="click"
            :options="batchOptions"
            @select="onBatchSelect"
          >
            <NButton type="primary">
              {{ t('pages.download.missing.batchSelected', { n: selectedPaths.size }) }}
            </NButton>
          </NDropdown>
        </div>

        <!-- 分页行（顶）+ 选择按钮组 -->
        <div class="missing-deps__pager-row">
          <NPagination
            :page="page"
            :page-size="pageSize"
            :page-count="pageCount"
            show-quick-jumper
            @update:page="onPageChange"
            @update:page-size="(value: number) => (pageSize = value)"
          />
          <div class="missing-deps__select-actions">
            <NTooltip trigger="hover" :delay="500">
              <template #trigger>
                <NButton size="small" @click="selectAllResults">
                  <template #icon>
                    <NIcon :size="14"><AppIcon name="grid" /></NIcon>
                  </template>
                  {{ t('pages.download.missing.selectAllResults') }}
                </NButton>
              </template>
              {{ t('pages.download.missing.selectAllResultsTip') }}
            </NTooltip>
            <NTooltip trigger="hover" :delay="500">
              <template #trigger>
                <NButton size="small" @click="invertSelection">
                  <template #icon>
                    <NIcon :size="14"><AppIcon name="invert" /></NIcon>
                  </template>
                  {{ t('pages.download.missing.invertSelection') }}
                </NButton>
              </template>
              {{ t('pages.download.missing.invertTip') }}
            </NTooltip>
            <NTooltip trigger="hover" :delay="500">
              <template #trigger>
                <NButton size="small" @click="unselectAllResults">
                  <template #icon>
                    <NIcon :size="14"><AppIcon name="close" /></NIcon>
                  </template>
                  {{ t('pages.download.missing.deselectAll') }}
                </NButton>
              </template>
              {{ t('pages.download.missing.deselectAllTip') }}
            </NTooltip>
          </div>
        </div>

        <!-- 全选当前页 + 统计文案（原版仅在有结果时显示） -->
        <div v-if="pageData.length > 0" class="missing-deps__select-row">
          <NCheckbox
            :checked="pageAllSelected"
            :indeterminate="pageIndeterminate"
            @update:checked="togglePageAll"
          >
            {{ t('pages.download.missing.selectCurrentPage') }}
          </NCheckbox>
          <span class="missing-deps__divider" />
          <span class="missing-deps__muted">
            {{ t('pages.download.missing.foundPackages', { n: rows.length }) }}
          </span>
          <span v-if="hasFilter" class="missing-deps__muted">
            {{ t('pages.download.missing.filteredCount', { n: filteredRows.length }) }}
          </span>
          <span class="missing-deps__divider" />
          <span class="missing-deps__muted">
            {{ t('pages.download.missing.selectedCount', { n: selectedPaths.size }) }}
          </span>
          <template v-if="selectedPaths.size > 0">
            <span class="missing-deps__divider" />
            <span class="missing-deps__muted">
              {{ t('pages.download.missing.uniqueDeps', { n: selectedUniqueDeps.length }) }}
            </span>
          </template>
        </div>

        <!-- 结果列表 -->
        <NList class="missing-deps__list">
          <NListItem v-for="item in pageData" :key="item.filePath">
            <MissingDepsRow
              :item="item"
              :checked="selectedPaths.has(item.filePath)"
              @toggle-checked="(value: boolean) => setRowSelected(item.filePath, value)"
              @open-detail="openVarDetail"
              @open-missing-modal="openMissingModal"
            />
          </NListItem>
          <NListItem v-if="pageData.length === 0">
            <NEmpty
              :description="t('pages.download.missing.noMatch')"
              class="missing-deps__empty-filter"
            >
              <template #extra>
                <span class="missing-deps__muted">{{
                  t('pages.download.missing.adjustFilter')
                }}</span>
              </template>
            </NEmpty>
          </NListItem>
        </NList>

        <!-- 分页行（底） -->
        <div v-if="pageData.length > 0" class="missing-deps__pager-row">
          <NPagination
            :page="page"
            :page-size="pageSize"
            :page-count="pageCount"
            show-quick-jumper
            @update:page="onPageChange"
            @update:page-size="(value: number) => (pageSize = value)"
          />
        </div>
      </div>
    </Panel>

    <!-- 扫描范围弹窗（原版 ScanOptionsModal：勾选即时生效 + 关闭窗口） -->
    <NModal
      v-model:show="showScopeModal"
      preset="card"
      :bordered="false"
      style="width: 600px"
      :title="t('pages.download.missing.scanScope')"
    >
      <div class="missing-deps__scope-body">
        <p class="missing-deps__scope-tip">{{ t('pages.download.missing.scopeTip') }}</p>
        <NList v-if="appStore.gameRoots.length > 0" :item-style="'display: flex;'">
          <NListItem v-for="root in appStore.gameRoots" :key="root">
            <NCheckbox
              :checked="roots.includes(root)"
              @update:checked="(value: boolean) => toggleScopeRoot(root, value)"
            >
              <span class="missing-deps__scope-root" :title="root">{{ rootLabel(root) }}</span>
            </NCheckbox>
          </NListItem>
        </NList>
        <p v-else class="missing-deps__scope-tip">{{ t('pages.download.missing.scopeEmpty') }}</p>
      </div>
      <template #footer>
        <div class="missing-deps__scope-footer">
          <NButton @click="showScopeModal = false">
            {{ t('pages.download.missing.closeWindow') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 搜索弹窗（原版 400 宽：输入 + 搜索） -->
    <NModal
      v-model:show="showSearchModal"
      preset="card"
      :bordered="false"
      style="width: 400px"
      :title="t('pages.download.missing.searchTitle')"
    >
      <div class="missing-deps__search-row">
        <NInput
          ref="searchInputRef"
          v-model:value="searchTextTemp"
          clearable
          class="missing-deps__search-input"
          :placeholder="t('pages.download.missing.searchTitle')"
          @clear="clearSearch"
          @keyup.enter="applySearch"
        />
        <NButton @click="applySearch">{{ t('pages.download.missing.search') }}</NButton>
      </div>
    </NModal>

    <!-- 单包缺失清单弹窗（原版 520 宽） -->
    <NModal
      v-model:show="showMissingModal"
      preset="card"
      :bordered="false"
      style="width: min(520px, 92vw)"
      :title="
        missingModalItem
          ? t('pages.download.missing.modalTitleNamed', { name: missingModalItem.fileName })
          : t('pages.download.missing.modalTitle')
      "
      @after-leave="clearMissingModalItem"
    >
      <template v-if="missingModalItem">
        <p class="missing-deps__modal-sub">
          {{ t('pages.download.missing.modalSub', { n: missingModalItem.missingDeps.length }) }}
        </p>
        <div class="missing-deps__modal-tools">
          <NButton size="small" @click="copyModalDeps">
            <template #icon>
              <NIcon :size="14"><AppIcon name="copy" /></NIcon>
            </template>
            {{ t('pages.download.missing.copyToClipboard') }}
          </NButton>
          <NButton size="small" @click="exportModalTxt">
            <template #icon>
              <NIcon :size="14"><AppIcon name="export" /></NIcon>
            </template>
            {{ t('pages.download.missing.exportTxt') }}
          </NButton>
          <NButton size="small" @click="exportModalCsv">
            <template #icon>
              <NIcon :size="14"><AppIcon name="export" /></NIcon>
            </template>
            {{ t('pages.download.missing.exportCsv') }}
          </NButton>
        </div>
        <NScrollbar style="max-height: min(60vh, 420px)">
          <NList bordered>
            <NListItem
              v-for="(dep, index) in missingModalItem.missingDeps"
              :key="`${dep}-${index}`"
            >
              <span class="missing-deps__dep">{{ dep }}</span>
            </NListItem>
          </NList>
        </NScrollbar>
      </template>
    </NModal>

    <!-- 发送到下载模块确认（原版「本次扫描结果不会保留」） -->
    <NModal
      v-model:show="showSendConfirm"
      preset="dialog"
      type="warning"
      :title="t('pages.download.missing.sendConfirmTitle')"
      :content="t('pages.download.missing.sendConfirmBody')"
      :positive-text="t('pages.download.missing.sendConfirmPositive')"
      :negative-text="t('common.cancel')"
      @positive-click="confirmSendToDownload"
    />

    <!-- 详情：复用 VAR 文件详情抽屉（原版点「详情」打开右侧 480 抽屉） -->
    <VarDetailDrawer
      v-model:show="showVarDetail"
      :row="detailRow"
      :collections="[]"
      :category-list="detailRow?.categoryList ?? []"
      :dependencies="detailDeps"
      :deps-loading="detailDepsLoading"
      :dependents="detailDependents"
      :required-by-presets="detailRow?.requiredBy ?? 0"
      :thumbnail="detailRow?.filePath ? thumbOf(detailRow.filePath) : undefined"
      @add-to-collection="openCollectionPicker"
    />

    <!-- 加入合集（原版抽屉「+ 加入更多合集」） -->
    <CollectionPickerModal v-model:show="showCollectionPicker" :filenames="collectionFilenames" />
  </div>
</template>

<style scoped>
.missing-deps {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
}

/* ── 工具条卡 ── */
.missing-deps__toolbar {
  flex: none;
  padding: 12px 16px;
}

.missing-deps__toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.missing-deps__toolbar-left {
  display: flex;
  gap: 12px;
  align-items: center;
}

.missing-deps__scope {
  display: inline-flex;
  gap: 4px;
  align-items: baseline;
  margin-left: 4px;
  font-size: 13px;
}

.missing-deps__scope-muted {
  color: var(--vt-text-tertiary);
}

.missing-deps__scope-num {
  color: var(--vt-primary-text);
  font-weight: 600;
}

.missing-deps__progress {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
}

.missing-deps__progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.missing-deps__progress-tip {
  font-size: 13px;
  color: var(--vt-primary-text);
}

.missing-deps__progress-right {
  display: flex;
  gap: 12px;
  align-items: center;
}

.missing-deps__progress-count {
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.missing-deps__progress-bar {
  --n-height: 6px !important;
}

/* ── 结果卡 ── */
.missing-deps__result {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.missing-deps__result-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px 16px;
}

.missing-deps__result-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.missing-deps__result-tools {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.missing-deps__category-select {
  min-width: 125px;
}

.missing-deps__folder-select {
  min-width: 150px;
  max-width: 260px;
}

.missing-deps__pager-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}

.missing-deps__select-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.missing-deps__select-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
}

.missing-deps__divider {
  width: 1px;
  height: 14px;
  background: var(--vt-border);
}

.missing-deps__muted {
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.missing-deps__list {
  min-width: 0;
}

.missing-deps__empty-filter {
  padding: 32px 20px;
}

/* ── 大空态（原版 `.flex-center` + `calc(100vh - 325px)`） ── */
.missing-deps__empty-inner {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  justify-content: center;
  height: calc(100vh - 325px);
  padding: 0 24px;
  text-align: center;
}

.missing-deps__empty-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.missing-deps__empty-title {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
  color: var(--vt-text-primary);
}

.missing-deps__empty-hint {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

/* ── 弹窗内部 ── */
.missing-deps__scope-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.missing-deps__scope-tip {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.missing-deps__scope-root {
  display: inline-block;
  max-width: 460px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.missing-deps__scope-footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.missing-deps__search-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.missing-deps__search-input {
  flex: 1;
  min-width: 150px;
}

.missing-deps__modal-sub {
  display: block;
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.missing-deps__modal-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.missing-deps__dep {
  display: block;
  word-break: break-all;
}
</style>
