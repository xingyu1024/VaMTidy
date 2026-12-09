<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NButtonGroup,
  NCheckbox,
  NDataTable,
  NDropdown,
  NIcon,
  NInput,
  NInputGroup,
  NModal,
  NPagination,
  NSelect,
  NTag,
  NTooltip,
  useDialog,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import CollectionPickerModal from '../../components/collection/CollectionPickerModal.vue'
import VarDetailDrawer from '../../components/var/VarDetailDrawer.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { LruCache } from '../../utils/lru-cache'
import { mapConcurrent } from '../../utils/concurrency'
import { joinRoot } from '../../utils/path'
import type { VarPackageInfo } from '@vamtidy/contracts'
import {
  VAR_CATEGORY_COLORS,
  VAR_CATEGORY_ORDER,
  resolveVarCategory,
  type VarCategory
} from '@vamtidy/vam-formats'
import {
  loadCollections,
  queryPackageDependencies,
  queryDependentsOf,
  stemOf,
  queryPackages,
  type CollectionGroupView,
  type CollectionMembershipResult,
  type CollectionView,
  type LibrarySyncSummary,
  type PackageRecord
} from '../../db/repositories'
import {
  expandDependencyFiles,
  filterVarRows,
  matchPresetDependencies,
  type FavoriteFilter,
  type HiddenFilter
} from '../../utils/var-filter'
import { formatBytes } from '../../utils/format'

/**
 * VAR 文件浏览。
 *
 * 数据来自 `PackageDatabase.basePackageTable`（与 1.2.2 同库同表）——进页面先
 * 读索引、再按 mtime 增量同步，**不再现场解析固定 500 个包**（旧实现超过 500
 * 个 VAR 的库会少列，且每次进页都重读 meta.json）。
 *
 * 视觉按 1.2.2 实测 grid-card 重做：卡片网格、圆角 4px、悬停 3D 缩放 +
 * 光泽扫过（原版 shine-sweep 0.6s）、90% 比例缩略图、名称两行截断。
 * 保留表格视图（列宽/省略/tooltip 与原版一致）。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const appStore = useAppStore()

const loading = ref(false)
const keyword = ref('')
interface VarRow extends VarPackageInfo {
  parsingStatus: string
}
const packages = ref<VarRow[]>([])
/**
 * 三种视图（原版实测：信息视图 / 图片视图 / 列表视图）。
 * - `info`：信息卡片（缩略图 + 勾选 + 依赖数/被需要/大小 + 名称）
 * - `grid`：图片网格（默认，原版 `var-files-view-mode` 存 `grid`）
 * - `list`：表格（缩略图/名称/类型/大小/状态/依赖数量/被需要/创建时间）
 */
type ViewMode = 'info' | 'grid' | 'list'
const view = ref<ViewMode>('list')
/** 上次同步摘要：失败包数、删除数等，显示在工具条里（不静默） */
const lastSync = ref<LibrarySyncSummary | null>(null)

function toPackageInfo(record: PackageRecord): VarRow {
  return {
    filePath: record.filePath,
    fileName: record.fileName,
    creator: record.creator,
    packageName: record.packageName,
    version: record.version,
    isLatest: record.isLatest,
    size: record.size,
    mtime: record.mtime,
    contentTypes: record.contentTypes,
    categoryList: record.categoryList ?? [],
    parsingStatus: record.parsingStatus,
    isSymlink: false,
    isAddon: record.filePath.toLowerCase().includes('addonpackages'),
    // 展示类型由主进程按包内条目路径判定并随索引落库（`basePackageTable.category`）；
    // 老索引没有该字段时退回 contentList 粗判。
    category: normalizeCategory(record.category ?? resolveVarCategory(record.contentTypes)),
    dependenciesCount: record.dependenciesCount,
    requiredBy: record.requiredBy,
    createTime: record.createTime
  }
}

/**
 * 索引里的 `category` 可能是旧版写入的自由字符串（如 `Unknown`）或包内
 * contentList 顶层词；只认 8 个展示分类，其余一律落「其他」，
 * 否则 i18n 键拼出 `categories.Unknown` 直接显示成原文。
 */
const KNOWN_CATEGORIES = new Set<string>(VAR_CATEGORY_ORDER)
function normalizeCategory(value: string | undefined): VarCategory {
  return value && KNOWN_CATEGORIES.has(value) ? (value as VarCategory) : 'other'
}

const filtered = computed(() =>
  filterVarRows(packages.value, {
    keyword: keyword.value,
    dir: dirFilter.value,
    dirOf: relDir,
    collectionItems: activeCollection.value ? new Set(activeCollection.value.items) : null,
    favoriteFilter: favoriteFilter.value,
    hiddenFilter: hiddenFilter.value,
    abnormalOnly: abnormalOnly.value,
    contentTypes: typeFilter.value,
    favorites: favoriteNames.value,
    hidden: hiddenNames.value
  })
)

// 左侧资源库目录树（原版 varfile 左栏）：按 AddonPackages 下相对目录聚合。
const dirFilter = ref('')
const addonDir = computed(() =>
  appStore.activeGameRoot
    ? `${appStore.activeGameRoot.replace(/[\\/]+$/, '').replace(/\\/g, '/')}/AddonPackages`
    : ''
)

function relDir(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/')
  const base = addonDir.value
  if (!base || !norm.startsWith(`${base}/`)) return ''
  const rest = norm.slice(base.length + 1)
  const idx = rest.lastIndexOf('/')
  return idx === -1 ? '' : rest.slice(0, idx)
}

// 合集筛选与高级筛选（D-24）：只在前端组合纯函数，数据来自 CollectionDatabase
// 与 PackageDatabase，不新增 IPC 通道。
const collections = ref<CollectionView[]>([])
const collectionGroups = ref<CollectionGroupView[]>([])
const collectionFilter = ref('')
const activeCollection = computed(
  () => collections.value.find((collection) => collection.id === collectionFilter.value) ?? null
)
const collectionOptions = computed(() =>
  collections.value.map((collection) => {
    const group = collectionGroups.value.find((item) => item.id === collection.groupId)
    return {
      label: group ? `${group.name} / ${collection.name}` : collection.name,
      value: collection.id
    }
  })
)

const favoriteFilter = ref<FavoriteFilter>('all')
const hiddenFilter = ref<HiddenFilter>('all')
const abnormalOnly = ref(false)
const typeFilter = ref<string[]>([])
const showAdvanced = ref(false)

const typeOptions = computed(() => {
  const types = new Set<string>()
  for (const pkg of packages.value) for (const type of pkg.contentTypes) types.add(type)
  return [...types].sort((a, b) => a.localeCompare(b)).map((type) => ({ label: type, value: type }))
})

const activeFilterCount = computed(
  () =>
    (favoriteFilter.value !== 'all' ? 1 : 0) +
    (hiddenFilter.value !== 'all' ? 1 : 0) +
    (abnormalOnly.value ? 1 : 0) +
    (typeFilter.value.length > 0 ? 1 : 0)
)

/** 任一筛选（含搜索词与目录）生效时才出现复位按钮——原版无此按钮，避免常驻多一个控件。 */
const hasActiveFilters = computed(
  () =>
    activeFilterCount.value > 0 ||
    collectionFilter.value !== '' ||
    keyword.value !== '' ||
    dirFilter.value !== ''
)

const favoriteOptions = computed(() => [
  { label: t('pages.varfile.filters.all'), value: 'all' },
  { label: t('pages.varfile.filters.favoriteOnly'), value: 'favorite' },
  { label: t('pages.varfile.filters.notFavorite'), value: 'notFavorite' }
])

const hiddenOptions = computed(() => [
  { label: t('pages.varfile.filters.all'), value: 'all' },
  { label: t('pages.varfile.filters.hiddenOnly'), value: 'hidden' },
  { label: t('pages.varfile.filters.visible'), value: 'visible' }
])

function clearAdvancedFilters(): void {
  favoriteFilter.value = 'all'
  hiddenFilter.value = 'all'
  abnormalOnly.value = false
  typeFilter.value = []
}

function clearAllFilters(): void {
  clearAdvancedFilters()
  collectionFilter.value = ''
  keyword.value = ''
  dirFilter.value = ''
}

interface DirNode {
  path: string
  name: string
  depth: number
  count: number
  hasChildren: boolean
}

/**
 * 资源库目录树（原版左栏：`[全部]` + `AddonPackages` 根 + 逐级子目录，可折叠）。
 * 节点按路径累积计数，供点击过滤；展开状态只在本页内存里。
 */
const treeExpanded = ref<Set<string>>(new Set())

const dirTreeAll = computed<DirNode[]>(() => {
  const direct = new Map<string, number>()
  for (const p of packages.value) {
    const d = relDir(p.filePath)
    direct.set(d, (direct.get(d) ?? 0) + 1)
  }
  // 累计到各级祖先
  const total = new Map<string, number>()
  for (const [d, n] of direct) {
    if (!d) continue
    const parts = d.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join('/')
      total.set(ancestor, (total.get(ancestor) ?? 0) + n)
    }
  }
  const paths = new Set(total.keys())
  const nodes: DirNode[] = [...total.entries()]
    .map(([path, count]) => ({
      path,
      name: path.split('/').pop() ?? path,
      depth: path.split('/').length - 1,
      count,
      hasChildren: [...paths].some((other) => other.startsWith(`${path}/`))
    }))
    .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
  return nodes
})

/** 折叠后的可见节点：祖先全部展开才显示。 */
const dirTree = computed<DirNode[]>(() =>
  dirTreeAll.value.filter((node) => {
    if (node.depth === 0) return true
    const parts = node.path.split('/')
    for (let i = 1; i < parts.length; i += 1) {
      if (!treeExpanded.value.has(parts.slice(0, i).join('/'))) return false
    }
    return true
  })
)

// 原版默认展开 AddonPackages 根（首屏就能看到作者目录）
watch(
  () => dirTreeAll.value.length,
  (len) => {
    if (len === 0 || treeExpanded.value.size > 0) return
    treeExpanded.value = new Set(['AddonPackages'])
  },
  { immediate: true }
)

function toggleTree(path: string): void {
  const next = new Set(treeExpanded.value)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  treeExpanded.value = next
}

/**
 * 缩略图：按需读包内首张图片（`var.getThumbnail`，主进程只读中央目录 +
 * 单个条目，不解包整包）。原版 grid-thumb 每张卡片都有图，这里同样逐张补齐，
 * 缺失时保留占位图标。
 *
 * 缓存是**定长 LRU**（性能计划 P3）。
 *
 * 早期是个只 `set` 从不 `delete` 的裸 `Map`，切库也不清——base64 data URI
 * 比原始字节大约 33%，一个 200 KB 的缩略图在 JS 字符串里约 270 KB，
 * 翻 50 页（1000 个包）就是约 270 MB 常驻。
 *
 * 容量取 6 页（120）：`pageSize` 是 20，往前翻几页回来时还能命中，再多就淘汰。
 * `thumbsVersion` 只是为了让模板依赖变化重渲染（LRU 本身不是响应式对象）。
 */
const THUMB_CAPACITY = 120
const thumbs = new LruCache<string, string>(THUMB_CAPACITY)
const thumbsVersion = ref(0)
const thumbPending = new Set<string>()

function thumbOf(filePath: string): string | undefined {
  // 读一次即可，`thumbsVersion` 变化会触发模板重新求值
  void thumbsVersion.value
  return thumbs.get(filePath)
}

async function loadThumbs(list: VarPackageInfo[]): Promise<void> {
  const pending = list.filter((pkg) => !thumbs.has(pkg.filePath) && !thumbPending.has(pkg.filePath))
  if (pending.length === 0) return
  for (const pkg of pending) thumbPending.add(pkg.filePath)
  // 限并发 4：每张都是一次 zip 条目读取，避免同时打开过多句柄
  await mapConcurrent(pending, 4, async (pkg) => {
    try {
      const res = (await api.var.thumbnail(pkg.filePath)) as { base64: string; mime: string } | null
      if (res) {
        thumbs.set(pkg.filePath, `data:${res.mime};base64,${res.base64}`)
        thumbsVersion.value += 1
      }
    } catch {
      // 单张失败保留占位
    } finally {
      thumbPending.delete(pkg.filePath)
    }
  })
}

/**
 * 收藏状态（alignment-plan A3）。
 *
 * VaM 的 `.fav` 是**空标记文件**（`AddonPackagesFilePrefs/<文件名>.fav`），
 * 存在即已收藏。所以这里只需要一个「文件名集合」，不必读文件内容。
 * 进页面时列一次目录，之后点击即时改集合 + 写盘。
 */
const prefsDir = computed(() =>
  appStore.activeGameRoot ? joinRoot(appStore.activeGameRoot, 'AddonPackagesFilePrefs') : ''
)
const favoriteNames = ref<Set<string>>(new Set())
const hiddenNames = ref<Set<string>>(new Set())

async function loadPrefs(): Promise<void> {
  if (!prefsDir.value) {
    favoriteNames.value = new Set()
    hiddenNames.value = new Set()
    return
  }
  try {
    const list = (await api.pref.allList(prefsDir.value)) as { fileName: string }[]
    const favorites = new Set<string>()
    const hidden = new Set<string>()
    for (const entry of list) {
      const name = entry.fileName
      const lower = name.toLowerCase()
      if (lower.endsWith('.fav')) favorites.add(name.slice(0, -4))
      else if (lower.endsWith('.hide')) hidden.add(name.slice(0, -5))
    }
    favoriteNames.value = favorites
    hiddenNames.value = hidden
  } catch {
    favoriteNames.value = new Set()
    hiddenNames.value = new Set()
  }
}

function isFavorite(pkg: VarPackageInfo): boolean {
  return favoriteNames.value.has(pkg.fileName)
}

async function toggleFavorite(pkg: VarPackageInfo): Promise<void> {
  if (!prefsDir.value) return
  const next = new Set(favoriteNames.value)
  const on = !next.has(pkg.fileName)
  // 先改本地再落盘：星标要立刻响应，写失败时回滚
  if (on) next.add(pkg.fileName)
  else next.delete(pkg.fileName)
  favoriteNames.value = next
  try {
    if (on) await api.pref.set(prefsDir.value, pkg.fileName, 'fav', true)
    else await api.pref.remove(prefsDir.value, pkg.fileName, 'fav')
  } catch (error) {
    const rollback = new Set(favoriteNames.value)
    if (on) rollback.delete(pkg.fileName)
    else rollback.add(pkg.fileName)
    favoriteNames.value = rollback
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 选中集：仅当前页的卡片/表格选择（原版勾选后右侧出现批量操作条）。 */
const selected = ref<Set<string>>(new Set())

function toggleSelect(pkg: VarPackageInfo): void {
  const next = new Set(selected.value)
  if (next.has(pkg.fileName)) next.delete(pkg.fileName)
  else next.add(pkg.fileName)
  selected.value = next
}

function toggleAll(): void {
  if (paged.value.every((pkg) => selected.value.has(pkg.fileName))) selected.value = new Set()
  else selected.value = new Set(paged.value.map((pkg) => pkg.fileName))
}

function invertSelection(): void {
  const next = new Set<string>()
  for (const pkg of paged.value) if (!selected.value.has(pkg.fileName)) next.add(pkg.fileName)
  selected.value = next
}

/** 批量加入合集：目标文件用 `fileName`（与 CollectionDatabase 的 varFilename 同口径）。 */
const showCollectionPicker = ref(false)
const collectionTargets = ref<string[]>([])

/** 抽屉里的「加入合集」：只针对当前这一行，不依赖页面勾选。 */
function openCollectionPickerFor(row: VarRow): void {
  collectionTargets.value = [row.fileName]
  showCollectionPicker.value = true
}

function openCollectionPicker(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.collection.selectFirst'))
    return
  }
  collectionTargets.value = [...selected.value]
  showCollectionPicker.value = true
}

function onCollectionAdded(result: CollectionMembershipResult): void {
  if (result.added > 0) selected.value = new Set()
  void refreshCollections()
}

async function refreshCollections(): Promise<void> {
  try {
    const data = await loadCollections()
    collections.value = data.collections
    collectionGroups.value = data.groups
    if (
      collectionFilter.value &&
      !data.collections.some((item) => item.id === collectionFilter.value)
    ) {
      collectionFilter.value = ''
    }
  } catch {
    // 合集库暂时读不到时不影响 VAR 列表；筛选下拉保持空。
  }
}

/** 从预设文件解析依赖，并选中库内匹配的 VAR（同 base 取最新版本）。 */
const scanningPreset = ref(false)

async function selectFromPreset(): Promise<void> {
  const picked = await api.path.selectFile([
    { name: 'Preset', extensions: ['vap', 'json'] },
    { name: 'All', extensions: ['*'] }
  ])
  if (!picked) return
  scanningPreset.value = true
  let sessionId = ''
  try {
    const begun = await api.capsule.presetDepsBegin([picked])
    sessionId = begun?.sessionId ?? ''
    if (!sessionId) {
      message.error(t('pages.varfile.presetSessionFailed'))
      return
    }
    const result = await api.capsule.presetDepsGet(sessionId, picked)
    const dependencies = result?.dependencies ?? []
    const matched = matchPresetDependencies(dependencies, packages.value)
    selected.value = new Set(matched.files)
    if (matched.files.length === 0) {
      message.warning(t('pages.varfile.presetNoMatch', { n: dependencies.length }))
    } else {
      message.success(
        t('pages.varfile.presetSelected', {
          n: matched.files.length,
          missing: matched.missing.length
        })
      )
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
    scanningPreset.value = false
  }
}

/** 导出：复制到用户选择的目录；可选把已索引的依赖闭包一起带上。 */
const showExport = ref(false)
const exportWithDependencies = ref(false)
const exporting = ref(false)

function openExport(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.exportEmpty'))
    return
  }
  showExport.value = true
}

async function expandWithDependencies(
  initial: string[]
): Promise<{ files: string[]; missing: number }> {
  return expandDependencyFiles(initial, packages.value, queryPackageDependencies)
}

async function exportSelected(): Promise<void> {
  if (exporting.value || selected.value.size === 0) return
  exporting.value = true
  try {
    const expanded = exportWithDependencies.value
      ? await expandWithDependencies([...selected.value])
      : { files: [...selected.value], missing: 0 }
    const pathByFile = new Map(packages.value.map((pkg) => [pkg.fileName, pkg.filePath]))
    const items = expanded.files
      .map((filename) => ({ from: pathByFile.get(filename), name: filename }))
      .filter((item): item is { from: string; name: string } => Boolean(item.from))
    if (items.length === 0) {
      message.warning(t('pages.varfile.exportNoFiles'))
      return
    }
    const result = (await api.fs.exportFiles(items)) as {
      done: number
      skipped: number
      aborted: boolean
      failed: { path: string; reason: string }[]
    }
    if (result.aborted) {
      message.info(t('pages.varfile.exportCanceled'))
      showExport.value = false
      return
    }
    // 目录选择被取消：主进程返回全零结果。此时也要关掉弹窗，
    // 否则用户（和 E2E）会看到一个「点了没反应」的弹窗。
    if (result.done === 0 && result.skipped === 0 && result.failed.length === 0) {
      showExport.value = false
      message.info(t('pages.varfile.exportCanceled'))
      return
    }
    showExport.value = false
    if (result.failed.length > 0) {
      message.warning(
        t('pages.varfile.exportPartial', {
          done: result.done,
          failed: result.failed.length
        })
      )
    } else if (result.done > 0) {
      message.success(t('pages.varfile.exportDone', { n: result.done }))
    }
    if (expanded.missing > 0) {
      message.warning(t('pages.varfile.exportMissing', { n: expanded.missing }))
    }
    if (result.skipped > 0) {
      message.warning(t('pages.varfile.exportSamePath', { n: result.skipped }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    exporting.value = false
  }
}

/** 头卡「打开目录」：在系统文件管理器打开当前库根的 AddonPackages。 */
async function openGameRoot(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  const sep = root.includes('\\') ? '\\' : '/'
  const target = root.endsWith(sep) ? `${root}AddonPackages` : `${root}${sep}AddonPackages`
  try {
    await api.path.openFolder(target)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 批量删除（原版工具栏最后一颗按钮）：二次确认后逐项删除，失败项保留在列表。 */
const dialog = useDialog()

function confirmDeleteSelected(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.toolbar.deleteEmpty'))
    return
  }
  const targets = packages.value.filter((pkg) => selected.value.has(pkg.fileName))
  const bytes = targets.reduce((sum, pkg) => sum + pkg.size, 0)
  dialog.warning({
    title: t('pages.varfile.toolbar.deleteTitle'),
    content: t('pages.varfile.toolbar.deleteConfirm', {
      n: targets.length,
      size: formatBytes(bytes)
    }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      const results = (await api.fs.deleteFilesDetailed(targets.map((pkg) => pkg.filePath))) as {
        path: string
        ok: boolean
        missing?: boolean
        reason?: string
      }[]
      const removed = new Set(results.filter((row) => row.ok || row.missing).map((row) => row.path))
      const failed = results.filter((row) => !row.ok && !row.missing).length
      packages.value = packages.value.filter((pkg) => !removed.has(pkg.filePath))
      selected.value = new Set()
      if (failed > 0) {
        message.warning(t('pages.varfile.toolbar.deletePartial', { deleted: removed.size, failed }))
      } else {
        message.success(t('pages.varfile.toolbar.deleteDone', { n: removed.size }))
      }
    }
  })
}

/**
 * 排序（原版头卡下拉：创建时间 / 文件名称 / 依赖数量 / 文件大小）。
 *
 * 原版默认「创建时间 ↓」，所以进页面第一屏是最新导入的包；
 * 数字列（创建时间/依赖数/大小）默认降序，文本列默认升序。
 */
type SortField = 'createTime' | 'fileName' | 'dependenciesCount' | 'fileSize'
const sortField = ref<SortField>('createTime')
const sortDesc = ref(true)

/** 原版「···」溢出菜单：依赖优先级设置 + 重新同步索引。 */
const moreActions = computed(() => [
  { label: t('pages.varfile.toolbar.dependencyPriority'), key: 'priority' },
  { label: t('common.refresh'), key: 'refresh', disabled: !appStore.activeGameRoot }
])

function onMoreAction(key: string): void {
  if (key === 'priority') showAdvanced.value = true
  else if (key === 'refresh') void scan()
}

const viewOptions = computed<{ value: ViewMode; icon: string; label: string }[]>(() => [
  { value: 'info', icon: 'info', label: t('pages.varfile.views.info') },
  { value: 'grid', icon: 'grid', label: t('pages.varfile.views.image') },
  { value: 'list', icon: 'list', label: t('pages.varfile.views.list') }
])

const sortOptions = computed(() => [
  { label: t('pages.varfile.sort.createTime'), value: 'createTime' },
  { label: t('pages.varfile.sort.fileName'), value: 'fileName' },
  { label: t('pages.varfile.sort.dependenciesCount'), value: 'dependenciesCount' },
  { label: t('pages.varfile.sort.fileSize'), value: 'fileSize' }
])

const sorted = computed(() => {
  const list = [...filtered.value]
  const dir = sortDesc.value ? -1 : 1
  list.sort((a, b) => {
    switch (sortField.value) {
      case 'fileName':
        return a.fileName.localeCompare(b.fileName) * dir
      case 'dependenciesCount':
        return ((a.dependenciesCount ?? 0) - (b.dependenciesCount ?? 0)) * dir
      case 'fileSize':
        return (a.size - b.size) * dir
      case 'createTime':
      default:
        return ((a.createTime ?? a.mtime) - (b.createTime ?? b.mtime)) * dir
    }
  })
  return list
})

function setSortField(value: SortField): void {
  if (value === sortField.value) {
    sortDesc.value = !sortDesc.value
    return
  }
  sortField.value = value
  // 数字列默认降序（与原名一致），文本列升序
  sortDesc.value = value !== 'fileName'
}

// 原版底部分页（20/页）。分页控件在头卡右侧（原版 header card）。
const page = ref(1)
const pageSize = ref(20)
const paged = computed(() =>
  sorted.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch(
  [
    keyword,
    packages,
    dirFilter,
    collectionFilter,
    favoriteFilter,
    hiddenFilter,
    abnormalOnly,
    typeFilter,
    sortField,
    sortDesc
  ],
  () => {
    page.value = 1
  }
)

// 缩略图按当前页拉取（分页变化即补齐新页）
watch(paged, (list) => void loadThumbs(list), { immediate: true })

// 表格视图不需要缩略图；卡片视图首屏即补齐当前页

// 原版表头不可拖拽（列宽固定、超长包名以省略号收起），这里保留同样行为。

/** 原版类型标签：实心色块 + 白字 12px/600、圆角 2px、高 22。 */
function categoryTag(row: VarRow) {
  const category = normalizeCategory(row.category ?? resolveVarCategory(row.contentTypes))
  return h(
    NTag,
    {
      size: 'small',
      bordered: false,
      color: {
        color: VAR_CATEGORY_COLORS[category] ?? VAR_CATEGORY_COLORS.other,
        textColor: '#fff'
      },
      style: 'font-weight: 600;border-radius:2px'
    },
    { default: () => t(`pages.varfile.categories.${category}`) }
  )
}

/** 列表视图的 40×32 缩略图（原版 `.thumb-placeholder`）。 */
function thumbCell(row: VarRow) {
  const src = thumbOf(row.filePath)
  return h(
    'div',
    {
      style:
        'width:40px;height:32px;border-radius:2px;background:#000;margin:0 auto;display:flex;align-items:center;justify-content:center;overflow:hidden'
    },
    src
      ? [h('img', { src, alt: row.packageName, style: 'width:100%;height:100%;object-fit:cover' })]
      : [
          h(NIcon, { size: 14, style: 'color:rgba(255,255,255,.5)' }, () =>
            h(AppIcon, { name: 'cube' })
          )
        ]
  )
}

/** 表格行点击打开详情抽屉（原版点名称单元格打开右侧抽屉）。 */
function tableRowProps(row: VarRow): { style: string; onClick: () => void } {
  return {
    style: 'cursor:pointer',
    onClick: () => openDrawer(row)
  }
}

/** 原版「创建时间」列格式：`2026/11/22`。 */
const varDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})
function formatVarDate(ms: number): string {
  return Number.isFinite(ms) && ms > 0 ? varDateFormatter.format(new Date(ms)) : '—'
}

const columns = computed<DataTableColumns<VarRow>>(
  () =>
    [
      {
        type: 'selection',
        width: 58
      },
      {
        title: t('pages.varfile.columns.thumb'),
        key: 'thumb',
        width: 69,
        render: (row) => thumbCell(row)
      },
      {
        title: t('pages.varfile.columns.name'),
        key: 'fileName',
        minWidth: 300,
        ellipsis: { tooltip: true },
        render: (row) =>
          h('span', null, [
            h(
              'span',
              { style: 'font-family:var(--vt-font-family-bold);color:var(--vt-primary-text)' },
              `${row.creator}.`
            ),
            row.packageName,
            `.${row.version}`
          ])
      },
      {
        title: t('pages.varfile.columns.type'),
        key: 'category',
        width: 107,
        render: (row) => categoryTag(row)
      },
      {
        title: t('pages.varfile.size'),
        key: 'size',
        width: 107,
        render: (row) => formatBytes(row.size)
      },
      {
        title: t('pages.varfile.columns.status'),
        key: 'status',
        width: 107,
        render: (row) =>
          h(
            NTag,
            {
              size: 'small',
              type: row.parsingStatus === 'Normal' ? 'success' : 'warning'
            },
            {
              default: () =>
                row.parsingStatus === 'Normal'
                  ? t('pages.varfile.statusNormal')
                  : t('pages.varfile.statusAbnormal')
            }
          )
      },
      // 原版列表 8 列：…状态 / 依赖数量 / 被需要 / 创建时间（2026/11/22 格式）
      {
        title: t('pages.varfile.columns.dependenciesCount'),
        key: 'dependenciesCount',
        width: 107,
        render: (row) => h('span', { class: 'vt-num' }, String(row.dependenciesCount ?? 0))
      },
      {
        title: t('pages.varfile.columns.requiredBy'),
        key: 'requiredBy',
        width: 129,
        render: (row) => h('span', { class: 'vt-num' }, String(row.requiredBy ?? 0))
      },
      {
        title: t('pages.varfile.columns.createTime'),
        key: 'createTime',
        width: 193,
        render: (row) => h('span', { class: 'vt-num' }, formatVarDate(row.createTime ?? row.mtime))
      }
    ] as DataTableColumns<VarRow>
)

/**
 * 详情抽屉（U24，对齐 1.2.2 实测 480 宽右侧抽屉）。
 *
 * 三种视图都通过「点行/卡片」打开；勾选框仍走 `@click.stop`，不误触。
 */
const drawerRow = ref<VarRow | null>(null)
const drawerOpen = ref(false)
/** 抽屉里的合集名（按当前 `collectionItemTable` 反查）。 */
const drawerCollections = computed(() => {
  const row = drawerRow.value
  if (!row) return []
  return collections.value
    .filter((collection) => collection.items.includes(row.fileName))
    .map((collection) => collection.name)
})
/** 抽屉里的依赖清单：按需从依赖会话取，缓存到当前行。 */
const drawerDeps = ref<string[]>([])
const drawerDepsFor = ref('')
const drawerDepsLoading = ref(false)
const drawerDependents = ref<string[]>([])
/** 当前库里已安装的包名集合（抽屉依赖行「拥有 / 缺失」判定，主干小写）。 */
const ownedPackageNames = computed(
  () => new Set(packages.value.map((pkg) => pkg.fileName.replace(/\.var$/i, '').toLowerCase()))
)

/**
 * 抽屉「依赖关系」：依赖列表 / 被谁需要 直接查 `packageDependencyTable`
 * （索引时已落库，不必重开 zip）；被预设需要用行上的 `requiredBy` 计数。
 * 必须在打开时主动加载——`v-model:show` 的 `update:show` 只在抽屉自己关闭时触发。
 */
function openDrawer(pkg: VarPackageInfo): void {
  drawerRow.value = pkg as VarRow
  drawerOpen.value = true
  drawerDeps.value = []
  drawerDependents.value = []
  drawerDepsFor.value = ''
  drawerDepsLoading.value = true
  void loadDrawerDeps()
}

async function loadDrawerDeps(): Promise<void> {
  const row = drawerRow.value
  if (!row || drawerDepsFor.value === row.filePath) return
  drawerDepsFor.value = row.filePath
  try {
    const [depsMap, dependents] = await Promise.all([
      queryPackageDependencies([row.fileName]),
      queryDependentsOf(row.fileName)
    ])
    // 异步期间用户可能已切到另一行：只写回仍是当前行的结果
    if (drawerRow.value !== row) return
    drawerDeps.value = depsMap.get(stemOf(row.fileName)) ?? []
    drawerDependents.value = dependents
  } catch {
    if (drawerRow.value !== row) return
    drawerDeps.value = []
    drawerDependents.value = []
  } finally {
    if (drawerRow.value === row) drawerDepsLoading.value = false
  }
}

async function deleteFromDrawer(row: VarRow): Promise<void> {
  try {
    const result = (await api.fs.deleteFilesDetailed([row.filePath])) as {
      ok: boolean
      missing?: boolean
    }[]
    const done = result.some((entry) => entry.ok || entry.missing)
    if (done) {
      packages.value = packages.value.filter((pkg) => pkg.filePath !== row.filePath)
      drawerOpen.value = false
      message.success(t('pages.varfile.drawerDeleted'))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function rescanFromDrawer(row: VarRow): Promise<void> {
  try {
    const info = (await api.var.parse(row.filePath)) as VarPackageInfo | null
    if (!info) return
    const index = packages.value.findIndex((pkg) => pkg.filePath === row.filePath)
    if (index >= 0) packages.value[index] = { ...(info as VarRow), parsingStatus: 'Normal' }
    drawerRow.value = packages.value[index] ?? (row as VarRow)
    message.success(t('pages.varfile.drawerRescan'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function scan(force = false): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  loading.value = true
  try {
    // 先渲染已有索引，让首屏不空等（增量同步可能持续数秒）
    packages.value = (await queryPackages(root)).map(toPackageInfo)
    void loadPrefs()
    await appStore.refreshDatabaseCount()
    // 与启动同步共享同一个 Promise：重复进页不会重复解析
    const summary = await appStore.runLibrarySync(force)
    if (!summary) return
    packages.value = (await queryPackages(root)).map(toPackageInfo)
    lastSync.value = summary
    if (summary.failed > 0) {
      message.warning(
        t('pages.varfile.syncPartial', { failed: summary.failed, total: summary.total })
      )
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    loading.value = false
  }
}

/** 进页面就加载：原版是列表页，不该要求用户先点「刷新」。 */
onMounted(() => {
  void refreshCollections()
  if (appStore.activeGameRoot) void scan()
})

/** 切换库根后重新扫描，避免看到上一个库的残留结果。 */
watch(
  () => appStore.activeGameRoot,
  (next, prev) => {
    if (next && next !== prev) {
      packages.value = []
      // 换库必须清缓存：文件名可能重名，留着会串图（性能计划 P3）
      thumbs.clear()
      thumbsVersion.value += 1
      selected.value = new Set()
      void scan()
    }
  }
)
</script>

<template>
  <section class="var-page">
    <PageTitle :title="t('pages.varfile.title')" />

    <div class="var-page__explorer">
      <!-- 资源库目录树（原版左栏 n-card 220px，标题条 + 内部滚动）：点击目录过滤 -->
      <Panel class="var-page__tree" :title="t('pages.varfile.dirTree')">
        <div class="var-page__tree-inner">
          <!-- 原版首行 [全部]（选中态整行薄荷底） -->
          <button
            type="button"
            class="var-page__tree-item var-page__tree-item--root"
            :class="{ 'var-page__tree-item--active': dirFilter === '' }"
            @click="dirFilter = ''"
          >
            <span class="var-page__tree-label">{{ t('pages.varfile.allDirs') }}</span>
          </button>

          <!-- 原版根节点 AddonPackages（可折叠），点它等价于 [全部] -->
          <button
            type="button"
            class="var-page__tree-item"
            :class="{ 'var-page__tree-item--active': dirFilter === '__addon__' }"
            @click="dirFilter = ''"
          >
            <span
              class="var-page__tree-caret"
              :class="{ 'var-page__tree-caret--open': treeExpanded.has('AddonPackages') }"
              role="button"
              tabindex="-1"
              aria-label="AddonPackages"
              @click.stop="toggleTree('AddonPackages')"
            >
              <NIcon :size="12"><AppIcon name="caret" /></NIcon>
            </span>
            <span class="var-page__tree-label">{{ t('pages.varfile.addonRoot') }}</span>
          </button>

          <template v-if="treeExpanded.has('AddonPackages')">
            <button
              v-for="node in dirTree"
              :key="node.path"
              type="button"
              class="var-page__tree-item"
              :class="{ 'var-page__tree-item--active': dirFilter === node.path }"
              :style="{ paddingLeft: `${24 + node.depth * 24}px` }"
              :title="node.path"
              @click="dirFilter = node.path"
            >
              <!-- 原版目录树：有子目录的节点左侧一个可点的三角，折叠后隐藏子孙 -->
              <span
                class="var-page__tree-caret"
                :class="{
                  'var-page__tree-caret--open': treeExpanded.has(node.path),
                  'var-page__tree-caret--leaf': !node.hasChildren
                }"
                role="button"
                tabindex="-1"
                :aria-label="node.name"
                @click.stop="node.hasChildren && toggleTree(node.path)"
              >
                <NIcon v-if="node.hasChildren" :size="12"><AppIcon name="caret" /></NIcon>
              </span>
              <span class="var-page__tree-label">{{ node.name }}</span>
            </button>
          </template>
        </div>
      </Panel>

      <section class="var-page__main">
        <!-- 工具栏（原版一张卡 + 两个 n-space 行，控件均为 34 高）：
         行1 搜索(208+46) / 筛选合集(211) / 高级筛选 / 从预设选择 / 清除筛选(46)
         行2 全选 / 反选 / 清除选择(46) …… 带上依赖 / ··· / 导出 / 加号 / 合集 / 删除 -->
        <Panel class="var-page__toolbar">
          <div class="var-page__toolbar-inner">
            <div class="var-page__toolbar-row">
              <NInputGroup class="var-page__search">
                <NInput
                  v-model:value="keyword"
                  :placeholder="t('common.search')"
                  :input-props="{ 'aria-label': t('common.search') }"
                  clearable
                />
                <NButton :aria-label="t('common.search')">
                  <template #icon
                    ><NIcon :size="16"><AppIcon name="search" /></NIcon
                  ></template>
                </NButton>
              </NInputGroup>

              <NSelect
                v-model:value="collectionFilter"
                clearable
                class="var-page__collection-filter"
                :options="collectionOptions"
                :disabled="collectionOptions.length === 0"
                :placeholder="t('pages.varfile.filterCollection')"
              />

              <NButton @click="showAdvanced = true">
                {{ t('pages.varfile.advancedFilter') }}
              </NButton>

              <NButton :loading="scanningPreset" @click="selectFromPreset">
                <template #icon
                  ><NIcon :size="15"><AppIcon name="presetDots" /></NIcon
                ></template>
                {{ t('pages.varfile.fromPreset') }}
              </NButton>

              <!-- 原版行 1 没有复位按钮；本仓保留一个只在有筛选时出现的复位入口 -->
              <NTooltip v-if="hasActiveFilters" trigger="hover" :delay="250">
                <template #trigger>
                  <NButton
                    class="var-page__icon-btn"
                    :aria-label="t('pages.varfile.clearFilters')"
                    @click="clearAllFilters"
                  >
                    <template #icon
                      ><NIcon :size="15"><AppIcon name="close" /></NIcon
                    ></template>
                  </NButton>
                </template>
                {{ t('pages.varfile.clearFilters') }}
              </NTooltip>
            </div>

            <div class="var-page__toolbar-row">
              <!-- 原版行 2 左：全选 / 反选 / 清除选择（图标）三键一体 -->
              <NButtonGroup>
                <NButton :disabled="paged.length === 0" @click="toggleAll">
                  <template #icon
                    ><NIcon :size="15"><AppIcon name="selectCircle" /></NIcon
                  ></template>
                  {{ t('common.selectAll') }}
                </NButton>
                <NButton :disabled="paged.length === 0" @click="invertSelection">
                  <template #icon
                    ><NIcon :size="15"><AppIcon name="invert" /></NIcon
                  ></template>
                  {{ t('pages.varfile.invert') }}
                </NButton>
                <NButton
                  class="var-page__icon-btn"
                  :disabled="selected.size === 0"
                  :aria-label="t('pages.varfile.clearSelection')"
                  @click="selected = new Set()"
                >
                  <template #icon
                    ><NIcon :size="15"><AppIcon name="close" /></NIcon
                  ></template>
                </NButton>
              </NButtonGroup>

              <div class="var-page__toolbar-spacer" />

              <!-- 原版行 2 右：带上依赖 + 「···」，再一组 导出 / 加号 / 合集 / 删除 -->
              <NButtonGroup>
                <NButton
                  :type="exportWithDependencies ? 'primary' : 'default'"
                  :secondary="exportWithDependencies"
                  :aria-pressed="exportWithDependencies"
                  @click="exportWithDependencies = !exportWithDependencies"
                >
                  <template #icon
                    ><NIcon :size="15"><AppIcon name="deps" /></NIcon
                  ></template>
                  {{ t('pages.varfile.toolbar.withDependencies') }}
                </NButton>
                <!-- 原版「···」溢出菜单：收纳低频动作（依赖优先级设置、刷新索引） -->
                <NDropdown trigger="click" :options="moreActions" @select="onMoreAction">
                  <NButton class="var-page__icon-btn" :aria-label="t('pages.varfile.toolbar.more')">
                    <template #icon
                      ><NIcon :size="15"><AppIcon name="more" /></NIcon
                    ></template>
                  </NButton>
                </NDropdown>
              </NButtonGroup>

              <NButtonGroup>
                <NTooltip trigger="hover" :delay="250">
                  <template #trigger>
                    <NButton
                      class="var-page__icon-btn"
                      :disabled="selected.size === 0"
                      :aria-label="t('pages.varfile.toolbar.export')"
                      @click="openExport"
                    >
                      <template #icon
                        ><NIcon :size="15"><AppIcon name="export" /></NIcon
                      ></template>
                    </NButton>
                  </template>
                  {{ t('pages.varfile.toolbar.export') }}
                </NTooltip>

                <NTooltip trigger="hover" :delay="250">
                  <template #trigger>
                    <NButton
                      class="var-page__icon-btn"
                      :disabled="selected.size === 0"
                      :aria-label="t('pages.varfile.toolbar.addToCollection')"
                      @click="openCollectionPicker"
                    >
                      <template #icon
                        ><NIcon :size="15"><AppIcon name="addCircle" /></NIcon
                      ></template>
                    </NButton>
                  </template>
                  {{ t('pages.varfile.toolbar.addToCollection') }}
                </NTooltip>

                <NTooltip trigger="hover" :delay="250">
                  <template #trigger>
                    <NButton
                      class="var-page__icon-btn"
                      :aria-label="t('pages.varfile.toolbar.manageCollections')"
                      @click="router.push('/resources/collection')"
                    >
                      <template #icon
                        ><NIcon :size="15"><AppIcon name="collection" /></NIcon
                      ></template>
                    </NButton>
                  </template>
                  {{ t('pages.varfile.toolbar.manageCollections') }}
                </NTooltip>

                <NTooltip trigger="hover" :delay="250">
                  <template #trigger>
                    <NButton
                      class="var-page__icon-btn"
                      type="error"
                      :disabled="selected.size === 0"
                      :aria-label="t('pages.varfile.toolbar.batchDelete')"
                      @click="confirmDeleteSelected"
                    >
                      <template #icon
                        ><NIcon :size="15"><AppIcon name="trash" /></NIcon
                      ></template>
                    </NButton>
                  </template>
                  {{ t('pages.varfile.toolbar.batchDelete') }}
                </NTooltip>
              </NButtonGroup>
            </div>
          </div>
        </Panel>

        <!-- 头卡（原版 header card）：行 1 视图分段 + 排序 + 升降序 + 打开目录，
         行 2 左「共 N 个文件」右分页；控件均为 small（28 高） -->
        <Panel class="var-page__head">
          <div class="var-page__head-inner">
            <div class="var-page__head-row">
              <!-- 原版 n-button-group：未选中仅图标 38 宽，选中项显示文字 99 宽、
               主色 16% 底 + 主色字（primary + secondary），不是实心主色 -->
              <NButtonGroup
                class="var-page__views"
                role="group"
                :aria-label="t('pages.varfile.views.label')"
              >
                <NButton
                  v-for="item in viewOptions"
                  :key="item.value"
                  size="small"
                  :type="view === item.value ? 'primary' : 'default'"
                  :secondary="view === item.value"
                  :aria-pressed="view === item.value"
                  :aria-label="item.label"
                  :title="item.label"
                  @click="view = item.value"
                >
                  <template #icon
                    ><NIcon :size="18"><AppIcon :name="item.icon" /></NIcon
                  ></template>
                  <template v-if="view === item.value">{{ item.label }}</template>
                </NButton>
              </NButtonGroup>

              <NInputGroup class="var-page__sort-group">
                <NSelect
                  :value="sortField"
                  size="small"
                  class="var-page__sort"
                  :options="sortOptions"
                  :aria-label="t('pages.varfile.sort.label')"
                  @update:value="setSortField"
                />
                <NButton
                  size="small"
                  :aria-label="t('pages.varfile.sort.toggle')"
                  :title="t('pages.varfile.sort.toggle')"
                  @click="sortDesc = !sortDesc"
                >
                  <template #icon
                    ><NIcon :size="18"><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon
                  ></template>
                </NButton>
              </NInputGroup>

              <NButton
                size="small"
                :disabled="!appStore.activeGameRoot"
                :aria-label="t('pages.varfile.openDir')"
                :title="t('pages.varfile.openDir')"
                @click="openGameRoot"
              >
                <template #icon
                  ><NIcon :size="18"><AppIcon name="folder" /></NIcon
                ></template>
              </NButton>
            </div>

            <div class="var-page__head-row">
              <span class="var-page__count vt-num">
                {{ t('pages.varfile.totalFiles', { n: sorted.length }) }}
              </span>
              <NPagination
                v-if="sorted.length > 0"
                v-model:page="page"
                v-model:page-size="pageSize"
                class="var-page__pager"
                :item-count="sorted.length"
                :page-sizes="[10, 20, 50, 100]"
                :page-slot="7"
                show-size-picker
              />
            </div>
          </div>
        </Panel>

        <Panel class="var-page__body" padded>
          <Skeleton v-if="loading && packages.length === 0" variant="grid" :count="12" />

          <template v-else-if="sorted.length > 0">
            <!-- 列表视图：原版 9 列 -->
            <!-- 原版表：带边框、单元格 12px 内边距、表头不可拖拽、9 列固定宽 -->
            <NDataTable
              v-if="view === 'list'"
              class="var-page__table"
              :columns="columns"
              :data="paged"
              bordered
              :single-line="false"
              :loading="loading"
              :max-height="560"
              :scroll-x="1200"
              virtual-scroll
              :row-props="tableRowProps"
              :row-key="(row: VarRow) => row.fileName"
              :checked-row-keys="[...selected]"
              @update:checked-row-keys="
                (keys: (string | number)[]) => (selected = new Set(keys.map(String)))
              "
            />

            <!-- 信息视图：缩略图 + 勾选 + 依赖数/被需要/大小 + 名称 -->
            <div v-else-if="view === 'info'" class="var-info-grid">
              <article
                v-for="pkg in paged"
                :key="pkg.fileName"
                class="var-info-card"
                :class="{ 'var-info-card--selected': selected.has(pkg.fileName) }"
                tabindex="0"
                :title="pkg.fileName"
                @click="openDrawer(pkg)"
                @keydown.enter="openDrawer(pkg)"
              >
                <div class="var-info-card__thumb">
                  <img
                    v-if="thumbOf(pkg.filePath)"
                    :src="thumbOf(pkg.filePath)"
                    :alt="pkg.packageName"
                    loading="lazy"
                  />
                  <span v-else class="var-info-card__thumb-empty">
                    <NIcon size="18"><AppIcon name="cube" /></NIcon>
                  </span>
                  <span
                    class="var-info-card__tag"
                    :style="{
                      background: VAR_CATEGORY_COLORS[(pkg.category as VarCategory) ?? 'other']
                    }"
                  >
                    {{ t(`pages.varfile.categories.${pkg.category ?? 'other'}`) }}
                  </span>
                </div>
                <div class="var-info-card__body">
                  <NCheckbox
                    :checked="selected.has(pkg.fileName)"
                    :aria-label="pkg.fileName"
                    class="var-info-card__check"
                    @click.stop
                    @update:checked="toggleSelect(pkg)"
                  />
                  <dl class="var-info-card__meta">
                    <div class="var-info-card__row">
                      <dt>{{ t('pages.varfile.columns.dependenciesCount') }}</dt>
                      <dd class="vt-num">{{ pkg.dependenciesCount ?? 0 }}</dd>
                    </div>
                    <div class="var-info-card__row">
                      <dt>{{ t('pages.varfile.columns.requiredBy') }}</dt>
                      <dd class="vt-num">{{ pkg.requiredBy ?? 0 }}</dd>
                    </div>
                    <div class="var-info-card__row">
                      <dt>{{ t('pages.varfile.size') }}</dt>
                      <dd class="vt-num">{{ formatBytes(pkg.size) }}</dd>
                    </div>
                  </dl>
                  <p class="var-info-card__name">
                    <span class="var-card__creator">{{ pkg.creator }}.</span>{{ pkg.packageName
                    }}<span class="var-card__version">.{{ pkg.version }}</span>
                  </p>
                </div>
              </article>
            </div>

            <!-- 图片视图：原版 grid-card（圆角 4px、90% 缩略图、悬停 3D + 光泽） -->
            <div v-else class="var-grid">
              <article
                v-for="pkg in paged"
                :key="pkg.fileName"
                class="var-card"
                tabindex="0"
                :title="pkg.fileName"
                @click="openDrawer(pkg)"
                @keydown.enter="openDrawer(pkg)"
              >
                <span class="var-card__check">
                  <NCheckbox
                    :checked="selected.has(pkg.fileName)"
                    :aria-label="pkg.fileName"
                    @click.stop
                    @update:checked="toggleSelect(pkg)"
                  />
                </span>
                <div class="var-card__thumb">
                  <img
                    v-if="thumbOf(pkg.filePath)"
                    :src="thumbOf(pkg.filePath)"
                    :alt="pkg.packageName"
                    loading="lazy"
                    class="var-card__thumb-img"
                  />
                  <span v-else class="var-card__thumb-empty">
                    <NIcon size="22"><AppIcon name="cube" /></NIcon>
                  </span>
                  <span
                    class="var-card__tag"
                    :style="{
                      background: VAR_CATEGORY_COLORS[(pkg.category as VarCategory) ?? 'other']
                    }"
                  >
                    {{ t(`pages.varfile.categories.${pkg.category ?? 'other'}`) }}
                  </span>
                  <span v-if="pkg.isLatest" class="var-card__latest">latest</span>
                  <button
                    type="button"
                    class="var-card__star"
                    :class="{ 'var-card__star--on': isFavorite(pkg) }"
                    :aria-label="
                      isFavorite(pkg) ? t('pages.varfile.unfavorite') : t('pages.varfile.favorite')
                    "
                    :aria-pressed="isFavorite(pkg)"
                    @click.stop="toggleFavorite(pkg)"
                  >
                    <NIcon size="15"><AppIcon name="star" /></NIcon>
                  </button>
                </div>
                <div class="var-card__name">
                  <span class="var-card__creator">{{ pkg.creator }}.</span>{{ pkg.packageName
                  }}<span class="var-card__version">.{{ pkg.version }}</span>
                </div>
              </article>
            </div>
          </template>

          <EmptyState
            v-else-if="!appStore.activeGameRoot"
            :description="t('pages.start.noRoot')"
            :hint="t('pages.sweep.needRootHint')"
          >
            <template #action>
              <NButton type="primary" @click="router.push('/resources/libraryDir')">
                {{ t('pages.sweep.goLibrary') }}
              </NButton>
            </template>
          </EmptyState>

          <EmptyState
            v-else
            :description="loading ? t('common.loading') : t('pages.varfile.empty')"
            :hint="loading ? undefined : t('pages.varfile.emptyHint')"
          >
            <template v-if="!loading" #action>
              <NButton secondary @click="scan()">{{ t('common.refresh') }}</NButton>
            </template>
          </EmptyState>
        </Panel>
      </section>
    </div>

    <!-- 高级筛选（D-24）：收藏/隐藏/异常/内容类型；条件即时生效 -->
    <NModal
      v-model:show="showAdvanced"
      preset="card"
      :title="t('pages.varfile.filters.title')"
      style="width: 520px"
    >
      <div class="var-filter-form">
        <label class="var-filter-form__field">
          <span>{{ t('pages.varfile.filters.favorite') }}</span>
          <NSelect v-model:value="favoriteFilter" size="small" :options="favoriteOptions" />
        </label>
        <label class="var-filter-form__field">
          <span>{{ t('pages.varfile.filters.hidden') }}</span>
          <NSelect v-model:value="hiddenFilter" size="small" :options="hiddenOptions" />
        </label>
        <label class="var-filter-form__field var-filter-form__field--wide">
          <span>{{ t('pages.varfile.filters.type') }}</span>
          <NSelect
            v-model:value="typeFilter"
            size="small"
            multiple
            clearable
            :options="typeOptions"
            :placeholder="t('pages.varfile.filters.typePlaceholder')"
          />
        </label>
        <NCheckbox v-model:checked="abnormalOnly" class="var-filter-form__wide">
          {{ t('pages.varfile.filters.abnormal') }}
        </NCheckbox>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton text @click="clearAllFilters">{{ t('pages.varfile.filters.clearAll') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton size="small" @click="showAdvanced = false">
            {{ t('pages.varfile.filters.done') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 导出：复制而非移动；可选择把依赖闭包一起带上 -->
    <NModal
      v-model:show="showExport"
      preset="card"
      :title="t('pages.varfile.exportTitle')"
      style="width: 440px"
    >
      <div class="var-export">
        <p class="var-export__summary">
          {{ t('pages.varfile.exportSummary', { n: selected.size }) }}
        </p>
        <NCheckbox v-model:checked="exportWithDependencies">
          {{ t('pages.varfile.exportWithDependencies') }}
        </NCheckbox>
        <p class="var-export__hint">{{ t('pages.varfile.exportHint') }}</p>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton size="small" @click="showExport = false">{{ t('common.cancel') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton type="primary" size="small" :loading="exporting" @click="exportSelected">
            {{ t('pages.varfile.exportConfirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <CollectionPickerModal
      v-model:show="showCollectionPicker"
      :filenames="collectionTargets"
      @added="onCollectionAdded"
    />

    <!-- VAR 详情抽屉（U24）：480 宽右侧抽屉，六个分区按原版实测 -->
    <VarDetailDrawer
      v-model:show="drawerOpen"
      :row="drawerRow"
      :collections="drawerCollections"
      :category-list="drawerRow?.categoryList ?? []"
      :owned-packages="ownedPackageNames"
      :dependencies="drawerDeps"
      :deps-loading="drawerDepsLoading"
      :dependents="drawerDependents"
      :required-by-presets="drawerRow?.requiredBy ?? 0"
      :thumbnail="drawerRow ? thumbOf(drawerRow.filePath) : undefined"
      @delete="deleteFromDrawer"
      @add-to-collection="
        (row: VarRow) => {
          drawerOpen = false
          openCollectionPickerFor(row)
        }
      "
      @rescan="rescanFromDrawer"
      @update:show="(value: boolean) => (drawerOpen = value)"
    />
  </section>
</template>

<style scoped>
.var-page__collection-filter {
  width: 160px;
}

.var-filter-form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--vt-space-3);
}

.var-filter-form__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.var-filter-form__field--wide,
.var-filter-form__wide {
  grid-column: 1 / -1;
}

.var-filter-form__footer {
  display: flex;
  align-items: center;
  gap: var(--vt-space-2);
}

.var-filter-form__spacer {
  flex: 1;
}

.var-export {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.var-export__summary {
  margin: 0;
  font-size: var(--vt-font-size-md);
}

.var-export__hint {
  margin: 0;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
}

.var-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.var-page__explorer {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
}

.var-page__tree {
  flex: none;
  width: 220px;
  overflow: auto;
}

.var-page__tree-caret {
  display: inline-grid;
  flex: none;
  width: 14px;
  height: 14px;
  place-items: center;
  color: var(--vt-text-tertiary);
  transition: transform 0.15s ease;
}

.var-page__tree-caret--open {
  transform: rotate(90deg);
}

.var-page__tree-caret--leaf {
  visibility: hidden;
}

.var-page__tree-inner {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--vt-space-3);
}

.var-page__tree-item {
  display: flex;
  gap: 6px;
  align-items: center;
  min-height: 30px;
  padding: 0 10px;
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
  opacity: 0.75;
}

.var-page__tree-item:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.var-page__tree-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.var-page__tree-label {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-page__tree-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.var-page__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

/* 工具栏行内控件间隔 8px（原版 n-space 行内 size=small）；行间距 12 */
.var-page__search {
  flex: none;
  width: 145px;
}

/* 原版图标按钮统一 46 宽（与文字按钮同高 34） */
.var-page__icon-btn {
  width: 46px;
}

/* 工具栏面板：内容自己给 12px 内边距（原版工具栏卡片为紧凑条） */
.var-page__toolbar {
  flex: none;
}

.var-page__toolbar-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
}

.var-page__toolbar-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.var-page__toolbar-spacer {
  flex: 1;
}

/* 索引同步摘要：低调的次要信息，不抢按钮视觉 */
.var-page__sync {
  overflow: hidden;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 头卡（原版 header card）：两行 28 高控件、padding 12/16、行间距 12 */
.var-page__head {
  flex: none;
}

.var-page__head-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
}

.var-page__head-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

/* 视图分段控件（原版 n-button-group + small 按钮）：
   未选中 38×28 仅图标，选中显示文字（约 99 宽），选中态主色 16% 底 + 主色字 */
.var-page__views :deep(.n-button) {
  padding: 0 10px;
  font-size: var(--vt-font-size-base);
}

.var-page__views :deep(.n-button--primary-type.n-button--secondary) {
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
  color: var(--vt-primary-text);
}

.var-page__views :deep(.n-button__icon) {
  margin-right: 6px;
}

/* 排序下拉 + 升降序按钮连成一体（原版 n-input-group，下拉 100 宽） */
.var-page__sort-group {
  flex: none;
  width: auto;
}

.var-page__sort {
  width: 100px;
}

/* 头卡第二行（原版：左「共 N 个文件」，右分页）占满整行 */
.var-page__count {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

/* 分页推到第二行右端 */
.var-page__pager {
  margin-left: auto;
}

/* 内容面板：吃满剩余高度，内部滚动 */
.var-page__body {
  flex: 1;
  overflow: auto;
}

/* 原版表格：带边框、单元格 12px 内边距（n-data-table medium）、行高 57 */
.var-page__table :deep(.n-data-table-th),
.var-page__table :deep(.n-data-table-td) {
  padding: 12px;
}

.var-page__table :deep(.n-data-table-th) {
  font-weight: 500;
}

/* 原版行可点（打开详情抽屉） */
.var-page__table :deep(.n-data-table-tr) {
  cursor: pointer;
}

/* 原版 grid-view：n-grid gap 16，772 宽下列宽 134（5 列）；
   用 auto-fill minmax(120px,1fr) 复现同一切分。 */
.var-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 16px;
}

/* 图片视图的分类标签（原版 grid-thumb-tag：右上 6px、22 高、圆角 2、白字 600） */
.var-card__tag {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  padding: 0 7px;
  font-size: 12px;
  font-weight: 400;
  line-height: 22px;
  color: #fff;
  border-radius: 2px;
}

/* 信息视图：原版 var-info-card 360×156、内容 12px、缩略图 100×100 圆角 6 */
.var-info-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 16px;
}

.var-info-card {
  display: flex;
  gap: 12px;
  padding: 12px;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.var-info-card:hover {
  border-color: color-mix(in srgb, var(--vt-primary) 40%, var(--vt-border));
  box-shadow: var(--vt-shadow-md);
}

.var-info-card--selected {
  border-color: var(--vt-primary);
  outline: 1px solid var(--vt-primary);
  outline-offset: -1px;
}

.var-info-card__thumb {
  position: relative;
  flex: none;
  width: 100px;
  height: 100px;
  overflow: hidden;
  background: #000;
  border-radius: 6px;
}

.var-info-card__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.var-info-card__thumb-empty {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  color: rgb(255 255 255 / 45%);
}

/* 信息卡上的分类角标（原版 thumb-tag：右上 4px） */
.var-info-card__tag {
  position: absolute;
  top: 4px;
  right: 4px;
  padding: 0 5px;
  font-size: 11px;
  font-weight: 400;
  line-height: 18px;
  color: #fff;
  border-radius: 2px;
}

.var-info-card__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.var-info-card__check {
  align-self: flex-start;
  font-size: var(--vt-font-size-sm);
}

.var-info-card__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
}

.var-info-card__row {
  display: flex;
  gap: var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.var-info-card__row dt {
  flex: none;
  min-width: 56px;
  color: var(--vt-text-tertiary);
}

.var-info-card__row dd {
  margin: 0;
}

/* 名称：原版信息卡底部主色加粗文件名 */
.var-info-card__name {
  margin: auto 0 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  font-weight: 400;
  color: var(--vt-primary-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 grid-card：圆角 4px、无内边距（缩略图贴边）、悬停立体 + 光泽扫过 */
.var-card {
  position: relative;
  overflow: hidden;
  text-align: center;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
  transition:
    transform 0.3s ease,
    box-shadow 0.3s ease,
    border-color 0.3s ease;
  transform-style: preserve-3d;
  user-select: none;
}

/* 光泽扫过：原版 ::after（105deg 白色渐变，宽 60%） */
.var-card::after {
  position: absolute;
  top: 0;
  left: -100%;
  z-index: 3;
  width: 60%;
  height: 100%;
  content: '';
  background: linear-gradient(105deg, transparent 20%, rgb(255 255 255 / 15%) 50%, transparent 80%);
  pointer-events: none;
}

.var-card:hover {
  z-index: 1;
  border-color: color-mix(in srgb, var(--vt-primary) 70%, transparent);
  box-shadow: 0 6px 24px color-mix(in srgb, var(--vt-primary) 30%, transparent);
  transform: perspective(800px) scale(1.1) rotateX(10deg);
}

.var-card:hover::after {
  animation: vt-shine-sweep var(--vt-dur-shine) ease forwards;
}

.var-card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 缩略图：padding-top 90%（原版 grid-thumb） */
.var-card__thumb {
  position: relative;
  width: 100%;
  padding-top: 90%;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm);
}

.var-card__thumb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 原版 grid-card:hover .grid-thumb-img img { filter: brightness(1.1) } */
.var-card:hover .var-card__thumb-img {
  filter: brightness(1.1);
  transition: filter 0.3s ease;
}

.var-card__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 40%);
}

.var-card__check {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 4;
  padding: 8px;
}

.var-card__latest {
  position: absolute;
  top: 6px;
  right: 6px;
  padding: 0 5px;
  font-size: var(--vt-font-size-xs);
  line-height: 16px;
  color: var(--vt-primary-text);
  background: rgb(0 0 0 / 60%);
  border-radius: var(--vt-radius-sm);
}

/* 收藏星标（alignment-plan A3）：右下角，未收藏时半透明，已收藏主色实心 */
.var-card__star {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: color-mix(in srgb, var(--vt-bg-elevated) 82%, transparent);
  color: var(--vt-text-tertiary);
  cursor: pointer;
  opacity: 0;
  transition:
    opacity 0.15s,
    color 0.15s;
}

.var-card:hover .var-card__star,
.var-card:focus-within .var-card__star,
.var-card__star--on {
  opacity: 1;
}

.var-card__star--on {
  color: var(--vt-primary);
}

.var-card__star:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 名称：原版 grid-name-container padding 8px + grid-name 两行截断
 * （min-height/max-height 2.8em、行高 1.4）→ 总高 55px */
.var-card__name {
  display: -webkit-box;
  /* 原版 grid-name 39px（2.8em @14px）+ 容器上下 8px = 55px；
     本仓全局 border-box，故把 padding 计入高度 */
  min-height: calc(2.8em + 16px);
  max-height: calc(2.8em + 16px);
  padding: 8px;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  line-height: 1.4;
  text-align: left;
  word-break: break-all;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

/* 原版把「作者.」加粗、版本号后缀以普通字重呈现 */
.var-card__creator {
  font-weight: 400;
}

.var-card__version {
  opacity: 0.75;
}

@media (prefers-reduced-motion: reduce) {
  .var-card {
    transition: none;
  }

  .var-card:hover {
    transform: none;
  }

  .var-card:hover::after {
    animation: none;
  }
}
</style>
