<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  NButton,
  NButtonGroup,
  NCheckbox,
  NCheckboxGroup,
  NDataTable,
  NIcon,
  NInput,
  NInputGroup,
  NModal,
  NPagination,
  NRadio,
  NRadioGroup,
  NSelect,
  NSpace,
  NSwitch,
  NTag,
  NTooltip,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import CollectionPickerModal from '../../components/collection/CollectionPickerModal.vue'
import PresetSelectModal from '../../components/preset/PresetSelectModal.vue'
import VarDetailDrawer from '../../components/var/VarDetailDrawer.vue'
import { PACKAGE_SYNC_TASK_ID, useAppStore } from '../../stores/app'
import { api } from '../../api'
import { LruCache } from '../../utils/lru-cache'
import { mapConcurrent } from '../../utils/concurrency'
import { joinRoot } from '../../utils/path'
import { trashFailedPaths, trashRemovedPaths } from '../../utils/trash'
import {
  STORE_KEY,
  type VarFilesSortField,
  type VarFilesViewMode,
  type VarPackageInfo
} from '@vamtidy/contracts'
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
import {
  invertSelection as invertFilterSelection,
  selectAllInFilter
} from '../../utils/var-selection'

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
const route = useRoute()
const message = useMessage()
const appStore = useAppStore()

const loading = ref(false)
/**
 * 搜索：原版输入框只做草稿，按回车或点搜索按钮才应用（实测输入 `Monika`
 * 计数仍是 4150）。点击搜索图标打开「搜索 VAR 文件」弹窗（400 宽），
 * 里面有输入框、搜索按钮与可清空的搜索历史（`n-list`）。
 */
const keyword = ref('')
const appliedKeyword = ref('')
const showSearch = ref(false)
const searchDraft = ref('')
const searchHistory = ref<string[]>([])
const SEARCH_HISTORY_KEY = 'varfile.searchHistory'
const SEARCH_HISTORY_MAX = 20

async function loadSearchHistory(): Promise<void> {
  try {
    const stored = (await api.store.get(STORE_KEY.uiState)) as Record<string, unknown> | undefined
    const list = stored?.[SEARCH_HISTORY_KEY]
    searchHistory.value = Array.isArray(list)
      ? list.filter((item): item is string => typeof item === 'string').slice(0, SEARCH_HISTORY_MAX)
      : []
  } catch {
    searchHistory.value = []
  }
}

async function saveSearchHistory(next: string[]): Promise<void> {
  searchHistory.value = next
  try {
    const stored = ((await api.store.get(STORE_KEY.uiState)) as Record<string, unknown>) ?? {}
    await api.store.set(STORE_KEY.uiState, { ...stored, [SEARCH_HISTORY_KEY]: next })
  } catch {
    // 历史只是便利项，写失败不影响搜索
  }
}

/** 应用搜索词：列表与计数立即更新，并落一条历史（去重后置顶）。 */
async function applySearch(value: string): Promise<void> {
  const term = String(value ?? '').trim()
  appliedKeyword.value = term
  keyword.value = term
  if (term && !searchHistory.value.includes(term)) {
    await saveSearchHistory([term, ...searchHistory.value].slice(0, SEARCH_HISTORY_MAX))
  }
}

function openSearch(): void {
  searchDraft.value = appliedKeyword.value
  showSearch.value = true
  void loadSearchHistory()
}

function submitSearch(): void {
  void applySearch(searchDraft.value)
  showSearch.value = false
}

function clearSearchHistory(): void {
  void saveSearchHistory([])
}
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
type ViewMode = VarFilesViewMode
const view = ref<ViewMode>('grid')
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

const filtered = computed(() => {
  const base = filterVarRows(packages.value, {
    keyword: appliedKeyword.value,
    dir: dirFilter.value,
    dirOf: relDir,
    collectionItems: activeCollectionItems.value,
    favoriteFilter: favoriteFilter.value,
    hiddenFilter: hiddenFilter.value,
    abnormalOnly: fileStatus.value === 'abnormal',
    categories: typeFilter.value,
    excludeCategories: excludeTypes.value,
    favorites: favoriteNames.value,
    hidden: hiddenNames.value
  })
  if (!selectedOnly.value) return base
  return base.filter((row) => selected.value.has(row.filePath))
})

// 左侧资源库目录树（原版 varfile 左栏）：按 AddonPackages 下相对目录聚合。
const dirFilter = ref('')
/** 点目录树：清空选中、关闭详情抽屉、页码归 1（原版同口径）。 */
function selectDir(path: string): void {
  dirFilter.value = path
  selected.value = new Set()
  drawerOpen.value = false
  page.value = 1
}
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
const collectionFilter = ref<string[]>([])
/** 选中合集的成员并集；空数组表示不按合集筛选（原版是多选 select）。 */
const activeCollectionItems = computed<Set<string> | null>(() => {
  if (collectionFilter.value.length === 0) return null
  const items = new Set<string>()
  for (const collection of collections.value) {
    if (!collectionFilter.value.includes(collection.id)) continue
    for (const item of collection.items) items.add(item)
  }
  return items
})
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
const fileStatus = ref<'all' | 'normal' | 'abnormal'>('all')
const typeFilter = ref<string[]>([])
/** 排除类型（原版「排除类型」多选）：命中即排除。 */
const excludeTypes = ref<string[]>([])
const showAdvanced = ref(false)

/**
 * 「筛选类型 / 排除类型」的选项：原版实测固定 7 项、顺序固定、**没有「其他」**
 * （CDP: ["外观","服饰","发型","场景","插件","姿势","资产"]），筛的是展示分类
 * `basePackageTable.category`，不是 contentList 的顶层词（`Custom` / `Saves`）。
 */
const typeOptions = computed(() =>
  VAR_CATEGORY_ORDER.filter((category) => category !== 'other').map((category) => ({
    label: t(`pages.varfile.categories.${category}`),
    value: category
  }))
)

const activeFilterCount = computed(
  () =>
    (favoriteFilter.value !== 'all' ? 1 : 0) +
    (hiddenFilter.value !== 'all' ? 1 : 0) +
    (fileStatus.value !== 'all' ? 1 : 0) +
    (typeFilter.value.length > 0 ? 1 : 0) +
    (excludeTypes.value.length > 0 ? 1 : 0)
)

/** 任一筛选（含搜索词与目录）生效时才出现复位按钮——原版无此按钮，避免常驻多一个控件。 */
const hasActiveFilters = computed(
  () =>
    activeFilterCount.value > 0 ||
    collectionFilter.value.length > 0 ||
    appliedKeyword.value !== '' ||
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

const fileStatusOptions = computed(() => [
  { label: t('pages.varfile.filters.all'), value: 'all' },
  { label: t('pages.varfile.filters.abnormalOnlyStatus'), value: 'abnormal' }
])

function clearAdvancedFilters(): void {
  favoriteFilter.value = 'all'
  hiddenFilter.value = 'all'
  fileStatus.value = 'all'
  typeFilter.value = []
  excludeTypes.value = []
}

function clearAllFilters(): void {
  clearAdvancedFilters()
  collectionFilter.value = []
  keyword.value = ''
  appliedKeyword.value = ''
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

/**
 * 选中集：键为 `filepath`，范围是当前筛选结果（跨页保留，1.2.2 同口径）。
 * 勾选后工具栏出现「清空 / 查看已选的 N 个文件」。
 */
const selected = ref<Set<string>>(new Set())
/** 当前页是否已经全选（原版「全选」按钮变主色浅底）。 */
const pageAllSelected = computed(
  () => paged.value.length > 0 && paged.value.every((pkg) => selected.value.has(pkg.filePath))
)
/** 「查看已选的 N 个文件」：只看勾选结果，再次点击或清空选择即退出。 */
const selectedOnly = ref(false)
watch(
  () => selected.value.size,
  (size) => {
    if (size === 0) selectedOnly.value = false
  }
)

function toggleSelect(pkg: VarPackageInfo): void {
  const next = new Set(selected.value)
  if (next.has(pkg.filePath)) next.delete(pkg.filePath)
  else next.add(pkg.filePath)
  selected.value = next
}

/** 全选 = 当前筛选结果并入已选（原版 `handleSelectAll`，不是当前页）。 */
function toggleAll(): void {
  selected.value = selectAllInFilter(
    selected.value,
    filtered.value.map((pkg) => pkg.filePath)
  )
}

/** 反选 = 筛选集内取反，筛选集之外保留（原版 `handleInverseSelect`）。 */
function invertSelection(): void {
  selected.value = invertFilterSelection(
    selected.value,
    filtered.value.map((pkg) => pkg.filePath)
  )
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
  collectionTargets.value = packages.value
    .filter((pkg) => selected.value.has(pkg.filePath))
    .map((pkg) => pkg.fileName)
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
    collectionFilter.value = collectionFilter.value.filter((id) =>
      data.collections.some((item) => item.id === id)
    )
  } catch {
    // 合集库暂时读不到时不影响 VAR 列表；筛选下拉保持空。
  }
}

/** 从预设选择：弹窗勾选预设 → 解析依赖 → 自动勾选库内匹配的 VAR。 */
const scanningPreset = ref(false)
const showPresetSelect = ref(false)

async function applyPresetSelection(paths: string[]): Promise<void> {
  if (paths.length === 0) return
  scanningPreset.value = true
  let sessionId = ''
  try {
    const begun = await api.capsule.presetDepsBegin(paths)
    sessionId = begun?.sessionId ?? ''
    if (!sessionId) {
      message.error(t('pages.varfile.presetSessionFailed'))
      return
    }
    const dependencies = new Set<string>()
    await mapConcurrent(paths, 3, async (file) => {
      const result = await api.capsule.presetDepsGet(sessionId, file)
      for (const dependency of result?.dependencies ?? []) dependencies.add(dependency)
    })
    const matched = matchPresetDependencies([...dependencies], packages.value)
    const pathByName = new Map(packages.value.map((pkg) => [pkg.fileName, pkg.filePath]))
    selected.value = new Set(
      matched.files
        .map((fileName) => pathByName.get(fileName))
        .filter((filePath): filePath is string => Boolean(filePath))
    )
    if (matched.files.length === 0) {
      message.warning(t('pages.varfile.presetNoMatch', { n: dependencies.size }))
    } else {
      message.success(t('pages.varfile.presetAutoSelected', { n: matched.files.length }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
    scanningPreset.value = false
  }
}

/**
 * 导出所选包（原版 `ExportPackages`，480×370）。
 *
 * 原版字段：操作方式（复制到 / 移动到）、目标路径（输入框 + 选择…）、
 * 同名文件处理（覆盖 / 跳过开关 + 当前策略说明）、取消 / 开始复制。
 * 「带上依赖」是本仓扩展选项（原版没有），保留在弹窗内。
 */
const showExport = ref(false)
const exportWithDependencies = ref(false)
const exporting = ref(false)
const exportMode = ref<'copy' | 'move'>('copy')
const exportTarget = ref('')
const exportOverwrite = ref(false)

function openExport(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.exportEmpty'))
    return
  }
  showExport.value = true
}

async function pickExportTarget(): Promise<void> {
  const folder = (await api.path.selectFolder()) as string | null
  if (typeof folder === 'string' && folder) exportTarget.value = folder
}

async function expandWithDependencies(
  initial: string[]
): Promise<{ files: string[]; missing: number }> {
  return expandDependencyFiles(initial, packages.value, queryPackageDependencies)
}

async function exportSelected(): Promise<void> {
  if (exporting.value || selected.value.size === 0) return
  if (!exportTarget.value.trim()) {
    message.warning(t('pages.varfile.exportTargetRequired'))
    return
  }
  exporting.value = true
  try {
    // 选择键是 filepath；依赖闭包工具按 fileName 计算，进出各转换一次。
    const selectedRows = packages.value.filter((pkg) => selected.value.has(pkg.filePath))
    const selectedNames = selectedRows.map((pkg) => pkg.fileName)
    const expanded = exportWithDependencies.value
      ? await expandWithDependencies(selectedNames)
      : { files: selectedNames, missing: 0 }
    const pathByFile = new Map(packages.value.map((pkg) => [pkg.fileName, pkg.filePath]))
    const items = expanded.files
      .map((filename) => ({ from: pathByFile.get(filename), name: filename }))
      .filter((item): item is { from: string; name: string } => Boolean(item.from))
    if (items.length === 0) {
      message.warning(t('pages.varfile.exportNoFiles'))
      return
    }
    const result = (await (exportMode.value === 'move'
      ? api.fs.moveFilesToFolder(items, exportOverwrite.value, exportTarget.value)
      : api.fs.exportFiles(items, exportOverwrite.value, exportTarget.value))) as {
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

/**
 * 批量删除（原版 `BatchDeleteDialog`，500×248 卡片弹窗）：
 * 已选 N 个包 / 「删除所选包的依赖」开关（只删没被其他资源需要的依赖）/
 * 「将要删除 N 个包，是否确认？」+ 确认删除 / 取消。
 */
const showDelete = ref(false)
const deleteWithDeps = ref(false)

function confirmDeleteSelected(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.toolbar.deleteEmpty'))
    return
  }
  deleteWithDeps.value = false
  showDelete.value = true
}

async function runDelete(): Promise<void> {
  const targets = packages.value.filter((pkg) => selected.value.has(pkg.filePath))
  if (targets.length === 0) return
  // 「删除所选包的依赖」：只删既被选中、又没有被其他保留包需要的包（原版描述）
  let paths = targets.map((pkg) => pkg.filePath)
  if (deleteWithDeps.value) {
    const kept = packages.value.filter((pkg) => !selected.value.has(pkg.filePath))
    const dependencyMap = await queryPackageDependencies(kept.map((pkg) => pkg.fileName))
    const requiredByKept = new Set<string>()
    for (const deps of dependencyMap.values()) {
      for (const dep of deps) requiredByKept.add(dep.toLowerCase())
    }
    paths = targets
      .filter((pkg) => !requiredByKept.has(`${pkg.creator}.${pkg.packageName}`.toLowerCase()))
      .map((pkg) => pkg.filePath)
  }
  if (paths.length === 0) {
    showDelete.value = false
    message.info(t('pages.varfile.toolbar.deleteNothing'))
    return
  }
  const results = await api.fs.deleteFilesDetailed(paths)
  const removed = new Set(trashRemovedPaths(results))
  const failed = trashFailedPaths(results).length
  packages.value = packages.value.filter((pkg) => !removed.has(pkg.filePath))
  selected.value = new Set()
  showDelete.value = false
  if (failed > 0) {
    message.warning(t('pages.varfile.toolbar.deletePartial', { deleted: removed.size, failed }))
  } else {
    message.success(t('pages.varfile.toolbar.deleteDone', { n: removed.size }))
  }
}

/**
 * 排序（原版头卡下拉：创建时间 / 文件名称 / 依赖数量 / 文件大小）。
 *
 * 原版默认「创建时间 ↓」，所以进页面第一屏是最新导入的包；
 * 数字列（创建时间/依赖数/大小）默认降序，文本列默认升序。
 */
type SortField = VarFilesSortField
const sortField = ref<SortField>('createTime')
const sortDesc = ref(true)

/** 原版「···」溢出菜单：依赖优先级设置 + 重新同步索引。 */
/**
 * 「设置到…」（原版 `MoveToCollection`，450×562）：把选中的包批量加入/移除
 * 「隐藏列表 / 收藏列表」旁车。语义与收藏星标完全一致，只是批量入口。
 */
const showSetTo = ref(false)
const setToList = ref<'hide' | 'fav'>('hide')
const setToAction = ref<'add' | 'remove'>('add')
const setToTypes = ref<string[]>(['scene'])
const setToBusy = ref(false)

function openSetTo(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.selection.empty'))
    return
  }
  showSetTo.value = true
}

/** 原版「选择操作范围」只列场景/服饰/发型，按包的 contentTypes 判定。 */
const setToTypeOptions = computed(() => [
  { label: t('pages.varfile.categories.scene'), value: 'scene' },
  { label: t('pages.varfile.categories.clothes'), value: 'clothes' },
  { label: t('pages.varfile.categories.hair'), value: 'hair' }
])

function setToMatches(pkg: VarRow): boolean {
  if (setToTypes.value.length === 0) return true
  return setToTypes.value.some(
    (type) => normalizeCategory(pkg.category) === type || pkg.contentTypes.includes(type)
  )
}

async function runSetTo(): Promise<void> {
  if (setToBusy.value || !prefsDir.value) return
  const targets = packages.value
    .filter((pkg) => selected.value.has(pkg.filePath) && setToMatches(pkg))
    .map((pkg) => pkg.fileName)
  if (targets.length === 0) {
    message.warning(t('pages.varfile.setTo.nothing'))
    return
  }
  setToBusy.value = true
  try {
    const on = setToAction.value === 'add'
    const kind: 'fav' | 'hide' = setToList.value
    if (on) await api.pref.setList(prefsDir.value, targets, kind, true)
    else await api.pref.removeList(prefsDir.value, targets, kind)
    // 立即刷新本页的收藏/隐藏集合，筛选与星标都跟上
    await loadPrefs()
    showSetTo.value = false
    message.success(
      t(on ? 'pages.varfile.setTo.done' : 'pages.varfile.setTo.removed', { n: targets.length })
    )
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    setToBusy.value = false
  }
}

/**
 * 「设置依赖获取优先级」（原版工具栏 `···` 位置就是这颗按钮，不是溢出菜单）。
 *
 * 原版弹窗 600×251：一句说明 + 目录优先级列表（每行目录名 + 完整路径 +
 * 上移/下移两颗按钮）+ 取消/保存。原版只列 `AddonPackages` 一个目录，
 * 本仓按库根下的实际目录列全部候选。
 */
const showPriority = ref(false)
const priorityDirs = ref<string[]>([])
const prioritySaving = ref(false)

/**
 * 原版列表里的每一项是一个 `AddonPackages` 目录（同名文件按此顺序取）。
 * 本仓支持多库根，所以按库根列各自的 `AddonPackages`；保存的是完整路径。
 */
async function loadPriorityDirs(): Promise<void> {
  const roots = appStore.gameRoots
  if (roots.length === 0) {
    priorityDirs.value = []
    return
  }
  const all = roots.map((root) => joinRoot(root, 'AddonPackages'))
  try {
    const stored = (await api.store.get(STORE_KEY.dependencyPathPriority)) as unknown
    const saved = Array.isArray(stored)
      ? stored.filter((item): item is string => typeof item === 'string')
      : []
    const lower = (value: string) => value.replace(/\//g, '\\').toLowerCase()
    const savedLower = new Set(saved.map(lower))
    priorityDirs.value = [
      ...saved.filter((path) => all.some((item) => lower(item) === lower(path))),
      ...all.filter((item) => !savedLower.has(lower(item)))
    ]
  } catch {
    priorityDirs.value = all
  }
}

function openPriority(): void {
  showPriority.value = true
  void loadPriorityDirs()
}

/** 列表主文案：目录名（原版第一行 `AddonPackages`；多库根时同名，靠第二行路径区分）。 */
const PRIORITY_ENTRY_NAME = 'AddonPackages'

function movePriority(index: number, delta: number): void {
  const next = [...priorityDirs.value]
  const target = index + delta
  if (target < 0 || target >= next.length) return
  ;[next[index], next[target]] = [next[target], next[index]]
  priorityDirs.value = next
}

async function savePriority(): Promise<void> {
  if (prioritySaving.value) return
  prioritySaving.value = true
  try {
    await api.store.set(STORE_KEY.dependencyPathPriority, [...priorityDirs.value])
    showPriority.value = false
  } finally {
    prioritySaving.value = false
  }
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

// 原版底部分页（20/页，可选 20/50/100/200）。分页控件在头卡右侧（原版 header card）。
const page = ref(1)
const pageSize = ref(20)
const PAGE_SIZES = [20, 50, 100, 200] as const

/** 视图 / 排序 / 方向 / 页大小四个键与 1.2.2 同名，进页面回填。 */
const VIEW_MODES: readonly ViewMode[] = ['info', 'grid', 'list']
const SORT_FIELDS: readonly SortField[] = [
  'createTime',
  'fileName',
  'dependenciesCount',
  'fileSize'
]

async function loadViewPreferences(): Promise<void> {
  try {
    const [size, mode, field, by] = await Promise.all([
      api.store.get(STORE_KEY.varFilesPageSize),
      api.store.get(STORE_KEY.varFilesViewMode),
      api.store.get(STORE_KEY.varFilesSortField),
      api.store.get(STORE_KEY.varFilesSortBy)
    ])
    if (typeof size === 'number' && (PAGE_SIZES as readonly number[]).includes(size)) {
      pageSize.value = size
    }
    if (typeof mode === 'string' && VIEW_MODES.includes(mode as ViewMode)) {
      view.value = mode as ViewMode
    }
    if (typeof field === 'string' && SORT_FIELDS.includes(field as SortField)) {
      sortField.value = field as SortField
    }
    if (by === 'asc' || by === 'desc') sortDesc.value = by === 'desc'
  } catch {
    // 读不到就用默认值（grid / 创建时间 ↓ / 20 条）
  }
}

watch([view, sortField, sortDesc, pageSize], ([mode, field, desc, size]) => {
  void api.store.set(STORE_KEY.varFilesViewMode, mode).catch(() => undefined)
  void api.store.set(STORE_KEY.varFilesSortField, field).catch(() => undefined)
  void api.store.set(STORE_KEY.varFilesSortBy, desc ? 'desc' : 'asc').catch(() => undefined)
  void api.store.set(STORE_KEY.varFilesPageSize, size).catch(() => undefined)
})
const paged = computed(() =>
  sorted.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch(
  [
    keyword,
    appliedKeyword,
    packages,
    dirFilter,
    collectionFilter,
    favoriteFilter,
    hiddenFilter,
    fileStatus,
    typeFilter,
    excludeTypes,
    sortField,
    sortDesc,
    pageSize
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
        width: 322,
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
    const result = await api.fs.deleteFilesDetailed([row.filePath])
    const done = trashRemovedPaths(result).length > 0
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
/** 包同步期间每 2 秒刷新一次索引（原版 `AUTO_REFRESH_INTERVAL = 2e3`）。 */
const AUTO_REFRESH_INTERVAL = 2000
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null

function stopAutoRefresh(): void {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer)
  autoRefreshTimer = null
}

function startAutoRefresh(): void {
  if (autoRefreshTimer) return
  autoRefreshTimer = setInterval(() => {
    const root = appStore.activeGameRoot
    if (!root) return
    void queryPackages(root)
      .then((records) => {
        packages.value = records.map(toPackageInfo)
      })
      .catch(() => undefined)
  }, AUTO_REFRESH_INTERVAL)
}

watch(
  () =>
    appStore.backgroundTasks.some(
      (task) => task.id === PACKAGE_SYNC_TASK_ID && task.status === 'running'
    ),
  (running) => {
    if (running) startAutoRefresh()
    else stopAutoRefresh()
  }
)

onUnmounted(stopAutoRefresh)

onMounted(() => {
  // 统计页「查看全部异常包 →」：`/resources/varfile?filterAbnormal=true`
  const abnormalQuery = route.query.filterAbnormal
  if (
    abnormalQuery === 'true' ||
    (Array.isArray(abnormalQuery) && abnormalQuery.includes('true'))
  ) {
    fileStatus.value = 'abnormal'
    showAdvanced.value = true
  }
  void refreshCollections()
  void loadViewPreferences()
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
            @click="selectDir('')"
          >
            <span class="var-page__tree-label">{{ t('pages.varfile.allDirs') }}</span>
          </button>

          <!-- 原版根节点 AddonPackages（可折叠），点它等价于 [全部] -->
          <button
            type="button"
            class="var-page__tree-item"
            :class="{ 'var-page__tree-item--active': dirFilter === '__addon__' }"
            @click="selectDir('')"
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
              @click="selectDir(node.path)"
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
              <!-- 原版：输入框是草稿，回车或点搜索按钮才应用；点按钮同时打开搜索弹窗 -->
              <NInputGroup class="var-page__search">
                <NInput
                  v-model:value="keyword"
                  :placeholder="t('common.search')"
                  :input-props="{ 'aria-label': t('common.search') }"
                  clearable
                  @keydown.enter="applySearch(keyword)"
                />
                <NButton :aria-label="t('common.search')" @click="openSearch">
                  <template #icon
                    ><NIcon :size="16"><AppIcon name="search" /></NIcon
                  ></template>
                </NButton>
              </NInputGroup>

              <!-- 原版「筛选合集」是多选 select（可同时按多个合集的并集过滤） -->
              <NSelect
                v-model:value="collectionFilter"
                multiple
                clearable
                max-tag-count="responsive"
                class="var-page__collection-filter"
                :options="collectionOptions"
                :disabled="collectionOptions.length === 0"
                :placeholder="t('pages.varfile.filterCollection')"
              />

              <NButton @click="showAdvanced = true">
                {{ t('pages.varfile.advancedFilter') }}
              </NButton>

              <NButton :loading="scanningPreset" @click="showPresetSelect = true">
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
                    :aria-label="t('pages.varfile.clearFiltersAll')"
                    @click="clearAllFilters"
                  >
                    <template #icon
                      ><NIcon :size="15"><AppIcon name="close" /></NIcon
                    ></template>
                  </NButton>
                </template>
                {{ t('pages.varfile.clearFiltersAll') }}
              </NTooltip>
            </div>

            <div class="var-page__toolbar-row">
              <!-- 原版行 2 左：全选 / 反选 / 清除选择（图标）三键一体 -->
              <NButtonGroup>
                <!-- 原版：全选在当前页全选后变主色浅底（primary + secondary） -->
                <NButton
                  :type="pageAllSelected ? 'primary' : 'default'"
                  :secondary="pageAllSelected"
                  :disabled="filtered.length === 0"
                  @click="toggleAll"
                >
                  <template #icon
                    ><NIcon :size="15"><AppIcon name="selectCircle" /></NIcon
                  ></template>
                  {{ t('common.selectAll') }}
                </NButton>
                <NButton :disabled="filtered.length === 0" @click="invertSelection">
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

              <!-- 原版已选条：有勾选时抽出「清空」和「查看已选的 N 个文件」 -->
              <template v-if="selected.size > 0">
                <NButton size="medium" @click="selected = new Set()">
                  {{ t('pages.varfile.selection.clear') }}
                </NButton>
                <NButton size="medium" type="primary" secondary @click="selectedOnly = true">
                  {{ t('pages.varfile.selection.viewSelected', { n: selected.size }) }}
                </NButton>
              </template>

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
                <!-- 原版第 5 颗按钮就是「设置依赖获取优先级」（省略号图标），不是溢出菜单 -->
                <NTooltip trigger="hover" :delay="250">
                  <template #trigger>
                    <NButton
                      class="var-page__icon-btn"
                      :aria-label="t('pages.varfile.toolbar.dependencyPriority')"
                      @click="openPriority"
                    >
                      <template #icon
                        ><NIcon :size="15"><AppIcon name="more" /></NIcon
                      ></template>
                    </NButton>
                  </template>
                  {{ t('pages.varfile.toolbar.dependencyPriority') }}
                </NTooltip>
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

                <!-- 原版第 3 颗：「设置到…」= 批量写入隐藏/收藏旁车 -->
                <NTooltip trigger="hover" :delay="250">
                  <template #trigger>
                    <NButton
                      class="var-page__icon-btn"
                      :disabled="selected.size === 0"
                      :aria-label="t('pages.varfile.toolbar.moveTo')"
                      @click="openSetTo"
                    >
                      <template #icon
                        ><NIcon :size="15"><AppIcon name="addCircle" /></NIcon
                      ></template>
                    </NButton>
                  </template>
                  {{ t('pages.varfile.toolbar.moveTo') }}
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

              <!-- 原版：排序下拉 100 宽 + 独立 38 宽升降序按钮（中间 8px） -->
              <NSelect
                :value="sortField"
                size="small"
                class="var-page__sort"
                :options="sortOptions"
                :aria-label="t('pages.varfile.sort.label')"
                @update:value="setSortField"
              />
              <NTooltip trigger="hover" :delay="250">
                <template #trigger>
                  <NButton
                    size="small"
                    class="var-page__sort-order"
                    :aria-label="t('pages.varfile.sort.toggle')"
                    @click="sortDesc = !sortDesc"
                  >
                    <template #icon
                      ><NIcon :size="18"
                        ><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon
                    ></template>
                  </NButton>
                </template>
                {{ sortDesc ? t('pages.varfile.sort.descHint') : t('pages.varfile.sort.ascHint') }}
              </NTooltip>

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
                :page-sizes="[20, 50, 100, 200]"
                :page-slot="5"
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
              :row-key="(row: VarRow) => row.filePath"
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
                :class="{ 'var-info-card--selected': selected.has(pkg.filePath) }"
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
                    :checked="selected.has(pkg.filePath)"
                    :aria-label="pkg.fileName"
                    class="var-info-card__check"
                    @click.stop
                    @update:checked="toggleSelect(pkg)"
                  >
                    {{ t('pages.varfile.selection.selectLabel') }}
                  </NCheckbox>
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
                    :checked="selected.has(pkg.filePath)"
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

    <!-- 搜索 VAR 文件（原版 400 宽）：输入框 + 搜索 + 可清空的搜索历史 -->
    <NModal
      v-model:show="showSearch"
      preset="card"
      :title="t('pages.varfile.search.title')"
      style="width: 400px"
    >
      <div class="var-search">
        <NInputGroup>
          <NInput
            v-model:value="searchDraft"
            :placeholder="t('pages.varfile.search.placeholder')"
            clearable
            @keydown.enter="submitSearch"
          />
          <NButton @click="submitSearch">{{ t('pages.varfile.search.submit') }}</NButton>
        </NInputGroup>

        <template v-if="searchHistory.length > 0">
          <div class="var-search__head">
            <span class="var-search__label">{{ t('pages.varfile.search.history') }}</span>
            <NButton size="small" @click="clearSearchHistory">
              {{ t('pages.varfile.search.clear') }}
            </NButton>
          </div>
          <ul class="var-search__list">
            <li v-for="term in searchHistory" :key="term">
              <button type="button" class="var-search__item" @click="applySearch(term)">
                {{ term }}
              </button>
            </li>
          </ul>
        </template>
        <p v-else class="var-search__empty">{{ t('pages.varfile.search.empty') }}</p>
      </div>
    </NModal>

    <!-- 高级筛选（D-24）：收藏/隐藏/异常/内容类型；条件即时生效 -->
    <NModal
      v-model:show="showAdvanced"
      preset="card"
      :title="t('pages.varfile.filters.title')"
      style="width: 520px"
    >
      <!-- 原版 520×360：筛选类型 / 排除类型（多选）+ 用户偏好（收藏/隐藏/文件状态三列） -->
      <div class="var-filter-form">
        <label class="var-filter-form__field var-filter-form__field--wide">
          <span class="var-filter-form__label">{{ t('pages.varfile.toolbar.filterType') }}</span>
          <NSelect
            v-model:value="typeFilter"
            multiple
            clearable
            :options="typeOptions"
            :placeholder="t('pages.varfile.toolbar.filterType')"
          />
        </label>
        <label class="var-filter-form__field var-filter-form__field--wide">
          <span class="var-filter-form__label">{{ t('pages.varfile.toolbar.excludeType') }}</span>
          <NSelect
            v-model:value="excludeTypes"
            multiple
            clearable
            :options="typeOptions"
            :placeholder="t('pages.varfile.toolbar.excludeType')"
          />
        </label>

        <div class="var-filter-form__field var-filter-form__field--wide">
          <span class="var-filter-form__label">{{
            t('pages.varfile.toolbar.userPreference')
          }}</span>
          <div class="var-filter-form__prefs">
            <label class="var-filter-form__pref">
              <span>{{ t('pages.varfile.filters.favorite') }}</span>
              <NSelect v-model:value="favoriteFilter" :options="favoriteOptions" />
            </label>
            <label class="var-filter-form__pref">
              <span>{{ t('pages.varfile.filters.hidden') }}</span>
              <NSelect v-model:value="hiddenFilter" :options="hiddenOptions" />
            </label>
            <label class="var-filter-form__pref">
              <span>{{ t('pages.varfile.filters.fileStatus') }}</span>
              <NSelect v-model:value="fileStatus" :options="fileStatusOptions" />
            </label>
          </div>
        </div>
      </div>
    </NModal>

    <!-- 导出所选包（原版 ExportPackages，480×370）：操作方式 / 目标路径 / 同名处理 -->
    <NModal
      v-model:show="showExport"
      preset="card"
      :title="t('pages.varfile.exportTitle')"
      style="width: 480px"
    >
      <div class="var-export">
        <div class="var-export__field">
          <span class="var-export__label">{{ t('pages.varfile.exportMode') }}</span>
          <NRadioGroup v-model:value="exportMode">
            <NSpace>
              <NRadio value="copy">{{ t('pages.varfile.exportCopy') }}</NRadio>
              <NRadio value="move">{{ t('pages.varfile.exportMove') }}</NRadio>
            </NSpace>
          </NRadioGroup>
        </div>

        <div class="var-export__field">
          <span class="var-export__label">{{ t('pages.varfile.exportTarget') }}</span>
          <NInputGroup>
            <NInput
              :value="exportTarget"
              readonly
              :placeholder="t('pages.varfile.exportTargetPlaceholder')"
            />
            <NButton @click="pickExportTarget">{{ t('pages.varfile.exportChoose') }}</NButton>
          </NInputGroup>
        </div>

        <div class="var-export__field">
          <span class="var-export__label">{{ t('pages.varfile.exportSameName') }}</span>
          <NSpace align="center" :size="8">
            <NSwitch v-model:value="exportOverwrite">
              <template #checked>{{ t('pages.varfile.exportOverwrite') }}</template>
              <template #unchecked>{{ t('pages.varfile.exportSkip') }}</template>
            </NSwitch>
            <span class="var-export__hint">
              {{
                exportOverwrite
                  ? t('pages.varfile.exportOverwriteHint')
                  : t('pages.varfile.exportSkipHint')
              }}
            </span>
          </NSpace>
        </div>

        <NCheckbox v-model:checked="exportWithDependencies">
          {{ t('pages.varfile.exportWithDependencies') }}
        </NCheckbox>
        <p class="var-export__hint">{{ t('pages.varfile.exportSummary', { n: selected.size }) }}</p>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton @click="showExport = false">{{ t('common.cancel') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton type="primary" :loading="exporting" @click="exportSelected">
            {{
              exportMode === 'move'
                ? t('pages.varfile.exportStartMove')
                : t('pages.varfile.exportConfirm')
            }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 设置到…（原版 450×562）：批量加入/移除隐藏列表、收藏列表 -->
    <NModal
      v-model:show="showSetTo"
      preset="card"
      :title="t('pages.varfile.setTo.title')"
      style="width: 450px"
    >
      <div class="var-setto">
        <p class="var-export__hint">{{ t('pages.varfile.setTo.hint') }}</p>

        <div class="var-setto__row">
          <span class="var-export__label">{{ t('pages.varfile.setTo.count') }}</span>
          <strong class="vt-num">{{ selected.size }}</strong>
        </div>

        <div class="var-setto__block">
          <span class="var-export__label">{{ t('pages.varfile.setTo.targetList') }}</span>
          <NRadioGroup v-model:value="setToList">
            <NSpace>
              <NRadio value="hide">
                <NTag size="small">{{ t('pages.varfile.setTo.hideList') }}</NTag>
              </NRadio>
              <NRadio value="fav">
                <NTag size="small">{{ t('pages.varfile.setTo.favList') }}</NTag>
              </NRadio>
            </NSpace>
          </NRadioGroup>
        </div>

        <div class="var-setto__block">
          <span class="var-export__label">{{ t('pages.varfile.setTo.action') }}</span>
          <NRadioGroup v-model:value="setToAction">
            <NSpace>
              <NRadio value="add">{{ t('pages.varfile.setTo.add') }}</NRadio>
              <NRadio value="remove">{{ t('pages.varfile.setTo.remove') }}</NRadio>
            </NSpace>
          </NRadioGroup>
        </div>

        <div class="var-setto__block">
          <span class="var-export__label">{{ t('pages.varfile.setTo.scope') }}</span>
          <NCheckboxGroup v-model:value="setToTypes">
            <NSpace>
              <NCheckbox
                v-for="option in setToTypeOptions"
                :key="option.value"
                :value="option.value"
                :label="option.label"
              />
            </NSpace>
          </NCheckboxGroup>
        </div>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton @click="showSetTo = false">{{ t('common.cancel') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton type="primary" :loading="setToBusy" @click="runSetTo">
            {{ t('pages.varfile.setTo.run') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 批量删除确认（原版 500×248）：已选 N 个包 / 删除依赖开关 / 将要删除 N 个包 -->
    <NModal
      v-model:show="showDelete"
      preset="card"
      bordered
      :title="t('pages.varfile.toolbar.deleteDialogTitle')"
      style="width: 500px"
    >
      <div class="var-delete">
        <div class="var-delete__row">
          <span>{{ t('pages.varfile.toolbar.deleteSelectedLabel') }}</span>
          <strong class="vt-num">{{ selected.size }}</strong>
          <span>{{ t('pages.varfile.toolbar.deleteUnit') }}</span>
        </div>

        <div class="var-delete__row">
          <span>{{ t('pages.varfile.toolbar.deleteDeps') }}</span>
          <NSwitch v-model:value="deleteWithDeps" />
        </div>
        <p class="var-export__hint">{{ t('pages.varfile.toolbar.deleteDepsHint') }}</p>

        <p class="var-delete__confirm">
          {{ t('pages.varfile.toolbar.deleteWill', { n: selected.size }) }}
        </p>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton type="primary" :disabled="selected.size === 0" @click="runDelete">
            {{ t('pages.varfile.toolbar.deleteConfirmButton') }}
          </NButton>
          <NButton @click="showDelete = false">{{ t('common.cancel') }}</NButton>
        </div>
      </template>
    </NModal>

    <!-- 设置依赖获取优先级（原版 600×251） -->
    <NModal
      v-model:show="showPriority"
      preset="card"
      :title="t('pages.varfile.priority.title')"
      style="width: 600px"
    >
      <p class="var-priority__hint">{{ t('pages.varfile.priority.hint') }}</p>
      <ul class="var-priority__list">
        <li v-for="(dir, index) in priorityDirs" :key="dir" class="var-priority__item">
          <div class="var-priority__names">
            <span>{{ PRIORITY_ENTRY_NAME }}</span>
            <span class="var-priority__path">{{ dir }}</span>
          </div>
          <NSpace :size="8">
            <NButton size="small" :disabled="index === 0" @click="movePriority(index, -1)">
              <template #icon
                ><NIcon :size="14"><AppIcon name="sortAsc" /></NIcon
              ></template>
            </NButton>
            <NButton
              size="small"
              :disabled="index === priorityDirs.length - 1"
              @click="movePriority(index, 1)"
            >
              <template #icon
                ><NIcon :size="14"><AppIcon name="sortDesc" /></NIcon
              ></template>
            </NButton>
          </NSpace>
        </li>
      </ul>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton @click="showPriority = false">{{ t('common.cancel') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton type="primary" :loading="prioritySaving" @click="savePriority">
            {{ t('common.save') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <PresetSelectModal v-model:show="showPresetSelect" @confirm="applyPresetSelection" />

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
/* 原版高级筛选：单列三块，块间 16，块内标签 + 控件 gap 4 */
.var-filter-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.var-filter-form__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.var-filter-form__label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

/* 原版「用户偏好」是 3 列网格（收藏/隐藏/文件状态），列宽 152、间隙 8 */
.var-filter-form__prefs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.var-filter-form__pref {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--vt-font-size-base);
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

/* 原版导出弹窗：三个 n-form-item（top label 14px + 控件 34 高），项间距 18 */
.var-export__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.var-export__label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

/* 原版批量删除弹窗：三行（已选 / 依赖开关 / 将要删除） */
.var-delete {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.var-delete__row {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: var(--vt-font-size-base);
}

.var-delete__confirm {
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

/* 原版搜索弹窗：输入组 + 「搜索历史 / 清空」行 + 可点历史列表 */
.var-search {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.var-search__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.var-search__label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

.var-search__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.var-search__item {
  width: 100%;
  padding: 8px 4px;
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--vt-divider);
}

.var-search__item:hover {
  color: var(--vt-primary-text);
}

.var-search__empty {
  margin: 0;
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

/* 原版「设置到」弹窗：说明 + 数量 + 三个小节（目标列表/执行操作/操作范围） */
.var-setto {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.var-setto__row {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: var(--vt-font-size-base);
}

.var-setto__block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 原版依赖优先级弹窗：说明 + n-list（分隔线、每行目录名+路径+上移/下移） */
.var-priority__hint {
  margin: 0 0 12px;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.var-priority__list {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.var-priority__item {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px;
}

.var-priority__item + .var-priority__item {
  border-top: 1px solid var(--vt-divider);
}

.var-priority__names {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: var(--vt-font-size-base);
}

.var-priority__path {
  overflow: hidden;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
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
/* 原版搜索组 146 宽（输入 100 + 按钮 46），合集筛选 160 宽 */
.var-page__search {
  flex: none;
  width: 146px;
}

.var-page__collection-filter {
  flex: none;
  width: 160px;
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

/* 原版表头：47 高、背景 #FAFAFC、14px/500 */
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

/* 信息视图：原版 var-info-card 352×156、内容 12px、缩略图 100×100 圆角 6 */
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
  padding: 0 7px;
  font-size: 12px;
  font-weight: 400;
  line-height: 22px;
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
  gap: 8px;
  align-items: center;
  height: 22px;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-primary);
}

/* 原版信息卡统计行：标签灰色、值同字号，无固定标签宽度 */
.var-info-card__row dt {
  flex: none;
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
