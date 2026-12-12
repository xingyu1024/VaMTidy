<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NAlert,
  NButton,
  NCheckbox,
  NInput,
  NInputNumber,
  NModal,
  NPagination,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NTabPane,
  NTabs,
  NTag,
  NTooltip,
  useDialog,
  useMessage,
  NIcon
} from 'naive-ui'
import type {
  ClassifyLedger,
  DuplicateGroup,
  LibraryVarFile,
  MorphItem,
  MorphSummary,
  TransferProgress
} from '@vamtidy/contracts'
import type {
  ClassifyCategory,
  ClassifyInput,
  ClassifyLayout,
  ClassifyPlan
} from '@vamtidy/vam-formats'
import {
  assertDuplicateDeletionDependencies,
  duplicateDeletionPathsFromKeepers,
  VAR_CATEGORY_COLORS,
  VAR_CATEGORY_ORDER,
  type VarCategory
} from '@vamtidy/vam-formats'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import SplitPageLayout from '../../components/common/SplitPageLayout.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import TaskProgress from '../../components/common/TaskProgress.vue'
import VarDiffModal from '../../components/sweep/VarDiffModal.vue'
import BatchDiffPanel from '../../components/sweep/BatchDiffPanel.vue'
import VarDetailDrawer, {
  type VarRow as DrawerVarRow
} from '../../components/var/VarDetailDrawer.vue'
import { useAppStore } from '../../stores/app'
import { useLibraryStore } from '../../stores/library'
import { api } from '../../api'
import {
  findOldVersionGroups,
  findUnusedPackages,
  forgetPackagesByPath,
  queryDependentsOf,
  queryPackageDependencies,
  queryPackages,
  stemOf,
  type OldVersionGroup,
  type OldVersionRow,
  type UnusedPackageEntry
} from '../../db/repositories'
import {
  buildClassifyPlan,
  collectClassifyInputs,
  type ClassifyScanProgress
} from '../../utils/classify-plan'
import { formatBytes } from '../../utils/format'
import { trashFailedPaths, trashRemovedPaths } from '../../utils/trash'
import { LruCache } from '../../utils/lru-cache'
import {
  addonRootOf,
  folderLabel as folderLabelOf,
  normalizeUnusedCategory as normalizeUnusedCategoryValue,
  underDir
} from '../../utils/sweep-paths'
import { mapConcurrent } from '../../utils/concurrency'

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
const activeTab = ref<'duplicate' | 'unused' | 'old' | 'morph' | 'classify'>('duplicate')

const scanned = ref(false)
const deleting = ref(false)

/** 扫描范围：原版可多选库目录；默认全部库根，清空则回落到活动库根。 */
const selectedScanRoots = ref<string[]>([...appStore.gameRoots])
const showScanScope = ref(false)

/** 旧版本标签的「扫描选项」：扫描范围 + 被需要来源（原版 ScanOptionsModal）。 */
const showOldScanOptions = ref(false)
const oldSourceRoots = ref<string[]>([...appStore.gameRoots])

const effectiveScanRoots = computed<string[]>(() => {
  const roots = selectedScanRoots.value.filter(Boolean)
  if (roots.length > 0) return roots
  return appStore.activeGameRoot ? [appStore.activeGameRoot] : []
})

const effectiveOldSourceRoots = computed<string[] | undefined>(() => {
  const roots = oldSourceRoots.value.filter(Boolean)
  return roots.length > 0 ? roots : undefined
})

function toggleOldSourceRoot(root: string, on: boolean): void {
  const next = new Set(oldSourceRoots.value)
  if (on) next.add(root)
  else next.delete(root)
  oldSourceRoots.value = [...next]
}

function selectAllOldSourceRoots(on: boolean): void {
  oldSourceRoots.value = on ? [...appStore.gameRoots] : []
}

function toggleScanRoot(root: string, on: boolean): void {
  const next = new Set(selectedScanRoots.value)
  if (on) next.add(root)
  else next.delete(root)
  selectedScanRoots.value = [...next]
}

function selectAllScanRoots(on: boolean): void {
  selectedScanRoots.value = on ? [...appStore.gameRoots] : []
}

/** 旧版本 / 不被需要两个标签的数据（A4）：纯查询，不触发磁盘扫描。 */
const oldGroups = ref<OldVersionGroup[]>([])
const unused = ref<UnusedPackageEntry[]>([])
const oldLoading = ref(false)
const oldComputing = ref(false)
const unusedLoading = ref(false)
/** 原版「考虑预设依赖关系」：默认关闭，打开后预设引用的包也算「被需要」。 */
const unusedConsiderPreset = ref(false)

/**
 * 旧版本标签（原版 ListView）：列表展示同包的全部版本，勾选后才进入
 * 右侧「准备删除」。`oldSelected` 存文件路径，按文件名排序（与原版一致）。
 */
const oldSelected = ref<string[]>([])
const oldRowByPath = computed(() => {
  const map = new Map<string, OldVersionRow>()
  for (const group of oldGroups.value) {
    for (const row of group.versions) map.set(row.filePath, row)
  }
  return map
})
const oldSelectedBytes = computed(() =>
  oldSelected.value.reduce((sum, path) => sum + (oldRowByPath.value.get(path)?.size ?? 0), 0)
)

/**
 * 旧版本分组分页（每页 20 组）。
 *
 * 4k 库 + 大量多版本包时，`oldGroups` 可能有数百组、每组十几个版本；
 * 一次性 `v-for` 渲染全部行会造成明显的首帧卡顿（同 `unused` 标签的口径）。
 * 这里按**组**分页，组内版本不分页——勾选与「组内全选」的语义因此保持不变。
 */
const oldPage = ref(1)
const oldPageSize = ref(20)
const oldPageCount = computed(() =>
  Math.max(1, Math.ceil(oldGroups.value.length / oldPageSize.value))
)
const oldPagedGroups = computed(() => {
  const start = (oldPage.value - 1) * oldPageSize.value
  return oldGroups.value.slice(start, start + oldPageSize.value)
})
watch([oldPageSize], () => {
  oldPage.value = 1
})
watch(oldPageCount, (count) => {
  if (oldPage.value > count) oldPage.value = count
})

/**
 * 缩略图缓存容量（6 页 × 20）。两个标签各持一份 LRU：
 * 原先都是只增不减的 Record，4k 库翻完后全部 base64 常驻内存（性能计划 P3）。
 * 与 VarFilePage / ClothingPage / FavoritesPage / PresetPage 同口径。
 */
const THUMB_CAPACITY = 120

/** 旧版本列表缩略图：每个包取最后一个版本（原版按 filename 排序后取末项）。 */
const oldThumbs = new LruCache<string, string>(THUMB_CAPACITY)
const oldThumbVersion = ref(0)
let oldLoadToken = 0

function oldThumbOf(key: string): string | undefined {
  void oldThumbVersion.value
  return oldThumbs.get(key)
}

async function loadOldThumbs(groups: OldVersionGroup[], token: number): Promise<void> {
  const requests = groups
    .map((group) => ({
      key: group.key,
      filePath: group.versions[group.versions.length - 1]?.filePath
    }))
    .filter((entry): entry is { key: string; filePath: string } => Boolean(entry.filePath))
  await mapConcurrent(requests, 4, async (entry) => {
    if (token !== oldLoadToken) return
    try {
      const res = (await api.var.thumbnail(entry.filePath)) as {
        base64: string
        mime: string
      } | null
      if (res) oldThumbs.set(entry.key, `data:${res.mime};base64,${res.base64}`)
    } catch {
      // 单张失败保留占位
    }
  })
  if (token === oldLoadToken) oldThumbVersion.value += 1
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function compareVersionAsc(a: string, b: string): number {
  const left = Number(a)
  const right = Number(b)
  if (Number.isFinite(left) && Number.isFinite(right)) return left - right
  return a.localeCompare(b)
}

function sortOldSelection(paths: Iterable<string>): string[] {
  return [...new Set(paths)].sort((a, b) => basename(a).localeCompare(basename(b)))
}

function toggleOld(filePath: string): void {
  oldSelected.value = oldSelected.value.includes(filePath)
    ? oldSelected.value.filter((path) => path !== filePath)
    : sortOldSelection([...oldSelected.value, filePath])
}

function selectOldGroup(group: OldVersionGroup): void {
  oldSelected.value = sortOldSelection([
    ...oldSelected.value,
    ...group.versions.map((row) => row.filePath)
  ])
}

/** 原版「反选」：组内已勾选的取消，未勾选的加上。 */
function invertOldGroup(group: OldVersionGroup): void {
  const next = new Set(oldSelected.value)
  for (const row of group.versions) {
    if (next.has(row.filePath)) next.delete(row.filePath)
    else next.add(row.filePath)
  }
  oldSelected.value = sortOldSelection(next)
}

function removeOldSelection(filePath: string): void {
  oldSelected.value = oldSelected.value.filter((path) => path !== filePath)
}

function clearOldSelection(): void {
  oldSelected.value = []
  message.success(t('pages.sweep.oldCancelledAll'))
}

/**
 * 「选择规则」弹窗里的「一键选择」：执行后关闭弹窗。
 *
 * 原本是模板内联的两条语句 `pickOldOne(); showOldRules = false`。
 * Prettier 折行时会丢掉分号（Vue 模板内联表达式不会自动补），构建直接失败。
 * 多语句内联与 Prettier 不兼容，必须抽成方法——`template-inline-handler.test.ts`
 * 会拦住再写回来的情况。
 */
function pickOldOneAndCloseRules(): void {
  pickOldOne()
  showOldRules.value = false
}

/**
 * 原版「一键选择」：勾选「被需要数量」为 0 的包。
 * 若一组内所有版本都没被需要，则保留版本号最大的一个（不删最新）。
 * 「选择规则」里的排除目录不参与自动选择。
 */
function pickOldOne(): void {
  if (oldComputing.value) {
    message.warning(t('pages.sweep.oldComputingWait'))
    return
  }
  const next = new Set<string>()
  for (const group of oldGroups.value) {
    let candidates = group.versions.filter((row) => row.dependentCount === 0)
    if (oldExcludeDirs.value.length > 0) {
      candidates = candidates.filter((row) => underDir(row.filePath, oldExcludeDirs.value) < 0)
    }
    if (candidates.length > 0 && candidates.length === group.versions.length) {
      const sorted = [...candidates].sort((a, b) => compareVersionAsc(a.version, b.version))
      sorted.pop()
      candidates = sorted
    }
    for (const row of candidates) next.add(row.filePath)
  }
  oldSelected.value = sortOldSelection(next)
  message.success(
    oldExcludeDirs.value.length > 0
      ? t('pages.sweep.oldSelectedExcluded', { n: oldSelected.value.length })
      : t('pages.sweep.oldSelected', { n: oldSelected.value.length })
  )
}

// ── 选择规则：不参与一键选择的排除目录（原版 sweep-oldversion-excludeDir） ──
const OLD_EXCLUDE_KEY = 'vamtidy.sweep.oldExcludeDirs'

function loadOldExcludeDirs(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(OLD_EXCLUDE_KEY) ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      : []
  } catch {
    return []
  }
}

const oldExcludeDirs = ref<string[]>(loadOldExcludeDirs())
const showOldRules = ref(false)

function persistOldExcludeDirs(): void {
  try {
    localStorage.setItem(OLD_EXCLUDE_KEY, JSON.stringify(oldExcludeDirs.value))
  } catch {
    // 配额满 / 隐私模式：规则丢失不影响清理本身
  }
}

async function addOldExcludeDir(): Promise<void> {
  try {
    const dir = (await api.path.selectFolder()) as string | null
    if (!dir || oldExcludeDirs.value.includes(dir)) return
    oldExcludeDirs.value = [...oldExcludeDirs.value, dir]
    persistOldExcludeDirs()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function removeOldExcludeDir(index: number): void {
  oldExcludeDirs.value = oldExcludeDirs.value.filter((_, current) => current !== index)
  persistOldExcludeDirs()
}

// ── 删除 / 移动「准备删除」里的文件 ────────────────────────────────
function confirmDeleteOld(): void {
  if (oldSelected.value.length === 0) return
  dialog.warning({
    title: t('pages.sweep.confirmDeleteTitle'),
    content: t('pages.sweep.confirmDeleteBody', {
      files: oldSelected.value.length,
      size: formatBytes(oldSelectedBytes.value)
    }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => performDeleteOld()
  })
}

async function performDeleteOld(): Promise<void> {
  deleting.value = true
  try {
    const result = await api.fs.deleteFilesDetailed([...oldSelected.value])
    const removedPaths = trashRemovedPaths(result)
    const failed = trashFailedPaths(result)
    await forgetPackagesByPath(removedPaths)
    if (failed.length > 0) {
      message.error(
        t('pages.sweep.deletePartial', { deleted: removedPaths.length, failed: failed.length })
      )
    } else {
      message.success(t('pages.sweep.oldDeleted', { n: removedPaths.length }))
    }
    oldSelected.value = []
    await loadOldVersions()
    await appStore.refreshDatabaseCount()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    deleting.value = false
  }
}

const showOldMove = ref(false)
const oldMoving = ref(false)
const oldMoveTarget = ref('')

function openOldMove(): void {
  if (oldSelected.value.length === 0) return
  oldMoveTarget.value =
    appStore.gameRoots.find((root) => root !== appStore.activeGameRoot) ??
    appStore.gameRoots[0] ??
    ''
  showOldMove.value = true
}

async function confirmOldMove(): Promise<void> {
  if (!oldMoveTarget.value || oldSelected.value.length === 0) return
  oldMoving.value = true
  try {
    const target = `${oldMoveTarget.value.replace(/[\\/]+$/, '')}\\AddonPackages`
    const selected = [...oldSelected.value]
    const items = selected.map((from) => ({ from, to: `${target}\\${basename(from)}` }))
    const result = (await api.fs.moveFiles(items)) as {
      done: number
      skipped: number
      failed: { path: string; reason: string }[]
    }
    const failed = new Set(result.failed.map((row) => row.path))
    await forgetPackagesByPath(selected.filter((path) => !failed.has(path)))
    if (result.failed.length > 0) {
      message.warning(
        t('pages.sweep.oldMovePartial', { done: result.done, failed: result.failed.length })
      )
    } else {
      message.success(t('pages.sweep.oldMoveSuccess', { n: result.done }))
    }
    showOldMove.value = false
    oldSelected.value = []
    await loadOldVersions()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    oldMoving.value = false
  }
}

/** 不被需要的包：原版「扫描目录」与「被需要来源」两组多选（默认当前库根）。 */
const unusedScanRoots = ref<string[]>([...appStore.gameRoots])
const unusedSourceRoots = ref<string[]>([...appStore.gameRoots])

watch(
  () => appStore.gameRoots,
  (roots) => {
    const present = new Set(roots)
    const kept = selectedScanRoots.value.filter((root) => present.has(root))
    selectedScanRoots.value = kept.length > 0 ? kept : [...roots]
    // 不被需要的包两步各自维护勾选；新增库根时同步补上，避免默认漏扫
    const syncUnused = (value: string[]): string[] => {
      const keptUnused = value.filter((root) => present.has(root))
      return keptUnused.length > 0 || roots.length === 0 ? keptUnused : [...roots]
    }
    unusedScanRoots.value = syncUnused(unusedScanRoots.value)
    unusedSourceRoots.value = syncUnused(unusedSourceRoots.value)
  },
  { deep: true }
)

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function toggleRoot(kind: 'scan' | 'source', root: string, on: boolean): void {
  const list = kind === 'scan' ? unusedScanRoots : unusedSourceRoots
  const next = new Set(list.value)
  if (on) next.add(root)
  else next.delete(root)
  list.value = [...next]
}

function selectAllRoots(on: boolean): void {
  unusedScanRoots.value = on ? [...appStore.gameRoots] : []
}

function selectAllSourceRoots(on: boolean): void {
  unusedSourceRoots.value = on ? [...appStore.gameRoots] : []
}

async function loadOldVersions(): Promise<void> {
  oldLoading.value = true
  oldComputing.value = true
  const token = ++oldLoadToken
  try {
    const groups = await findOldVersionGroups(
      effectiveScanRoots.value.length > 0 ? effectiveScanRoots.value : undefined,
      effectiveOldSourceRoots.value
    )
    if (token !== oldLoadToken) return
    oldGroups.value = groups
    oldSelected.value = []
    oldComputing.value = false
    oldLoading.value = false
    void loadOldThumbs(groups, token)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (token === oldLoadToken) {
      oldLoading.value = false
      oldComputing.value = false
    }
  }
}

async function loadUnused(): Promise<void> {
  unusedLoading.value = true
  try {
    const roots =
      unusedScanRoots.value.length > 0
        ? unusedScanRoots.value
        : effectiveScanRoots.value.length > 0
          ? effectiveScanRoots.value
          : undefined
    unused.value = await findUnusedPackages(
      roots,
      unusedSourceRoots.value,
      unusedConsiderPreset.value
    )
    message.success(t('pages.sweep.unusedFound', { n: unused.value.length }))
    unusedSelected.value = []
    unusedPage.value = 1
    unusedThumbs.clear()
    void loadUnusedThumbs()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    unusedLoading.value = false
  }
}

// ── 不被需要的包：结果列表（原版 ListView） ─────────────────────
// 搜索 / 类型 / 目录筛选 + 20/页分页 + 当前页全选 + 批量移走 / 删除 + 详情抽屉。

const unusedSearchText = ref('')
const unusedSearchDraft = ref('')
const showUnusedSearch = ref(false)
const unusedCategories = ref<string[]>([])
const unusedFolders = ref<string[]>([])
const unusedPage = ref(1)
const unusedPageSize = ref(20)
const unusedSelected = ref<string[]>([])
const unusedThumbs = new LruCache<string, string>(THUMB_CAPACITY)
const unusedThumbVersion = ref(0)
let unusedThumbToken = 0
const showUnusedDelete = ref(false)
const unusedDeleting = ref(false)
const showUnusedMove = ref(false)
const unusedMoving = ref(false)
const unusedMoveTarget = ref('')

const unusedByPath = computed(() => new Map(unused.value.map((row) => [row.filePath, row])))
const unusedSelectedSet = computed(() => new Set(unusedSelected.value))
const unusedSelectedBytes = computed(() =>
  unusedSelected.value.reduce((sum, path) => sum + (unusedByPath.value.get(path)?.size ?? 0), 0)
)

/** 分类归一：只认 `VAR_CATEGORY_COLORS` 里的已知分类，其余归 other。 */
const KNOWN_CATEGORIES: ReadonlySet<string> = new Set(Object.keys(VAR_CATEGORY_COLORS))
function normalizeUnusedCategory(category: string | undefined): string {
  return normalizeUnusedCategoryValue(category, KNOWN_CATEGORIES)
}

const unusedCategoryOptions = computed(() => {
  const set = new Set<string>()
  for (const row of unused.value) set.add(normalizeUnusedCategory(row.category))
  return [...set]
    .sort(
      (a, b) =>
        VAR_CATEGORY_ORDER.indexOf(a as VarCategory) - VAR_CATEGORY_ORDER.indexOf(b as VarCategory)
    )
    .map((value) => ({ label: t(`pages.varfile.categories.${value}`), value }))
})

/** 目录展示名：库根名 + AddonPackages 下相对路径（实现见 utils/sweep-paths）。 */
function folderLabel(folder: string): string {
  return folderLabelOf(folder, rootName)
}

const unusedFolderOptions = computed(() => {
  const set = new Set<string>()
  for (const row of unused.value) {
    const found = addonRootOf(row.filePath)
    if (!found) {
      const index = row.filePath.replace(/\//g, '\\').lastIndexOf('\\')
      if (index > 0) set.add(row.filePath.slice(0, index))
      continue
    }
    set.add(found.root)
    const parts = found.rel.split('\\')
    parts.pop()
    let current = found.root
    for (const part of parts) {
      current = `${current}\\${part}`
      set.add(current)
    }
  }
  return [...set]
    .sort((a, b) => a.localeCompare(b))
    .map((value) => ({ label: folderLabel(value), value }))
})

const unusedHasFilter = computed(
  () =>
    unusedSearchText.value.trim() !== '' ||
    unusedCategories.value.length > 0 ||
    unusedFolders.value.length > 0
)

const unusedFiltered = computed(() => {
  let rows = unused.value
  const search = unusedSearchText.value.trim().toLowerCase()
  if (search) rows = rows.filter((row) => row.fileName.toLowerCase().includes(search))
  if (unusedCategories.value.length > 0) {
    rows = rows.filter((row) =>
      unusedCategories.value.includes(normalizeUnusedCategory(row.category))
    )
  }
  if (unusedFolders.value.length > 0) {
    rows = rows.filter((row) => underDir(row.filePath, unusedFolders.value) >= 0)
  }
  return rows
})

const unusedPageCount = computed(() =>
  Math.max(1, Math.ceil(unusedFiltered.value.length / unusedPageSize.value))
)
const unusedPageRows = computed(() => {
  const start = (unusedPage.value - 1) * unusedPageSize.value
  return unusedFiltered.value.slice(start, start + unusedPageSize.value)
})
const unusedPageSelectedCount = computed(
  () => unusedPageRows.value.filter((row) => unusedSelectedSet.value.has(row.filePath)).length
)
const unusedPageAllSelected = computed(
  () =>
    unusedPageRows.value.length > 0 && unusedPageSelectedCount.value === unusedPageRows.value.length
)
const unusedPageIndeterminate = computed(
  () =>
    unusedPageSelectedCount.value > 0 && unusedPageSelectedCount.value < unusedPageRows.value.length
)

watch([unusedSearchText, unusedCategories, unusedFolders, unusedPageSize], () => {
  unusedPage.value = 1
})
watch(unusedPageCount, (count) => {
  if (unusedPage.value > count) unusedPage.value = count
})
watch(unusedPageRows, () => void loadUnusedThumbs(), { immediate: true })

function unusedThumbOf(filePath: string): string | undefined {
  void unusedThumbVersion.value
  return unusedThumbs.get(filePath)
}

async function loadUnusedThumbs(): Promise<void> {
  const token = ++unusedThumbToken
  const pending = unusedPageRows.value.filter((row) => !unusedThumbs.has(row.filePath))
  await mapConcurrent(pending, 5, async (row) => {
    if (token !== unusedThumbToken) return
    try {
      const res = (await api.var.thumbnail(row.filePath)) as {
        base64: string
        mime: string
      } | null
      if (res) unusedThumbs.set(row.filePath, `data:${res.mime};base64,${res.base64}`)
    } catch {
      // 单张失败保留占位
    }
  })
  if (token === unusedThumbToken) unusedThumbVersion.value += 1
}

function categoryColor(category: string | undefined): string {
  return (
    VAR_CATEGORY_COLORS[normalizeUnusedCategory(category) as VarCategory] ??
    VAR_CATEGORY_COLORS.other
  )
}

function setUnusedSelection(filePath: string, on: boolean): void {
  const next = new Set(unusedSelected.value)
  if (on) next.add(filePath)
  else next.delete(filePath)
  unusedSelected.value = [...next]
}

function toggleUnusedPage(on: boolean): void {
  const next = new Set(unusedSelected.value)
  for (const row of unusedPageRows.value) {
    if (on) next.add(row.filePath)
    else next.delete(row.filePath)
  }
  unusedSelected.value = [...next]
}

/** 原版「全选当前结果」：只在有筛选条件时可用，避免一键选中整个库。 */
function selectAllUnusedResults(): void {
  if (!unusedHasFilter.value) return
  unusedSelected.value = unusedFiltered.value.map((row) => row.filePath)
}

function clearUnusedSelection(): void {
  unusedSelected.value = []
}

function invertUnusedSelection(): void {
  const next = new Set(unusedSelected.value)
  for (const row of unusedFiltered.value) {
    if (next.has(row.filePath)) next.delete(row.filePath)
    else next.add(row.filePath)
  }
  unusedSelected.value = [...next]
}

function openUnusedSearch(): void {
  unusedSearchDraft.value = unusedSearchText.value
  showUnusedSearch.value = true
}

function applyUnusedSearch(): void {
  unusedSearchText.value = unusedSearchDraft.value.trim()
  showUnusedSearch.value = false
}

function clearUnusedSearch(): void {
  unusedSearchText.value = ''
  unusedSearchDraft.value = ''
}

function openUnusedDelete(): void {
  if (unusedSelected.value.length === 0) return
  showUnusedDelete.value = true
}

async function confirmUnusedDelete(): Promise<void> {
  if (unusedSelected.value.length === 0) return
  unusedDeleting.value = true
  try {
    const result = await api.fs.deleteFilesDetailed([...unusedSelected.value])
    const removed = trashRemovedPaths(result)
    const failed = trashFailedPaths(result)
    await forgetPackagesByPath(removed)
    showUnusedDelete.value = false
    unusedSelected.value = []
    if (failed.length > 0) {
      message.error(
        t('pages.sweep.deletePartial', { deleted: removed.length, failed: failed.length })
      )
    } else {
      message.success(t('pages.sweep.unusedDeleted', { n: removed.length }))
    }
    await loadUnused()
    await appStore.refreshDatabaseCount()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    unusedDeleting.value = false
  }
}

function openUnusedMove(): void {
  if (unusedSelected.value.length === 0) return
  unusedMoveTarget.value =
    appStore.gameRoots.find((root) => root !== appStore.activeGameRoot) ??
    appStore.gameRoots[0] ??
    ''
  showUnusedMove.value = true
}

async function confirmUnusedMove(): Promise<void> {
  if (!unusedMoveTarget.value || unusedSelected.value.length === 0) return
  unusedMoving.value = true
  try {
    const target = `${unusedMoveTarget.value.replace(/[\\/]+$/, '')}\\AddonPackages`
    const selected = [...unusedSelected.value]
    const items = selected.map((from) => ({ from, to: `${target}\\${basename(from)}` }))
    const result = (await api.fs.moveFiles(items)) as {
      done: number
      skipped: number
      failed: { path: string; reason: string }[]
    }
    const failed = new Set(result.failed.map((row) => row.path))
    await forgetPackagesByPath(selected.filter((path) => !failed.has(path)))
    showUnusedMove.value = false
    unusedSelected.value = []
    if (result.failed.length > 0) {
      message.warning(
        t('pages.sweep.oldMovePartial', { done: result.done, failed: result.failed.length })
      )
    } else {
      message.success(t('pages.sweep.oldMoveSuccess', { n: result.done }))
    }
    await loadUnused()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    unusedMoving.value = false
  }
}

// ── 详情抽屉：复用 VAR 文件详情，依赖按需查 ─────────────────────
const unusedDrawerOpen = ref(false)
const unusedDrawerRow = ref<DrawerVarRow | null>(null)
const unusedDrawerDeps = ref<string[]>([])
const unusedDrawerDependents = ref<string[]>([])
const unusedDrawerDepsLoading = ref(false)
const unusedDrawerOwned = ref<Set<string>>(new Set())

/** 重复组逐文件「详情」：复用 VAR 详情抽屉（原版 `VAR 文件详情` 480）。 */
const dupDrawerOpen = ref(false)
const dupDrawerRow = ref<DrawerVarRow | null>(null)
const dupDrawerDeps = ref<string[]>([])
const dupDrawerDependents = ref<string[]>([])
const dupDrawerDepsLoading = ref(false)
const dupDrawerOwned = ref<Set<string>>(new Set())
const dupDrawerThumb = ref<string | undefined>(undefined)

async function openDupDrawer(file: LibraryVarFile): Promise<void> {
  const id = file.packageId
  if (!id) return
  dupDrawerRow.value = {
    ...id,
    filePath: file.filePath,
    fileName: file.fileName,
    size: file.size,
    mtime: file.mtime,
    contentTypes: [],
    isSymlink: file.isSymlink,
    isAddon: true,
    category: 'other',
    categoryList: [],
    parsingStatus: 'ok'
  }
  dupDrawerThumb.value = undefined
  dupDrawerDeps.value = []
  dupDrawerDependents.value = []
  dupDrawerOpen.value = true
  dupDrawerDepsLoading.value = true
  void api.var
    .thumbnail(file.filePath)
    .then((res) => {
      if (res && dupDrawerRow.value?.filePath === file.filePath) {
        dupDrawerThumb.value = `data:${res.mime};base64,${res.base64}`
      }
    })
    .catch(() => undefined)
  try {
    const [deps, dependents, installed] = await Promise.all([
      queryPackageDependencies([file.fileName]),
      queryDependentsOf(file.fileName),
      queryPackages()
    ])
    if (dupDrawerRow.value?.filePath !== file.filePath) return
    dupDrawerDeps.value = deps.get(stemOf(file.fileName)) ?? []
    dupDrawerDependents.value = dependents
    dupDrawerOwned.value = new Set(installed.map((pkg) => stemOf(pkg.fileName).toLowerCase()))
  } finally {
    dupDrawerDepsLoading.value = false
  }
}

async function deleteFromDupDrawer(row: DrawerVarRow): Promise<void> {
  try {
    const result = await api.fs.deleteFilesDetailed([row.filePath])
    if (trashRemovedPaths(result).length === 0) {
      message.error(t('pages.sweep.morphDeleteFailed'))
      return
    }
    libraryStore.applyDeletion([row.filePath])
    const next = new Set(duplicateSelected.value)
    next.delete(row.filePath)
    duplicateSelected.value = next
    dupDrawerOpen.value = false
    message.success(t('pages.sweep.deleteSuccess', { deleted: 1 }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}
const unusedDrawerThumb = ref<string | undefined>(undefined)

function toDrawerRow(row: UnusedPackageEntry): DrawerVarRow {
  return {
    creator: row.creator,
    packageName: row.packageName,
    version: row.version,
    isLatest: row.isLatest,
    filePath: row.filePath,
    fileName: row.fileName,
    size: row.size,
    mtime: row.mtime,
    contentTypes: row.contentTypes,
    isSymlink: false,
    isAddon: true,
    category: normalizeUnusedCategory(row.category),
    categoryList: [
      ...new Set(
        (row.categoryList ?? (row.category ? [row.category] : [])).map((value) =>
          normalizeUnusedCategory(value)
        )
      )
    ],
    dependenciesCount: row.dependenciesCount,
    requiredBy: row.requiredBy,
    createTime: row.createTime,
    parsingStatus: row.parsingStatus
  }
}

async function openUnusedDrawer(row: UnusedPackageEntry): Promise<void> {
  unusedDrawerRow.value = toDrawerRow(row)
  unusedDrawerThumb.value = unusedThumbOf(row.filePath)
  unusedDrawerDeps.value = []
  unusedDrawerDependents.value = []
  unusedDrawerDepsLoading.value = true
  unusedDrawerOpen.value = true
  try {
    const [deps, dependents, all] = await Promise.all([
      queryPackageDependencies([row.fileName]),
      queryDependentsOf(row.fileName),
      queryPackages()
    ])
    unusedDrawerDeps.value = deps.get(stemOf(row.fileName)) ?? []
    unusedDrawerDependents.value = dependents
    unusedDrawerOwned.value = new Set(all.map((pkg) => stemOf(pkg.fileName).toLowerCase()))
  } catch {
    unusedDrawerDeps.value = []
    unusedDrawerDependents.value = []
  } finally {
    unusedDrawerDepsLoading.value = false
  }
}

async function deleteFromUnusedDrawer(row: DrawerVarRow): Promise<void> {
  try {
    const result = await api.fs.deleteFilesDetailed([row.filePath])
    if (trashRemovedPaths(result).length > 0) {
      await forgetPackagesByPath([row.filePath])
      unusedDrawerOpen.value = false
      await loadUnused()
      message.success(t('pages.sweep.unusedDeleted', { n: 1 }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function rescanFromUnusedDrawer(): Promise<void> {
  unusedDrawerOpen.value = false
  await loadUnused()
}

function onUnusedAddToCollection(): void {
  message.info(t('pages.sweep.unusedCollectionHint'))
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

/** 原版变形标签是双视图（变形数量 / 重复变形）+ 数量阈值 + 白名单。 */
const MORPH_THRESHOLD_KEY = 'vamtidy.sweep.morphThreshold'
const MORPH_WHITELIST_KEY = 'vamtidy.sweep.morphWhitelist'

function loadMorphThreshold(): number {
  const parsed = Number(localStorage.getItem(MORPH_THRESHOLD_KEY))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 300
}

function loadMorphWhitelist(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(MORPH_WHITELIST_KEY) ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      : []
  } catch {
    return []
  }
}

const morphView = ref<'count' | 'duplicate'>('count')
const morphThreshold = ref(loadMorphThreshold())
const morphWhitelist = ref<string[]>(loadMorphWhitelist())
const showWhitelist = ref(false)
const whitelistInput = ref('')

watch(morphThreshold, (value) => {
  try {
    localStorage.setItem(MORPH_THRESHOLD_KEY, String(value ?? 0))
  } catch {
    // 配额满/隐私模式：阈值丢失不影响扫描
  }
})

function persistMorphWhitelist(): void {
  try {
    localStorage.setItem(MORPH_WHITELIST_KEY, JSON.stringify(morphWhitelist.value))
  } catch {
    // 同上
  }
}

function addWhitelistEntry(): void {
  const value = whitelistInput.value.trim().toLowerCase()
  if (!value) return
  if (!morphWhitelist.value.includes(value)) {
    morphWhitelist.value = [...morphWhitelist.value, value]
    persistMorphWhitelist()
  }
  whitelistInput.value = ''
}

function removeWhitelistEntry(value: string): void {
  morphWhitelist.value = morphWhitelist.value.filter((entry) => entry !== value)
  persistMorphWhitelist()
}

function isWhitelistedMorph(key: string): boolean {
  const lower = key.toLowerCase()
  const name = lower.split('/').pop() ?? lower
  return morphWhitelist.value.some(
    (entry) => entry === lower || entry === name || lower.endsWith(`/${entry}`)
  )
}

const filteredMorphRows = computed(() =>
  morphRows.value.filter((row) => row.summary.morphCount >= morphThreshold.value)
)

const morphRows = ref<MorphRow[]>([])
const morphRunning = ref(false)
const expandedMorph = ref<string[]>([])
/** O-4：变形扫描进度（逐包串行，done/total + 当前包名）。 */
const morphProgress = ref<{ done: number; total: number; current: string } | null>(null)

const morphPercent = computed(() => {
  const progress = morphProgress.value
  if (!progress || progress.total === 0) return null
  return Math.round((progress.done / progress.total) * 100)
})

function toggleMorph(varPath: string): void {
  expandedMorph.value = expandedMorph.value.includes(varPath)
    ? expandedMorph.value.filter((path) => path !== varPath)
    : [...expandedMorph.value, varPath]
}

async function listMorphCandidates(): Promise<{ varPath: string; fileName: string }[]> {
  const roots = effectiveScanRoots.value
  if (roots.length === 0) return []
  const lists = await Promise.all(
    roots.map((root) =>
      api.var.listMorphPackages(root).catch(() => {
        message.error(t('pages.sweep.morphRootFailed', { root: rootName(root) }))
        return [] as { varPath: string; fileName: string }[]
      })
    )
  )
  const byPath = new Map<string, { varPath: string; fileName: string }>()
  for (const list of lists)
    for (const row of list) if (!byPath.has(row.varPath)) byPath.set(row.varPath, row)
  return [...byPath.values()].sort((a, b) => a.fileName.localeCompare(b.fileName))
}

async function runMorphScan(): Promise<void> {
  if (effectiveScanRoots.value.length === 0) {
    message.warning(t('pages.sweep.needRoot'))
    return
  }
  morphRunning.value = true
  try {
    // 复用清单缓存列出候选包（与服饰索引同一条 walk）
    const candidates = await listMorphCandidates()
    if (candidates.length === 0) {
      morphRows.value = []
      return
    }
    const { sessionId } = (await api.capsule.morphBegin(candidates.map((row) => row.varPath))) as {
      sessionId: string
    }
    const rows: MorphRow[] = []
    morphProgress.value = {
      done: 0,
      total: candidates.length,
      current: candidates[0]?.fileName ?? ''
    }
    for (const candidate of candidates) {
      try {
        const summary = (await api.capsule.morphAnalyze(
          sessionId,
          candidate.varPath
        )) as MorphSummary
        if (summary.morphCount === 0) continue
        const items = (await api.capsule.morphList(sessionId, candidate.varPath)) as MorphItem[]
        rows.push({
          varPath: candidate.varPath,
          fileName: candidate.fileName,
          summary,
          items
        })
      } catch {
        // 单个包失败不中断整批（坏包/权限不足都可能）
      } finally {
        morphProgress.value = {
          done: (morphProgress.value?.done ?? 0) + 1,
          total: candidates.length,
          current: candidate.fileName
        }
      }
    }
    await api.capsule.morphEnd(sessionId)
    morphRows.value = rows.sort((a, b) => b.summary.morphCount - a.summary.morphCount)
    expandedMorph.value = []
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    morphRunning.value = false
    morphProgress.value = null
  }
}

// ── 重复变形（原版 useMorphDupScan + hashMorphVmb 语义） ─────────────

type MorphDupType = 'identical' | 'conflict'
type MorphDupGender = 'female' | 'male' | 'other'

interface MorphDupOccurrence {
  varPath: string
  fileName: string
  key: string
  crc: number
  size: number
  gender: MorphDupGender
  /** `.vmb` 内容的 SHA-1；读取失败为 null（回退 CRC32+size 指纹） */
  hash: string | null
}

interface MorphDupGroup {
  key: string
  /** 同一相对路径出现多次：内容相同 / 同名冲突 */
  type: MorphDupType
  gender: MorphDupGender
  occurrences: MorphDupOccurrence[]
  totalSize: number
}

const morphDupGroups = ref<MorphDupGroup[]>([])
const morphDupRunning = ref(false)
const morphDupProgress = ref<{ done: number; total: number; current: string } | null>(null)
const morphDupType = ref<'all' | MorphDupType>('all')
const morphDupGender = ref<'all' | MorphDupGender>('all')
const morphDupSearch = ref('')
const morphDupQuery = ref('')
const expandedDupGroups = ref<string[]>([])
let morphDupSearchTimer: ReturnType<typeof setTimeout> | null = null

watch(morphDupSearch, (value) => {
  if (morphDupSearchTimer) clearTimeout(morphDupSearchTimer)
  morphDupSearchTimer = setTimeout(() => {
    morphDupQuery.value = value.trim().toLowerCase()
  }, 300)
})

const morphDupPercent = computed(() => {
  const progress = morphDupProgress.value
  if (!progress || progress.total === 0) return null
  return Math.round((progress.done / progress.total) * 100)
})

const filteredMorphDupGroups = computed(() => {
  const query = morphDupQuery.value
  return morphDupGroups.value.filter((group) => {
    if (morphDupType.value !== 'all' && group.type !== morphDupType.value) return false
    if (morphDupGender.value !== 'all' && group.gender !== morphDupGender.value) return false
    if (!query) return true
    return (
      group.key.toLowerCase().includes(query) ||
      group.occurrences.some((occurrence) => occurrence.fileName.toLowerCase().includes(query))
    )
  })
})

const morphDupTypeOptions = computed(() => [
  {
    label: `${t('pages.sweep.morphDupAllTypes')} (${morphDupGroups.value.length})`,
    value: 'all'
  },
  {
    label: `${t('pages.sweep.morphDupIdentical')} (${morphDupGroups.value.filter((group) => group.type === 'identical').length})`,
    value: 'identical'
  },
  {
    label: `${t('pages.sweep.morphDupConflict')} (${morphDupGroups.value.filter((group) => group.type === 'conflict').length})`,
    value: 'conflict'
  }
])

const morphDupGenderOptions = computed(() => [
  { label: t('pages.sweep.morphDupAllGenders'), value: 'all' },
  { label: t('pages.sweep.morphDupFemale'), value: 'female' },
  { label: t('pages.sweep.morphDupMale'), value: 'male' },
  { label: t('pages.sweep.morphDupOther'), value: 'other' }
])

function morphGenderOf(key: string): MorphDupGender {
  const lower = key.toLowerCase()
  if (lower.startsWith('female')) return 'female'
  if (lower.startsWith('male')) return 'male'
  return 'other'
}

function toggleDupGroup(key: string): void {
  expandedDupGroups.value = expandedDupGroups.value.includes(key)
    ? expandedDupGroups.value.filter((entry) => entry !== key)
    : [...expandedDupGroups.value, key]
}

/**
 * 重复变形扫描：逐个包读 `.vmb` 的中央目录 CRC32/size，按相对 key 分组。
 *
 * 与原版 `MorphDuplicateService` 一致分两步：
 * 1. 指纹初筛——CRC32/size 只用于挑出「同 key 出现 ≥2 次」的候选组；
 * 2. 哈希确认——候选组才读单条目算 SHA-1，内容全等判 `identical`，
 *    任一不等判 `conflict`。CRC32 有理论碰撞可能，哈希消除误判。
 *
 * 只有候选组才解压 `.vmb`，单次出现的包仍只读中央目录；哈希并发 4。
 * 任一条目读取失败时该组退回 CRC32+size 指纹，不让一个坏包把整组判成冲突。
 */
async function runMorphDupScan(): Promise<void> {
  if (effectiveScanRoots.value.length === 0) {
    message.warning(t('pages.sweep.needRoot'))
    return
  }
  morphDupRunning.value = true
  morphDupGroups.value = []
  expandedDupGroups.value = []
  try {
    const candidates = await listMorphCandidates()
    if (candidates.length === 0) return
    morphDupProgress.value = {
      done: 0,
      total: candidates.length,
      current: candidates[0]?.fileName ?? ''
    }
    const byKey = new Map<string, MorphDupOccurrence[]>()
    let done = 0
    await mapConcurrent(candidates, 6, async (candidate) => {
      try {
        const scan = await api.var.scanMorphFingerprints(candidate.varPath)
        if (scan.ok) {
          for (const morph of scan.morphs) {
            if (isWhitelistedMorph(morph.key)) continue
            const bucket = byKey.get(morph.key) ?? []
            bucket.push({
              varPath: candidate.varPath,
              fileName: candidate.fileName,
              key: morph.key,
              crc: morph.crc,
              size: morph.size,
              gender: morphGenderOf(morph.key),
              hash: null
            })
            byKey.set(morph.key, bucket)
          }
        }
      } catch {
        // 单个坏包跳过
      } finally {
        done += 1
        morphDupProgress.value = {
          done,
          total: candidates.length,
          current: candidate.fileName
        }
      }
    })

    const candidateGroups = [...byKey.entries()].filter(
      ([, occurrences]) => occurrences.length >= 2
    )
    const hashTasks = candidateGroups.flatMap(([key, occurrences]) =>
      occurrences.map((occurrence) => ({ key, occurrence }))
    )
    if (hashTasks.length > 0) {
      let hashed = 0
      morphDupProgress.value = {
        done: 0,
        total: hashTasks.length,
        current: hashTasks[0]?.occurrence.fileName ?? ''
      }
      await mapConcurrent(hashTasks, 4, async (task) => {
        try {
          task.occurrence.hash = await api.var.hashMorphVmb(
            task.occurrence.varPath,
            task.occurrence.key
          )
        } catch {
          task.occurrence.hash = null
        } finally {
          hashed += 1
          morphDupProgress.value = {
            done: hashed,
            total: hashTasks.length,
            current: task.occurrence.fileName
          }
        }
      })
    }

    const groups: MorphDupGroup[] = []
    for (const [key, occurrences] of candidateGroups) {
      const hashes = occurrences.map((row) => row.hash)
      const known = hashes.filter((hash): hash is string => hash !== null)
      let type: MorphDupType
      if (known.length === hashes.length) {
        type = new Set(known).size > 1 ? 'conflict' : 'identical'
      } else {
        // 有 `.vmb` 读取失败：整组退回 CRC32+size 指纹，坏包不污染内容判定
        const fingerprints = new Set(occurrences.map((row) => `${row.crc}:${row.size}`))
        type = fingerprints.size > 1 ? 'conflict' : 'identical'
      }
      groups.push({
        key,
        type,
        gender: morphGenderOf(key),
        occurrences: [...occurrences].sort((a, b) => a.fileName.localeCompare(b.fileName)),
        totalSize: occurrences.reduce((sum, row) => sum + row.size, 0)
      })
    }
    morphDupGroups.value = groups.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'conflict' ? -1 : 1
      return a.key.localeCompare(b.key)
    })
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    morphDupRunning.value = false
    morphDupProgress.value = null
  }
}

// ── K-3/K-4：按类型整理（只出方案，不移动；执行留给 K-5） ────────────
//
// 信号来自 `var.getContent` 的条目路径（主进程清单缓存），纯函数在
// packages/vam-formats/library/classify.ts。切换布局/阈值只重算纯函数。
const classifyLayout = ref<ClassifyLayout>('categoryFirst')
const classifyThreshold = ref<number>(0.8)
const classifyInputs = ref<ClassifyInput[]>([])
const classifyPlan = ref<ClassifyPlan | null>(null)
const classifyRunning = ref(false)
const classifyApplying = ref(false)
const classifyUndoing = ref(false)
const classifyLedger = ref<ClassifyLedger | null>(null)
const classifyApplyProgress = ref<TransferProgress | null>(null)
let stopTransferProgress: (() => void) | null = null
const classifyProgress = ref<ClassifyScanProgress>({ done: 0, total: 0, current: '' })
const classifyChecked = ref<ClassifyCategory[]>([])
const classifyDetail = ref<ClassifyCategory | null>(null)
let classifyController: AbortController | null = null
let classifyDefaultsApplied = false

const CLASSIFY_DEFAULT_CHECKED: readonly ClassifyCategory[] = [
  'clothing',
  'plugins',
  'assets',
  'hair'
]

const classifyPercent = computed<number | null>(() =>
  classifyProgress.value.total > 0
    ? Math.round((classifyProgress.value.done / classifyProgress.value.total) * 100)
    : null
)

const classifyApplyPercent = computed<number | null>(() => {
  const progress = classifyApplyProgress.value
  if (!progress || progress.total === 0) return null
  return Math.round((progress.done / progress.total) * 100)
})

const classifySelectedMoves = computed(() =>
  (classifyPlan.value?.moves ?? []).filter((move) => classifyChecked.value.includes(move.category))
)
const classifySelectedBytes = computed(() =>
  classifySelectedMoves.value.reduce((sum, move) => sum + move.sizeBytes, 0)
)

/** 点击分类行的「查看」：展开该分类的明细，再点一次收起。 */
function toggleClassifyDetail(category: ClassifyCategory): void {
  classifyDetail.value = classifyDetail.value === category ? null : category
}
const classifyDetailMoves = computed(() =>
  classifyDetail.value
    ? (classifyPlan.value?.moves ?? []).filter((move) => move.category === classifyDetail.value)
    : []
)

const classifySkipSummary = computed(() => {
  const counts = new Map<string, { count: number; sizeBytes: number }>()
  for (const entry of classifyPlan.value?.skipped ?? []) {
    const bucket = counts.get(entry.reason) ?? { count: 0, sizeBytes: 0 }
    bucket.count++
    bucket.sizeBytes += entry.sizeBytes
    counts.set(entry.reason, bucket)
  }
  return [...counts.entries()].map(([reason, bucket]) => ({ reason, ...bucket }))
})

function replanClassify(): void {
  const root = appStore.activeGameRoot
  if (!root || classifyInputs.value.length === 0) {
    classifyPlan.value = null
    return
  }
  const threshold = typeof classifyThreshold.value === 'number' ? classifyThreshold.value : 0.8
  const plan = buildClassifyPlan(
    classifyInputs.value,
    `${root.replace(/[\\/]+$/, '')}/AddonPackages`,
    classifyLayout.value,
    threshold
  )
  classifyPlan.value = plan
  if (!classifyDefaultsApplied) {
    classifyChecked.value = plan.categories
      .filter((entry) => CLASSIFY_DEFAULT_CHECKED.includes(entry.category))
      .map((entry) => entry.category)
    classifyDefaultsApplied = true
  } else {
    const present = new Set(plan.categories.map((entry) => entry.category))
    classifyChecked.value = classifyChecked.value.filter((category) => present.has(category))
  }
  if (
    classifyDetail.value &&
    !plan.categories.some((entry) => entry.category === classifyDetail.value)
  ) {
    classifyDetail.value = null
  }
}

async function runClassifyAnalysis(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.sweep.needRoot'))
    return
  }
  classifyController?.abort()
  const controller = new AbortController()
  classifyController = controller
  classifyRunning.value = true
  classifyPlan.value = null
  classifyDetail.value = null
  classifyChecked.value = []
  classifyDefaultsApplied = false

  try {
    const packages = (await queryPackages(root)).filter((pkg) =>
      pkg.filePath.replace(/\\/g, '/').toLowerCase().includes('/addonpackages/')
    )
    if (packages.length === 0) {
      message.warning(t('pages.sweep.classifyNoPackages'))
      return
    }
    classifyProgress.value = { done: 0, total: packages.length, current: '' }
    classifyInputs.value = await collectClassifyInputs(packages, {
      signal: controller.signal,
      onProgress: (next) => {
        classifyProgress.value = next
      }
    })
    replanClassify()
  } catch (error) {
    if (controller.signal.aborted) {
      message.info(t('pages.sweep.classifyCanceled'))
    } else {
      message.error(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (classifyController === controller) {
      classifyController = null
      classifyRunning.value = false
    }
  }
}

function cancelClassify(): void {
  classifyController?.abort()
}

function toggleClassifyCategory(category: ClassifyCategory, checked: boolean): void {
  classifyChecked.value = checked
    ? [...new Set([...classifyChecked.value, category])]
    : classifyChecked.value.filter((entry) => entry !== category)
}

function classifyCategoryLabel(category: ClassifyCategory): string {
  return t(`pages.sweep.classifyCategories.${category}`)
}

function classifySkipLabel(reason: string): string {
  return t(`pages.sweep.classifySkipReasons.${reason}`)
}

async function performClassifyApply(
  root: string,
  moves: { filePath: string; to: string }[]
): Promise<void> {
  classifyApplying.value = true
  classifyApplyProgress.value = null
  try {
    const result = await api.classify.apply({
      root,
      moves,
      dryRun: false,
      layout: classifyLayout.value
    })
    if (result.moved > 0) {
      // 先清方案再同步：同步失败也不能让已移动的旧方案留在页面上被二次执行。
      classifyPlan.value = null
      classifyInputs.value = []
      classifyChecked.value = []
      classifyDetail.value = null
      await loadClassifyLedger()
      try {
        // 路径变了，PackageDatabase 里的 filePath 必须立即重同步；
        // 否则用户刷新页面后点「分析」仍会看到旧路径。
        await appStore.runLibrarySync(true)
      } catch (error) {
        message.warning(
          t('pages.sweep.classifySyncWarning', {
            message: error instanceof Error ? error.message : String(error)
          })
        )
      }
    }
    if (result.ledgerWarning) {
      message.warning(t('pages.sweep.classifyLedgerWarning', { message: result.ledgerWarning }))
    } else if (result.failed.length > 0) {
      message.warning(
        t('pages.sweep.classifyResultPartial', {
          moved: result.moved,
          failed: result.failed.length
        })
      )
    } else {
      message.success(t('pages.sweep.classifyResultDone', { moved: result.moved }))
    }
  } catch (error) {
    message.error(
      t('pages.sweep.classifyApplyFailed', {
        message: error instanceof Error ? error.message : String(error)
      })
    )
  } finally {
    classifyApplying.value = false
    classifyApplyProgress.value = null
  }
}

async function runClassifyApply(): Promise<void> {
  const root = appStore.activeGameRoot
  const moves = classifySelectedMoves.value.map((move) => ({
    filePath: move.filePath,
    to: move.to,
    category: move.category,
    confidence: move.confidence,
    sizeBytes: move.sizeBytes,
    reason: move.reason
  }))
  if (!root || moves.length === 0) return

  classifyApplying.value = true
  try {
    const preview = await api.classify.apply({
      root,
      moves,
      dryRun: true,
      layout: classifyLayout.value
    })
    if (preview.moved === 0) {
      message.warning(t('pages.sweep.classifyPreviewEmpty'))
      return
    }
    dialog.warning({
      title: t('pages.sweep.classifyConfirmTitle'),
      content: t('pages.sweep.classifyConfirmBody', {
        n: preview.moved,
        failed: preview.failed.length
      }),
      positiveText: t('pages.sweep.classifyConfirm'),
      negativeText: t('common.cancel'),
      onPositiveClick: () => performClassifyApply(root, moves)
    })
  } catch (error) {
    message.error(
      t('pages.sweep.classifyApplyFailed', {
        message: error instanceof Error ? error.message : String(error)
      })
    )
  } finally {
    classifyApplying.value = false
  }
}

async function exportClassifyPlan(): Promise<void> {
  const plan = classifyPlan.value
  if (!plan) return
  try {
    const payload = {
      generatedAt: new Date().toISOString(),
      layout: plan.layout,
      addonRoot: plan.addonRoot,
      minConfidence: plan.minConfidence,
      selectedCategories: classifyChecked.value,
      moves: classifySelectedMoves.value,
      skipped: plan.skipped
    }
    const saved = await api.path.saveTextFile(
      'vamtidy-classify-plan.json',
      JSON.stringify(payload, null, 2)
    )
    if (saved) message.success(t('pages.sweep.classifyExported'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

watch([classifyLayout, classifyThreshold], () => {
  if (classifyInputs.value.length > 0) replanClassify()
})

onMounted(() => {
  stopTransferProgress = api.fs.onTransferProgress((progress) => {
    if (progress.source === 'classify') classifyApplyProgress.value = progress
  })
})

onBeforeUnmount(() => {
  classifyController?.abort()
  if (morphDupSearchTimer) clearTimeout(morphDupSearchTimer)
  morphDupSearchTimer = null
  stopTransferProgress?.()
  stopTransferProgress = null
})

/** 切到这两个标签时自动加载一次（数据现成，无需用户再点）。 */
function classifyLedgerPath(root: string): string {
  return `${root.replace(/[\\/]+$/, '')}/AddonPackages/_VaMTidy/categories.json`
}

async function loadClassifyLedger(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    classifyLedger.value = null
    return
  }
  const path = classifyLedgerPath(root)
  try {
    if (!(await api.fs.exists(path))) {
      classifyLedger.value = null
      return
    }
    const raw = await api.fs.readTextFile(path)
    const parsed = JSON.parse(raw) as ClassifyLedger
    classifyLedger.value = parsed?.version === 1 && Array.isArray(parsed.moves) ? parsed : null
  } catch {
    // 台账损坏/被占用不影响分析；撤销按钮不出现即可。
    classifyLedger.value = null
  }
}

async function performUndoClassify(): Promise<void> {
  const root = appStore.activeGameRoot
  const ledger = classifyLedger.value
  if (!root || !ledger || ledger.moves.length === 0) return
  classifyUndoing.value = true
  try {
    const moves = ledger.moves.map((move) => ({ from: move.to, to: move.from }))
    // 反向移动前逐条查目标：原路径若已有新文件，绝不能覆盖。
    // 同时过滤源已不存在的条目（上次部分撤销/用户手动移走），使重试收敛。
    const [sources, occupied] = await Promise.all([
      api.fs.existsMany(moves.map((move) => move.from)),
      api.fs.existsMany(moves.map((move) => move.to))
    ])
    const allowed = moves.filter((_move, index) => sources[index] && !occupied[index])
    const missing = sources.filter((exists) => !exists).length
    const blocked = moves.length - allowed.length - missing
    if (allowed.length === 0) {
      if (missing === moves.length) {
        await api.fs.deleteFile(classifyLedgerPath(root))
        classifyLedger.value = null
        message.success(t('pages.sweep.classifyUndoDone', { n: 0 }))
      } else {
        message.warning(t('pages.sweep.classifyUndoBlocked', { n: blocked + missing }))
      }
      return
    }

    const result = await api.fs.moveFiles(allowed)
    await appStore.runLibrarySync(true)
    classifyPlan.value = null
    classifyInputs.value = []
    classifyChecked.value = []
    classifyDetail.value = null

    if (blocked === 0 && missing === 0 && result.failed.length === 0) {
      await api.fs.deleteFile(classifyLedgerPath(root))
      classifyLedger.value = null
      message.success(t('pages.sweep.classifyUndoDone', { n: result.done }))
    } else {
      await loadClassifyLedger()
      message.warning(
        t('pages.sweep.classifyUndoPartial', {
          n: result.done,
          failed: result.failed.length + blocked
        })
      )
    }
  } catch (error) {
    message.error(
      t('pages.sweep.classifyUndoFailed', {
        message: error instanceof Error ? error.message : String(error)
      })
    )
  } finally {
    classifyUndoing.value = false
  }
}

function confirmUndoClassify(): void {
  const ledger = classifyLedger.value
  if (!ledger || ledger.moves.length === 0) return
  dialog.warning({
    title: t('pages.sweep.classifyUndoTitle'),
    content: t('pages.sweep.classifyUndoConfirm', { n: ledger.moves.length }),
    positiveText: t('pages.sweep.classifyUndoAction'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => performUndoClassify()
  })
}

watch(activeTab, (tab) => {
  if (tab === 'classify') void loadClassifyLedger()
})

const groups = computed<DuplicateGroup[]>(() =>
  libraryStore.result?.root === appStore.activeGameRoot ? libraryStore.result.groups : []
)
/** 原版筛选卡：按差异类型筛选（全部 / 完全相同 / 部分差异）。 */
const diffFilter = ref<'all' | 'identical' | 'conflict'>('all')
const showTolerance = ref(false)
const showRules = ref(false)
const tolerancePercent = ref(10)

const filteredGroups = computed(() => {
  if (diffFilter.value === 'all') return groups.value
  return groups.value.filter((group) => group.type === diffFilter.value)
})

/**
 * 重复组分页（每页 20 组）。
 *
 * 4k 库的重复组可达数百条，一次性渲染全部组行（含展开后的文件行）会拖慢首帧。
 * 只对「组」分页，组内文件列表仍整体展开——勾选、批量对比与删除的语义不变。
 * 「全选」按当前筛选结果（跨页）生效，不是按当前页，避免用户以为漏选。
 */
const groupsPage = ref(1)
const groupsPageSize = ref(20)
const groupsPageCount = computed(() =>
  Math.max(1, Math.ceil(filteredGroups.value.length / groupsPageSize.value))
)
const pagedGroups = computed(() => {
  const start = (groupsPage.value - 1) * groupsPageSize.value
  return filteredGroups.value.slice(start, start + groupsPageSize.value)
})
watch([diffFilter, groupsPageSize], () => {
  groupsPage.value = 1
})
watch(groupsPageCount, (count) => {
  if (groupsPage.value > count) groupsPage.value = count
})

const scanning = computed(() => libraryStore.scanning)
const progress = computed(() => libraryStore.progress)
const progressPercent = computed(() =>
  progress.value.total && progress.value.total > 0
    ? Math.round((progress.value.done / progress.value.total) * 100)
    : null
)
/** 重复页选择键是 `filepath`（1.2.2 `DeleteBatch` 的 `selected`），逐文件勾选。 */
const duplicateSelected = ref<Set<string>>(new Set())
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
 * 然后把保留项之外的文件逐条勾选（用户再确认删除）。
 */
/** 规则弹窗里的「自动选择保留项」：跑完自动选择并关窗。 */
async function runAutoSelectFromRules(): Promise<void> {
  await runAutoSelect()
  showRules.value = false
}

async function runAutoSelect(): Promise<void> {
  if (groups.value.length === 0) {
    message.warning(t('pages.sweep.selectRulesNeedScan'))
    return
  }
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
    // 逐文件勾选：自动选择保留项之外的文件全部标记为待删（1.2.2 同口径）
    duplicateSelected.value = new Set(duplicateDeletionPathsFromKeepers(groups.value, kept))
    message.success(t('pages.sweep.autoSelectDone', { n: duplicateSelected.value.size }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    autoRunning.value = false
  }
}
const fileByPath = computed(
  () => new Map(libraryStore.result?.files.map((file) => [file.filePath, file]))
)
const selectedFileCount = computed(() => duplicateSelected.value.size)
const selectedBytes = computed(() => {
  let total = 0
  for (const path of duplicateSelected.value) total += fileByPath.value.get(path)?.size ?? 0
  return total
})
/** 汇总条里的「涉及 N 组」：有任一文件被选中的组。 */
const selectedGroupCount = computed(
  () =>
    groups.value.filter((group) =>
      group.files.some((file) => duplicateSelected.value.has(file.filePath))
    ).length
)

function isDuplicateSelected(filePath: string): boolean {
  return duplicateSelected.value.has(filePath)
}

function setDuplicateSelected(filePath: string, checked: boolean): void {
  const next = new Set(duplicateSelected.value)
  if (checked) next.add(filePath)
  else next.delete(filePath)
  duplicateSelected.value = next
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

function fileSize(file: LibraryVarFile): string {
  return formatBytes(file.size)
}

async function startScan(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  const roots = effectiveScanRoots.value
  if (roots.length === 0) {
    message.warning(t('pages.sweep.needRoot'))
    return
  }
  duplicateSelected.value = new Set()
  expandedIds.value = []
  try {
    const result = await libraryStore.scanRoots(
      roots,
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
  const paths = [...duplicateSelected.value]
  try {
    if (checkDependencies.value) {
      assertDuplicateDeletionDependencies(paths, libraryStore.result?.files ?? [])
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
    return
  }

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
        const results = await api.fs.deleteFilesDetailed(paths)
        const removed = trashRemovedPaths(results)
        const failed = trashFailedPaths(results)
        libraryStore.applyDeletion(removed)
        duplicateSelected.value = new Set()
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
    duplicateSelected.value = new Set()
    expandedIds.value = []
    scanned.value = false
    showDiff.value = false
    diffGroup.value = null
    oldGroups.value = []
    oldSelected.value = []
    oldThumbs.clear()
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
      <NTabPane name="classify">
        <template #tab>{{ t('pages.sweep.tabClassify') }}</template>
      </NTabPane>
    </NTabs>

    <!-- ── 整理重复包（原版：扫描条 + 筛选卡 + 结果/空态卡，无左右分栏） ── -->
    <template v-if="activeTab === 'duplicate'">
      <!-- 扫描条 992×34：开始扫描 107 + 扫描范围 186（连体）…… 删除所选 107 -->
      <div class="sweep__scanbar">
        <div class="sweep__scanbar-group">
          <NButton
            type="primary"
            class="sweep__scan-start"
            :loading="scanning"
            :disabled="!hasRoot"
            @click="startScan"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="search" /></NIcon
            ></template>
            {{ t('pages.sweep.scanStart') }}
          </NButton>
          <NButton class="sweep__scan-scope" :disabled="!hasRoot" @click="showScanScope = true">
            {{ t('pages.sweep.scanScope') }}
            {{ t('pages.sweep.scopeSelectedPrefix') }}
            <span class="sweep__scope-num vt-num">{{ effectiveScanRoots.length }}</span>
            {{ t('pages.sweep.scopeSelectedSuffix') }}
          </NButton>
        </div>
        <div class="sweep__scanbar-spacer" />
        <NButton
          type="error"
          secondary
          :loading="deleting"
          :disabled="selectedFileCount === 0"
          @click="confirmDelete"
        >
          <template #icon
            ><NIcon :size="15"><AppIcon name="trash" /></NIcon
          ></template>
          {{ t('pages.sweep.deleteSelectedShort') }}
        </NButton>
      </div>

      <!-- 筛选卡 992×60：筛选差异 + 全部(N) 下拉 160 + 修改容差 107 …… 开始自动选择 111 + 选择规则 83 -->
      <Panel class="sweep__filter">
        <div class="sweep__filter-inner">
          <span class="sweep__filter-label">{{ t('pages.sweep.filterDiff') }}</span>
          <NSelect
            v-model:value="diffFilter"
            class="sweep__filter-select"
            :options="[
              { label: `${t('pages.sweep.filterAll')} (${groups.length})`, value: 'all' },
              {
                label: `${t('pages.sweep.typeIdentical')} (${groups.filter((g) => g.type === 'identical').length})`,
                value: 'identical'
              },
              {
                label: `${t('pages.sweep.typeConflict')} (${groups.filter((g) => g.type === 'conflict').length})`,
                value: 'conflict'
              }
            ]"
          />
          <NButton @click="showTolerance = true">
            <template #icon
              ><NIcon :size="15"><AppIcon name="sliders" /></NIcon
            ></template>
            {{ t('pages.sweep.modifyTolerance') }}
          </NButton>
          <div class="sweep__filter-spacer" />
          <!-- 原版扫描前即为实心可点（无组时点击只提示「请先扫描」） -->
          <NButton
            type="primary"
            :loading="autoRunning"
            :disabled="!hasRoot"
            @click="runAutoSelect"
          >
            {{ t('pages.sweep.autoSelectStart') }}
          </NButton>
          <NButton secondary @click="showRules = true">{{ t('pages.sweep.selectRules') }}</NButton>
        </div>
      </Panel>

      <!-- 结果 / 空态卡 992×501 -->
      <Panel class="sweep__result" padded>
        <TaskProgress
          v-if="scanning"
          :percent="progressPercent"
          :done="progress.done"
          :total="progress.total ?? undefined"
          :label="
            progress.phase === 'hashing' ? t('pages.sweep.hashing') : t('pages.sweep.scanning')
          "
          :current="progress.current"
          :stop-text="t('pages.sweep.stopScan')"
          @stop="libraryStore.cancel()"
        />

        <!-- 结果列表：morph-item 行（原版实测） -->
        <div v-else-if="filteredGroups.length > 0" class="sweep__list">
          <div v-for="group in pagedGroups" :key="group.id" class="sweep__morph">
            <div class="sweep__morph-row">
              <button type="button" class="sweep__morph-main" @click="toggleExpanded(group.id)">
                <span class="sweep__morph-title">
                  <NTag
                    size="small"
                    :bordered="false"
                    :type="group.type === 'identical' ? 'default' : 'warning'"
                  >
                    {{
                      group.type === 'identical'
                        ? t('pages.sweep.typeIdentical')
                        : t('pages.sweep.typeConflict')
                    }}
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

            <!-- 展开：逐文件勾选（1.2.2 `DeleteBatch` 以 filepath 为键） -->
            <div v-if="isExpanded(group.id)" class="sweep__occurrences">
              <div v-for="file in group.files" :key="file.filePath" class="sweep__occ">
                <NCheckbox
                  :checked="isDuplicateSelected(file.filePath)"
                  :aria-label="file.fileName"
                  @update:checked="(checked) => setDuplicateSelected(file.filePath, checked)"
                />
                <span class="sweep__occ-main">
                  <span class="sweep__occ-name">{{ file.fileName }}</span>
                  <span class="sweep__occ-path">{{ file.dir }}</span>
                </span>
                <span class="sweep__occ-meta">
                  <span class="sweep__occ-size vt-num">{{ fileSize(file) }}</span>
                  <NButton size="tiny" secondary @click.stop="openDupDrawer(file)">
                    {{ t('pages.varfile.detail') }}
                  </NButton>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div v-else-if="!hasRoot" class="sweep__empty">
          <EmptyState
            :description="t('pages.sweep.needRoot')"
            :hint="t('pages.sweep.needRootHint')"
          >
            <template #action>
              <NButton type="primary" @click="router.push('/resources/libraryDir')">
                {{ t('pages.sweep.goLibrary') }}
              </NButton>
            </template>
          </EmptyState>
        </div>

        <div v-else-if="scanned && groups.length > 0" class="sweep__empty">
          <EmptyState
            :description="t('pages.sweep.noDuplicates')"
            :hint="t('pages.sweep.noDuplicatesHint')"
          />
        </div>

        <!-- 重复组分页：贴结果卡底部右对齐 -->
        <div v-if="filteredGroups.length > 0" class="sweep__old-pager">
          <NPagination
            v-model:page="groupsPage"
            v-model:page-size="groupsPageSize"
            :page-count="groupsPageCount"
            :page-sizes="[20, 50, 100]"
            show-quick-jumper
            show-size-picker
          />
        </div>

        <!-- 原版大空态：24px 标题 + 两行说明（居中） -->
        <div v-else class="sweep__empty-hero">
          <span class="sweep__empty-icon">
            <NIcon :size="32"><AppIcon name="leaf" /></NIcon>
          </span>
          <h2 class="sweep__empty-title">{{ t('pages.sweep.dupEmptyTitle') }}</h2>
          <p class="sweep__empty-hint">{{ t('pages.sweep.dupEmptyHint1') }}</p>
          <p class="sweep__empty-hint">{{ t('pages.sweep.dupEmptyHint2') }}</p>
        </div>
      </Panel>

      <!-- 修改容差弹窗（原版：按体积差百分比放宽「完全相同」判定） -->
      <NModal
        v-model:show="showTolerance"
        preset="card"
        :title="t('pages.sweep.modifyTolerance')"
        style="width: 420px"
      >
        <div class="sweep__tolerance">
          <span class="sweep__tolerance-label">{{ t('pages.sweep.toleranceLabel') }}</span>
          <NInputNumber
            v-model:value="tolerancePercent"
            :min="0"
            :max="100"
            :step="1"
            size="small"
            class="sweep__tolerance-input"
          />
          <span class="sweep__tolerance-unit">%</span>
        </div>
        <p class="sweep__hint">{{ t('pages.sweep.toleranceHint') }}</p>
        <template #footer>
          <div class="sweep__tolerance-footer">
            <NButton size="small" @click="showTolerance = false">{{ t('common.cancel') }}</NButton>
            <NButton size="small" type="primary" @click="showTolerance = false">
              {{ t('common.confirm') }}
            </NButton>
          </div>
        </template>
      </NModal>

      <!-- 选择规则（自动选择的保存/删除目录与体积偏好） -->
      <NModal
        v-model:show="showRules"
        preset="card"
        :title="t('pages.sweep.selectRules')"
        style="width: 520px"
      >
        <div class="sweep__rules sweep__panel">
          <div class="sweep__option">
            <span class="sweep__option-label">{{ t('pages.sweep.autoSize') }}</span>
            <NRadioGroup v-model:value="autoSettings.sizePreference" size="small">
              <NRadioButton value="none">{{ t('pages.sweep.autoSizeNone') }}</NRadioButton>
              <NRadioButton value="largest">{{ t('pages.sweep.autoSizeLargest') }}</NRadioButton>
              <NRadioButton value="smallest">{{ t('pages.sweep.autoSizeSmallest') }}</NRadioButton>
            </NRadioGroup>
          </div>
          <NCheckbox v-model:checked="autoSettings.includeConflict">
            {{ t('pages.sweep.autoIncludeConflict') }}
          </NCheckbox>
          <div class="sweep__option">
            <span class="sweep__option-label">{{ t('pages.sweep.autoSaveDirs') }}</span>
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
            <span class="sweep__option-label">{{ t('pages.sweep.autoDeleteDirs') }}</span>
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
            <div v-for="(dir, index) in autoSettings.deleteDirs" :key="dir" class="sweep__dir-item">
              <span class="sweep__dir-path" :title="dir">{{ dir }}</span>
              <button type="button" class="sweep__dir-remove" @click="removeDir('delete', index)">
                ×
              </button>
            </div>
          </div>
          <p class="sweep__hint">{{ t('pages.sweep.autoSelectHint') }}</p>
        </div>
        <template #footer>
          <div class="sweep__tolerance-footer">
            <NButton size="small" @click="showRules = false">{{ t('common.cancel') }}</NButton>
            <NButton
              size="small"
              type="primary"
              :loading="autoRunning"
              :disabled="groups.length === 0"
              @click="runAutoSelectFromRules"
            >
              {{ t('pages.sweep.autoSelectRun') }}
            </NButton>
          </div>
        </template>
      </NModal>

      <!-- 常驻底部汇总 -->
      <div v-if="selectedFileCount > 0" class="sweep__summary-bar">
        <span class="sweep__summary">
          {{
            t('pages.sweep.selectedSummary', {
              groups: selectedGroupCount,
              files: selectedFileCount,
              size: formatBytes(selectedBytes)
            })
          }}
        </span>
      </div>
    </template>

    <!-- ── 整理旧版本包（原版：扫描条 + 左「扫描结果」/ 右「准备删除」两栏） ── -->
    <template v-else-if="activeTab === 'old'">
      <div class="sweep__scanbar">
        <div class="sweep__scanbar-group">
          <NButton
            type="primary"
            class="sweep__scan-start"
            :loading="oldLoading"
            :disabled="!hasRoot"
            @click="loadOldVersions"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="search" /></NIcon
            ></template>
            {{ t('pages.sweep.scanStart') }}
          </NButton>
          <NButton
            class="sweep__scan-scope"
            :disabled="!hasRoot"
            @click="showOldScanOptions = true"
          >
            {{ t('pages.sweep.scanOptions') }}
          </NButton>
          <span class="sweep__scope-inline">
            {{ t('pages.sweep.scopeSelectedPrefix') }}
            <span class="vt-num">{{ effectiveScanRoots.length }}</span>
            {{ t('pages.sweep.scopeSelectedSuffix') }}
          </span>
        </div>
      </div>

      <div class="sweep__old-cols">
        <!-- 左：扫描结果 -->
        <Panel class="sweep__old-left">
          <div class="sweep__old-head">
            <span class="sweep__old-title">
              {{ t('pages.sweep.oldScanResult', { n: oldGroups.length }) }}
            </span>
            <div class="sweep__old-head-actions">
              <NButton size="small" secondary @click="showOldRules = true">
                {{ t('pages.sweep.selectRules') }}
              </NButton>
              <NTooltip trigger="hover" :disabled="oldGroups.length === 0">
                <template #trigger>
                  <NButton
                    size="small"
                    secondary
                    :disabled="oldGroups.length === 0"
                    @click="pickOldOne"
                  >
                    {{ t('pages.sweep.oldPickOne') }}
                  </NButton>
                </template>
                {{ t('pages.sweep.oldPickOneHint') }}
              </NTooltip>
            </div>
          </div>

          <div class="sweep__old-body">
            <template v-if="oldGroups.length > 0">
              <NAlert type="info" :bordered="false" class="sweep__old-info">
                {{ t('pages.sweep.oldInfo') }}
              </NAlert>

              <Panel v-for="group in oldPagedGroups" :key="group.key" class="sweep__old-group">
                <div class="sweep__old-group-head">
                  <img
                    v-if="oldThumbOf(group.key)"
                    :src="oldThumbOf(group.key)"
                    class="sweep__old-thumb"
                    alt=""
                  />
                  <span v-else class="sweep__old-thumb sweep__old-thumb--empty">
                    <NIcon :size="28"><AppIcon name="cube" /></NIcon>
                  </span>
                  <div class="sweep__old-group-main">
                    <div class="sweep__old-group-title-row">
                      <span class="sweep__old-group-title" :title="group.key">{{ group.key }}</span>
                      <div class="sweep__old-group-actions">
                        <NButton size="small" @click="selectOldGroup(group)">
                          {{ t('pages.sweep.oldSelectAll') }}
                        </NButton>
                        <NButton size="small" @click="invertOldGroup(group)">
                          {{ t('pages.sweep.oldInvert') }}
                        </NButton>
                      </div>
                    </div>

                    <div class="sweep__old-rows">
                      <div v-for="row in group.versions" :key="row.filePath" class="sweep__old-row">
                        <NCheckbox
                          :checked="oldSelected.includes(row.filePath)"
                          :aria-label="row.fileName"
                          @update:checked="toggleOld(row.filePath)"
                        />
                        <span class="sweep__old-row-name" :title="row.fileName">
                          {{ row.fileName }}
                        </span>
                        <NTag v-if="oldComputing" size="small" type="info" :bordered="false">
                          {{ t('pages.sweep.oldWaiting') }}
                        </NTag>
                        <template v-else>
                          <NTag
                            size="small"
                            :bordered="false"
                            :type="row.dependentCount === 0 ? 'warning' : undefined"
                          >
                            {{ t('pages.sweep.oldDependentCount', { n: row.dependentCount }) }}
                          </NTag>
                          <NTag
                            v-if="row.dependentCount === 0"
                            size="small"
                            type="warning"
                            :bordered="false"
                          >
                            {{ t('pages.sweep.oldNotNeeded') }}
                          </NTag>
                        </template>
                      </div>
                    </div>
                  </div>
                </div>
              </Panel>

              <div class="sweep__old-pager">
                <NPagination
                  v-model:page="oldPage"
                  v-model:page-size="oldPageSize"
                  :page-count="oldPageCount"
                  :page-sizes="[20, 50, 100]"
                  show-quick-jumper
                  show-size-picker
                />
              </div>
            </template>

            <div v-else-if="!hasRoot" class="sweep__empty">
              <EmptyState
                :description="t('pages.sweep.needRoot')"
                :hint="t('pages.sweep.needRootHint')"
              >
                <template #action>
                  <NButton type="primary" @click="router.push('/resources/libraryDir')">
                    {{ t('pages.sweep.goLibrary') }}
                  </NButton>
                </template>
              </EmptyState>
            </div>

            <div v-else class="sweep__empty-hero">
              <span class="sweep__empty-icon">
                <NIcon :size="32"><AppIcon name="leaf" /></NIcon>
              </span>
              <h2 class="sweep__empty-title">{{ t('pages.sweep.oldEmptyTitle') }}</h2>
              <p class="sweep__empty-hint">{{ t('pages.sweep.oldEmptyHint') }}</p>
              <p class="sweep__empty-hint">{{ t('pages.sweep.oldEmptyHint2') }}</p>
            </div>
          </div>
        </Panel>

        <!-- 右：准备删除 -->
        <Panel class="sweep__old-right">
          <div class="sweep__old-head">
            <span class="sweep__old-title">
              {{ t('pages.sweep.oldPrepared', { n: oldSelected.length }) }}
            </span>
          </div>
          <div class="sweep__old-actions">
            <NButton size="small" :disabled="oldSelected.length === 0" @click="clearOldSelection">
              {{ t('pages.sweep.oldCancelAll') }}
            </NButton>
            <NButton
              size="small"
              type="error"
              :disabled="oldSelected.length === 0"
              :loading="deleting"
              @click="confirmDeleteOld"
            >
              {{ t('pages.sweep.oldDeleteAll') }}
            </NButton>
            <NButton size="small" :disabled="oldSelected.length === 0" @click="openOldMove">
              {{ t('pages.sweep.oldMove') }}
            </NButton>
          </div>

          <div class="sweep__old-body">
            <div v-if="oldSelected.length > 0" class="sweep__old-prepared">
              <div v-for="path in oldSelected" :key="path" class="sweep__old-prepared-row">
                <span class="sweep__old-prepared-name" :title="path">{{ basename(path) }}</span>
                <NButton size="tiny" @click="removeOldSelection(path)">
                  {{ t('pages.sweep.oldRemove') }}
                </NButton>
              </div>
            </div>
            <div v-else class="sweep__empty-hero sweep__empty-hero--compact">
              <h2 class="sweep__empty-title">{{ t('pages.sweep.oldDeleteArea') }}</h2>
              <p class="sweep__empty-hint">{{ t('pages.sweep.oldDeleteAreaHint') }}</p>
            </div>
          </div>
        </Panel>
      </div>
    </template>

    <!-- ── 整理不被需要的包（原版：扫描选项卡 + 扫描结果列表） ── -->
    <template v-else-if="activeTab === 'unused'">
      <div class="sweep__unused-tab">
        <Panel class="sweep__unused-options" padded>
          <h3 class="sweep__panel-title">{{ t('pages.sweep.scanOptions') }}</h3>

          <div class="sweep__step">
            <p class="sweep__step-title">
              <span class="sweep__step-num">1</span>
              {{ t('pages.sweep.unusedStep1') }}
              <span class="sweep__step-meta">
                {{ t('pages.sweep.scopeSelectedPrefix') }}
                <span class="sweep__scope-num vt-num">{{ appStore.gameRoots.length || 0 }}</span>
                {{ t('pages.sweep.scopeSelectedSuffix') }}
              </span>
            </p>
            <div class="sweep__step-box">
              <div class="sweep__step-box-head">
                <span class="sweep__hint">{{ t('pages.sweep.unusedStep1Hint') }}</span>
                <div class="sweep__step-box-actions">
                  <NButton size="small" @click="selectAllRoots(true)">
                    {{ t('pages.sweep.selectAllShort') }}
                  </NButton>
                  <NButton size="small" @click="selectAllRoots(false)">
                    {{ t('pages.sweep.selectNoneShort') }}
                  </NButton>
                </div>
              </div>
              <NCheckbox
                v-for="root in appStore.gameRoots"
                :key="root"
                :checked="unusedScanRoots.includes(root)"
                @update:checked="(on: boolean) => toggleRoot('scan', root, on)"
              >
                {{ rootName(root) }}
              </NCheckbox>
            </div>
          </div>

          <div class="sweep__step">
            <p class="sweep__step-title">
              <span class="sweep__step-num">2</span>
              {{ t('pages.sweep.unusedStep2') }}
              <span class="sweep__step-meta">
                {{ t('pages.sweep.scopeSelectedPrefix') }}
                <span class="sweep__scope-num vt-num">{{ unusedSourceRoots.length }}</span>
                {{ t('pages.sweep.scopeSelectedSuffix') }}
              </span>
            </p>
            <div class="sweep__step-box">
              <div class="sweep__step-box-head">
                <span class="sweep__hint">{{ t('pages.sweep.unusedStep2Hint') }}</span>
                <div class="sweep__step-box-actions">
                  <NButton size="small" @click="selectAllSourceRoots(true)">
                    {{ t('pages.sweep.selectAllShort') }}
                  </NButton>
                  <NButton size="small" @click="selectAllSourceRoots(false)">
                    {{ t('pages.sweep.selectNoneShort') }}
                  </NButton>
                </div>
              </div>
              <NCheckbox
                v-for="root in appStore.gameRoots"
                :key="root"
                :checked="unusedSourceRoots.includes(root)"
                @update:checked="(on: boolean) => toggleRoot('source', root, on)"
              >
                {{ rootName(root) }}
              </NCheckbox>
            </div>
          </div>

          <div class="sweep__step">
            <p class="sweep__step-title">
              <span class="sweep__step-num">3</span>
              {{ t('pages.sweep.unusedStep3') }}
            </p>
            <NCheckbox v-model:checked="unusedConsiderPreset">
              {{ t('pages.sweep.unusedStep3Hint') }}
            </NCheckbox>
          </div>

          <div class="sweep__step-actions">
            <NButton
              type="primary"
              :loading="unusedLoading"
              :disabled="!hasRoot"
              @click="loadUnused"
            >
              {{ t('pages.sweep.startCalc') }}
            </NButton>
          </div>
        </Panel>

        <!-- 扫描结果（原版 ListView）：筛选 + 分页 + 勾选 + 批量移走/删除 -->
        <Panel v-if="unused.length > 0" class="sweep__unused-results">
          <div class="sweep__unused-head">
            <div class="sweep__unused-head-left">
              <span class="sweep__unused-title">
                {{ t('pages.sweep.unusedResultTitle') }}
              </span>
              <div class="sweep__unused-select-actions">
                <NTooltip trigger="hover">
                  <template #trigger>
                    <NButton
                      size="small"
                      :disabled="!unusedHasFilter"
                      @click="selectAllUnusedResults"
                    >
                      {{ t('pages.sweep.unusedSelectAllResults') }}
                    </NButton>
                  </template>
                  {{
                    unusedHasFilter
                      ? t('pages.sweep.unusedSelectAllTooltip')
                      : t('pages.sweep.unusedSelectAllDisabledTooltip')
                  }}
                </NTooltip>
                <NTooltip trigger="hover">
                  <template #trigger>
                    <NButton size="small" @click="invertUnusedSelection">
                      {{ t('pages.sweep.unusedInvert') }}
                    </NButton>
                  </template>
                  {{ t('pages.sweep.unusedInvertTooltip') }}
                </NTooltip>
                <NTooltip trigger="hover">
                  <template #trigger>
                    <NButton size="small" @click="clearUnusedSelection">
                      {{ t('pages.sweep.unusedDeselectAll') }}
                    </NButton>
                  </template>
                  {{ t('pages.sweep.unusedDeselectAllTooltip') }}
                </NTooltip>
              </div>
            </div>
            <div class="sweep__unused-head-actions">
              <NButton
                size="small"
                :disabled="unusedSelected.length === 0 || unusedLoading"
                @click="openUnusedMove"
              >
                {{ t('pages.sweep.unusedMoveSelected', { n: unusedSelected.length }) }}
              </NButton>
              <NButton
                size="small"
                type="primary"
                :disabled="unusedSelected.length === 0 || unusedLoading"
                @click="openUnusedDelete"
              >
                {{ t('pages.sweep.unusedDeleteSelected', { n: unusedSelected.length }) }}
              </NButton>
            </div>
          </div>

          <div class="sweep__unused-filters">
            <NButton v-if="!unusedSearchText" size="small" @click="openUnusedSearch">
              {{ t('pages.sweep.unusedSearch') }}
            </NButton>
            <NButton v-else size="small" secondary type="primary" @click="clearUnusedSearch">
              {{ t('pages.sweep.unusedSearchActive', { text: unusedSearchText }) }}
            </NButton>
            <NSelect
              v-model:value="unusedCategories"
              class="sweep__unused-category"
              multiple
              clearable
              :options="unusedCategoryOptions"
              :placeholder="t('pages.sweep.unusedFilterCategory')"
            />
            <NSelect
              v-model:value="unusedFolders"
              class="sweep__unused-folder"
              multiple
              clearable
              filterable
              :options="unusedFolderOptions"
              :placeholder="t('pages.sweep.unusedFilterFolder')"
            />
          </div>

          <div class="sweep__unused-summary">
            <span class="sweep__unused-count">
              {{ t('pages.sweep.unusedFound', { n: unused.length }) }}
              <span v-if="unusedHasFilter">
                {{ t('pages.sweep.unusedFiltered', { n: unusedFiltered.length }) }}
              </span>
            </span>
            <span class="sweep__unused-selected">
              {{ t('pages.sweep.unusedSelectedCount', { n: unusedSelected.length }) }}
            </span>
            <NPagination
              v-model:page="unusedPage"
              v-model:page-size="unusedPageSize"
              :page-count="unusedPageCount"
              :page-sizes="[20, 50, 100]"
              show-quick-jumper
              show-size-picker
            />
          </div>

          <div class="sweep__unused-list">
            <div v-if="unusedPageRows.length > 0" class="sweep__unused-page-select">
              <NCheckbox
                :checked="unusedPageAllSelected"
                :indeterminate="unusedPageIndeterminate"
                @update:checked="toggleUnusedPage"
              >
                {{ t('pages.sweep.unusedSelectPage') }}
              </NCheckbox>
            </div>

            <div v-for="row in unusedPageRows" :key="row.filePath" class="sweep__unused-row">
              <NCheckbox
                :checked="unusedSelectedSet.has(row.filePath)"
                size="large"
                :aria-label="row.fileName"
                @update:checked="(on: boolean) => setUnusedSelection(row.filePath, on)"
              />
              <img
                v-if="unusedThumbOf(row.filePath)"
                :src="unusedThumbOf(row.filePath)"
                class="sweep__unused-thumb"
                alt=""
              />
              <span v-else class="sweep__unused-thumb sweep__unused-thumb--empty">
                <NIcon :size="24"><AppIcon name="cube" /></NIcon>
              </span>
              <div class="sweep__unused-row-main">
                <div class="sweep__unused-row-title">
                  <NTag
                    size="small"
                    :bordered="false"
                    :color="{ color: categoryColor(row.category), textColor: '#fff' }"
                    class="sweep__unused-category-tag"
                  >
                    {{ t(`pages.varfile.categories.${normalizeUnusedCategory(row.category)}`) }}
                  </NTag>
                  <strong class="sweep__unused-row-name" :title="row.fileName">
                    {{ row.fileName }}
                  </strong>
                </div>
                <span class="sweep__unused-row-path" :title="row.filePath">
                  {{ row.filePath }}
                </span>
              </div>
              <NButton size="small" @click="openUnusedDrawer(row)">
                {{ t('pages.sweep.unusedDetail') }}
              </NButton>
            </div>

            <div v-if="unusedPageRows.length === 0" class="sweep__unused-empty">
              <EmptyState
                :description="t('pages.sweep.unusedEmptyFiltered')"
                :hint="t('pages.sweep.unusedEmptyFilteredHint')"
              />
            </div>
          </div>

          <div v-if="unusedPageRows.length > 0" class="sweep__unused-pagination">
            <NPagination
              v-model:page="unusedPage"
              v-model:page-size="unusedPageSize"
              :page-count="unusedPageCount"
              :page-sizes="[20, 50, 100]"
              show-quick-jumper
              show-size-picker
            />
          </div>
        </Panel>
      </div>
    </template>

    <!-- ── 整理变形（原版：双视图分段 + 扫描选项卡（阈值/开始扫描/白名单）+ 空态） ── -->
    <template v-else-if="activeTab === 'morph'">
      <div class="sweep__morph-tabs" role="tablist">
        <button
          type="button"
          class="sweep__morph-tab"
          :class="{ 'sweep__morph-tab--active': morphView === 'count' }"
          role="tab"
          :aria-selected="morphView === 'count'"
          @click="morphView = 'count'"
        >
          {{ t('pages.sweep.morphCountTab') }}
        </button>
        <button
          type="button"
          class="sweep__morph-tab"
          :class="{ 'sweep__morph-tab--active': morphView === 'duplicate' }"
          role="tab"
          :aria-selected="morphView === 'duplicate'"
          @click="morphView = 'duplicate'"
        >
          {{ t('pages.sweep.morphDupTab') }}
        </button>
      </div>

      <Panel v-if="morphView === 'count'" class="sweep__morph-options">
        <div class="sweep__morph-options-inner">
          <h3 class="sweep__panel-title">{{ t('pages.sweep.scanOptions') }}</h3>
          <div class="sweep__morph-threshold-row">
            <span class="sweep__option-label">{{ t('pages.sweep.morphThreshold') }}</span>
            <NInputNumber
              v-model:value="morphThreshold"
              :min="0"
              :step="50"
              size="small"
              class="sweep__threshold"
            />
            <span class="sweep__hint">{{ t('pages.sweep.morphThresholdHint') }}</span>
          </div>
          <div class="sweep__morph-actions">
            <NButton
              type="primary"
              :loading="morphRunning"
              :disabled="!hasRoot"
              @click="runMorphScan"
            >
              {{ t('pages.sweep.scanStart') }}
            </NButton>
            <NButton secondary @click="showWhitelist = true">{{
              t('pages.sweep.morphWhitelist', { n: morphWhitelist.length })
            }}</NButton>
          </div>
        </div>
      </Panel>

      <Panel v-if="morphView === 'count'" class="sweep__result" padded>
        <TaskProgress
          v-if="morphRunning && morphProgress"
          :percent="morphPercent"
          :done="morphProgress.done"
          :total="morphProgress.total"
          :current="morphProgress.current"
          :label="t('pages.sweep.morphScanning')"
          :stoppable="false"
        />

        <div v-else-if="filteredMorphRows.length > 0" class="sweep__list">
          <div v-for="row in filteredMorphRows" :key="row.varPath" class="sweep__morph">
            <div class="sweep__morph-row">
              <button type="button" class="sweep__morph-main" @click="toggleMorph(row.varPath)">
                <span class="sweep__morph-title">
                  <NTag
                    v-if="row.summary.isMorphOnly"
                    size="small"
                    :bordered="false"
                    type="success"
                  >
                    {{ t('pages.sweep.morphOnly') }}
                  </NTag>
                  <span class="sweep__morph-filename">{{ row.fileName }}</span>
                </span>
                <span class="sweep__morph-path">
                  {{
                    t('pages.sweep.morphBreakdown', {
                      female: row.summary.byGender.female,
                      male: row.summary.byGender.male,
                      other: row.summary.byGender.other
                    })
                  }}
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

        <div v-else-if="!hasRoot" class="sweep__empty">
          <EmptyState
            :description="t('pages.sweep.needRoot')"
            :hint="t('pages.sweep.needRootHint')"
          >
            <template #action>
              <NButton type="primary" @click="router.push('/resources/libraryDir')">
                {{ t('pages.sweep.goLibrary') }}
              </NButton>
            </template>
          </EmptyState>
        </div>

        <div v-else class="sweep__empty-hero">
          <span class="sweep__empty-icon">
            <NIcon :size="32"><AppIcon name="leaf" /></NIcon>
          </span>
          <h2 class="sweep__empty-title">{{ t('pages.sweep.morphEmptyTitle') }}</h2>
          <p class="sweep__empty-hint">{{ t('pages.sweep.morphEmptyHint1') }}</p>
          <p class="sweep__empty-hint">{{ t('pages.sweep.morphEmptyHint2') }}</p>
        </div>
      </Panel>

      <template v-if="morphView === 'duplicate'">
        <div class="sweep__scanbar">
          <div class="sweep__scanbar-group">
            <NButton
              type="primary"
              class="sweep__scan-start"
              :loading="morphDupRunning"
              :disabled="!hasRoot"
              @click="runMorphDupScan"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="search" /></NIcon
              ></template>
              {{ t('pages.sweep.scanStart') }}
            </NButton>
            <NButton class="sweep__scan-scope" :disabled="!hasRoot" @click="showScanScope = true">
              {{ t('pages.sweep.scanScope') }}
              {{ t('pages.sweep.scopeSelectedPrefix') }}
              <span class="sweep__scope-num vt-num">{{ effectiveScanRoots.length }}</span>
              {{ t('pages.sweep.scopeSelectedSuffix') }}
            </NButton>
          </div>
          <div class="sweep__scanbar-spacer" />
          <NInput
            v-model:value="morphDupSearch"
            class="sweep__dup-search"
            clearable
            :placeholder="t('pages.sweep.morphDupSearch')"
          />
          <NSelect
            v-model:value="morphDupType"
            class="sweep__dup-filter"
            :options="morphDupTypeOptions"
          />
          <NSelect
            v-model:value="morphDupGender"
            class="sweep__dup-filter"
            :options="morphDupGenderOptions"
          />
        </div>

        <Panel class="sweep__result" padded>
          <TaskProgress
            v-if="morphDupRunning && morphDupProgress"
            :percent="morphDupPercent"
            :done="morphDupProgress.done"
            :total="morphDupProgress.total"
            :current="morphDupProgress.current"
            :label="t('pages.sweep.morphDupScanning')"
            :stoppable="false"
          />

          <div v-else-if="filteredMorphDupGroups.length > 0" class="sweep__list">
            <div v-for="group in filteredMorphDupGroups" :key="group.key" class="sweep__morph">
              <div class="sweep__morph-row">
                <button type="button" class="sweep__morph-main" @click="toggleDupGroup(group.key)">
                  <span class="sweep__morph-title">
                    <NTag
                      size="small"
                      :bordered="false"
                      :type="group.type === 'identical' ? 'default' : 'warning'"
                    >
                      {{
                        group.type === 'identical'
                          ? t('pages.sweep.morphDupIdentical')
                          : t('pages.sweep.morphDupConflict')
                      }}
                    </NTag>
                    <span class="sweep__morph-filename">{{ group.key }}</span>
                  </span>
                  <span class="sweep__morph-path">
                    {{ t('pages.sweep.morphDupGroupMeta', { n: group.occurrences.length }) }}
                  </span>
                </button>
                <div class="sweep__morph-count">
                  <div class="sweep__morph-count-num vt-num">{{ group.occurrences.length }}</div>
                  <div class="sweep__morph-count-label">{{ t('pages.sweep.morphDupCopies') }}</div>
                </div>
                <div class="sweep__morph-size vt-num">{{ formatBytes(group.totalSize) }}</div>
              </div>

              <div v-if="expandedDupGroups.includes(group.key)" class="sweep__occurrences">
                <div
                  v-for="occurrence in group.occurrences"
                  :key="`${occurrence.varPath}::${occurrence.key}`"
                  class="sweep__occ"
                >
                  <span class="sweep__occ-main">
                    <span class="sweep__occ-name">{{ occurrence.fileName }}</span>
                    <span class="sweep__occ-path">{{ occurrence.varPath }}</span>
                  </span>
                  <span class="sweep__occ-meta">
                    <NTag size="small" :bordered="false">
                      {{ t(`pages.sweep.morphDupGenders.${occurrence.gender}`) }}
                    </NTag>
                    <span class="sweep__occ-size vt-num">{{ formatBytes(occurrence.size) }}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="!hasRoot" class="sweep__empty">
            <EmptyState
              :description="t('pages.sweep.needRoot')"
              :hint="t('pages.sweep.needRootHint')"
            >
              <template #action>
                <NButton type="primary" @click="router.push('/resources/libraryDir')">
                  {{ t('pages.sweep.goLibrary') }}
                </NButton>
              </template>
            </EmptyState>
          </div>

          <div v-else class="sweep__empty-hero">
            <span class="sweep__empty-icon">
              <NIcon :size="32"><AppIcon name="leaf" /></NIcon>
            </span>
            <h2 class="sweep__empty-title">{{ t('pages.sweep.morphDupEmptyTitle') }}</h2>
            <p class="sweep__empty-hint">{{ t('pages.sweep.morphDupEmptyHint1') }}</p>
            <p class="sweep__empty-hint">{{ t('pages.sweep.morphDupEmptyHint2') }}</p>
          </div>
        </Panel>
      </template>
    </template>

    <!-- 按类型整理（K-3/K-4）：只读分析 + 方案预览；执行移动由 K-5 接入 -->
    <SplitPageLayout v-else-if="activeTab === 'classify'" :aside-width="320" class="sweep__layout">
      <template #aside>
        <Panel class="sweep__panel">
          <h3 class="sweep__panel-title">{{ t('pages.sweep.classifyOptions') }}</h3>

          <div class="sweep__option">
            <span class="sweep__option-label">{{ t('pages.sweep.classifyLayout') }}</span>
            <NRadioGroup v-model:value="classifyLayout" size="small">
              <NRadioButton value="categoryFirst">
                {{ t('pages.sweep.classifyCategoryFirst') }}
              </NRadioButton>
              <NRadioButton value="authorFirst">
                {{ t('pages.sweep.classifyAuthorFirst') }}
              </NRadioButton>
            </NRadioGroup>
          </div>

          <div class="sweep__option">
            <span class="sweep__option-label">{{ t('pages.sweep.classifyThreshold') }}</span>
            <NInputNumber
              v-model:value="classifyThreshold"
              :min="0"
              :max="1"
              :step="0.05"
              size="small"
              class="sweep__threshold"
            />
            <span class="sweep__hint">{{ t('pages.sweep.classifyThresholdHint') }}</span>
          </div>

          <NButton
            type="primary"
            block
            :loading="classifyRunning"
            :disabled="!hasRoot"
            @click="runClassifyAnalysis"
          >
            {{ t('pages.sweep.classifyAnalyze') }}
          </NButton>

          <TaskProgress
            v-if="classifyRunning"
            :percent="classifyPercent"
            :done="classifyProgress.done"
            :total="classifyProgress.total"
            :current="classifyProgress.current"
            :label="t('pages.sweep.classifyAnalyzing')"
            :stop-text="t('pages.sweep.stopScan')"
            @stop="cancelClassify"
          />

          <p class="sweep__hint">{{ t('pages.sweep.classifyNoMoveHint') }}</p>
        </Panel>
      </template>

      <template #toolbar>
        <span v-if="classifyPlan" class="sweep__count vt-num">
          {{
            t('pages.sweep.classifySummary', {
              n: classifySelectedMoves.length,
              size: formatBytes(classifySelectedBytes)
            })
          }}
        </span>
        <NButton
          size="small"
          :disabled="!classifyPlan || classifySelectedMoves.length === 0"
          @click="exportClassifyPlan"
        >
          {{ t('pages.sweep.classifyExport') }}
        </NButton>
        <NButton
          size="small"
          type="warning"
          :loading="classifyApplying"
          :disabled="!classifyPlan || classifySelectedMoves.length === 0"
          @click="runClassifyApply"
        >
          {{ t('pages.sweep.classifyExecute') }}
        </NButton>
        <NButton
          v-if="classifyLedger && classifyLedger.moves.length > 0"
          size="small"
          :loading="classifyUndoing"
          @click="confirmUndoClassify"
        >
          {{ t('pages.sweep.classifyUndo', { n: classifyLedger.moves.length }) }}
        </NButton>
      </template>

      <TaskProgress
        v-if="classifyApplying && classifyApplyProgress"
        :percent="classifyApplyPercent"
        :done="classifyApplyProgress.done"
        :total="classifyApplyProgress.total"
        :current="classifyApplyProgress.current"
        :label="t('pages.sweep.classifyMoving')"
        :stoppable="false"
      />

      <div v-if="classifyPlan && classifyPlan.moves.length > 0" class="sweep__classify">
        <div class="sweep__classify-list">
          <div
            v-for="category in classifyPlan.categories"
            :key="category.category"
            class="sweep__classify-row"
          >
            <NCheckbox
              :checked="classifyChecked.includes(category.category)"
              @update:checked="toggleClassifyCategory(category.category, $event)"
            />
            <span class="sweep__classify-name">{{ classifyCategoryLabel(category.category) }}</span>
            <span class="sweep__classify-count vt-num">{{ category.count }}</span>
            <span class="sweep__classify-size vt-num">{{ formatBytes(category.sizeBytes) }}</span>
            <span class="sweep__classify-precision">
              {{ t('pages.sweep.classifyPrecision', { n: Math.round(category.precision * 100) }) }}
            </span>
            <NButton text size="tiny" @click="toggleClassifyDetail(category.category)">
              {{ t('pages.sweep.classifyView') }}
            </NButton>
          </div>
        </div>

        <div class="sweep__classify-skip">
          <span>
            {{
              t('pages.sweep.classifySkipTitle', {
                n: classifyPlan.skipped.length,
                size: formatBytes(classifyPlan.totalKeepBytes)
              })
            }}
          </span>
          <span v-for="entry in classifySkipSummary" :key="entry.reason">
            {{ classifySkipLabel(entry.reason) }} {{ entry.count }}
          </span>
        </div>

        <div v-if="classifyDetail" class="sweep__classify-detail">
          <table class="sweep__classify-table">
            <thead>
              <tr>
                <th>{{ t('pages.sweep.classifyColFile') }}</th>
                <th>{{ t('pages.sweep.classifyColFrom') }}</th>
                <th>{{ t('pages.sweep.classifyColTo') }}</th>
                <th>{{ t('pages.sweep.classifyColReason') }}</th>
                <th>{{ t('pages.sweep.classifyColConfidence') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="move in classifyDetailMoves" :key="move.filePath">
                <td :title="move.filePath">{{ move.filePath.split(/[\\/]/).pop() }}</td>
                <td :title="move.from">{{ move.from }}</td>
                <td :title="move.to">{{ move.to }}</td>
                <td>{{ t(`pages.sweep.classifyMoveReason.${move.reason}`) }}</td>
                <td class="vt-num">{{ Math.round(move.confidence * 100) }}%</td>
              </tr>
            </tbody>
          </table>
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
        v-else-if="classifyRunning"
        :description="t('pages.sweep.classifyAnalyzing')"
        :hint="t('pages.sweep.classifyAnalyzingHint')"
      />
      <EmptyState
        v-else-if="classifyPlan"
        :description="t('pages.sweep.classifyEmpty')"
        :hint="t('pages.sweep.classifyEmptyHint')"
      />
      <EmptyState
        v-else
        :description="t('pages.sweep.classifyIdle')"
        :hint="t('pages.sweep.classifyIdleHint')"
      />
    </SplitPageLayout>

    <!-- 批量差异筛选（alignment-plan B6）：一次对比所选组并按状态筛 -->
    <Panel v-if="activeTab === 'duplicate' && groups.length > 0" class="sweep__batch">
      <BatchDiffPanel :groups="groups" />
    </Panel>

    <VarDiffModal v-model:show="showDiff" :files="diffGroup?.files ?? []" />

    <NModal
      v-model:show="showScanScope"
      preset="card"
      :title="t('pages.sweep.scopeTitle')"
      style="width: 460px"
    >
      <div class="sweep__scope-modal">
        <p class="sweep__hint">{{ t('pages.sweep.scopeHint') }}</p>
        <div class="sweep__scope-actions">
          <NButton size="small" @click="selectAllScanRoots(true)">
            {{ t('pages.sweep.selectAllShort') }}
          </NButton>
          <NButton size="small" @click="selectAllScanRoots(false)">
            {{ t('pages.sweep.selectNoneShort') }}
          </NButton>
        </div>
        <div v-if="appStore.gameRoots.length > 0" class="sweep__scope-list">
          <NCheckbox
            v-for="root in appStore.gameRoots"
            :key="root"
            :checked="selectedScanRoots.includes(root)"
            @update:checked="(on: boolean) => toggleScanRoot(root, on)"
          >
            <span class="sweep__scope-root" :title="root">{{ rootName(root) }}</span>
            <span class="sweep__scope-path">{{ root }}</span>
          </NCheckbox>
        </div>
        <p v-else class="sweep__hint">{{ t('pages.sweep.scopeEmpty') }}</p>
      </div>
      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" type="primary" @click="showScanScope = false">
            {{ t('pages.sweep.scopeApply') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 旧版本「扫描选项」：扫描范围 + 被需要来源（原版 ScanOptionsModal） -->
    <NModal
      v-model:show="showOldScanOptions"
      preset="card"
      :title="t('pages.sweep.scanOptions')"
      style="width: 600px"
    >
      <div class="sweep__old-option">
        <p class="sweep__old-option-title">{{ t('pages.sweep.oldScanRangeTitle') }}</p>
        <p class="sweep__hint">{{ t('pages.sweep.oldScanRangeHint') }}</p>
        <div class="sweep__scope-actions">
          <NButton size="small" @click="selectAllScanRoots(true)">
            {{ t('pages.sweep.selectAllShort') }}
          </NButton>
          <NButton size="small" @click="selectAllScanRoots(false)">
            {{ t('pages.sweep.selectNoneShort') }}
          </NButton>
        </div>
        <div v-if="appStore.gameRoots.length > 0" class="sweep__scope-list">
          <NCheckbox
            v-for="root in appStore.gameRoots"
            :key="root"
            :checked="selectedScanRoots.includes(root)"
            @update:checked="(on: boolean) => toggleScanRoot(root, on)"
          >
            <span class="sweep__scope-root" :title="root">{{ rootName(root) }}</span>
            <span class="sweep__scope-path">{{ root }}</span>
          </NCheckbox>
        </div>
        <p v-else class="sweep__hint">{{ t('pages.sweep.scopeEmpty') }}</p>
      </div>

      <div class="sweep__old-option">
        <p class="sweep__old-option-title">{{ t('pages.sweep.oldSourceRangeTitle') }}</p>
        <p class="sweep__hint">{{ t('pages.sweep.oldSourceRangeHint') }}</p>
        <div class="sweep__scope-actions">
          <NButton size="small" @click="selectAllOldSourceRoots(true)">
            {{ t('pages.sweep.selectAllShort') }}
          </NButton>
          <NButton size="small" @click="selectAllOldSourceRoots(false)">
            {{ t('pages.sweep.selectNoneShort') }}
          </NButton>
        </div>
        <div v-if="appStore.gameRoots.length > 0" class="sweep__scope-list">
          <NCheckbox
            v-for="root in appStore.gameRoots"
            :key="root"
            :checked="oldSourceRoots.includes(root)"
            @update:checked="(on: boolean) => toggleOldSourceRoot(root, on)"
          >
            <span class="sweep__scope-root" :title="root">{{ rootName(root) }}</span>
            <span class="sweep__scope-path">{{ root }}</span>
          </NCheckbox>
        </div>
        <p v-else class="sweep__hint">{{ t('pages.sweep.scopeEmpty') }}</p>
      </div>

      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" type="primary" @click="showOldScanOptions = false">
            {{ t('pages.sweep.oldRulesClose') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 旧版本「选择规则」：一键选择时排除的目录 -->
    <NModal
      v-model:show="showOldRules"
      preset="card"
      :title="t('pages.sweep.selectRules')"
      style="width: 600px"
    >
      <div class="sweep__old-rules">
        <p class="sweep__old-option-title">{{ t('pages.sweep.oldRulesTitle') }}</p>
        <p v-if="oldExcludeDirs.length === 0" class="sweep__hint">
          {{ t('pages.sweep.oldRulesEmpty') }}
        </p>
        <div v-else class="sweep__old-rules-list">
          <div v-for="(dir, index) in oldExcludeDirs" :key="dir" class="sweep__old-rules-row">
            <span class="sweep__old-rules-path" :title="dir">{{ dir }}</span>
            <NButton size="small" @click="removeOldExcludeDir(index)">
              {{ t('pages.sweep.oldRulesRemove') }}
            </NButton>
          </div>
        </div>
        <NButton size="small" @click="addOldExcludeDir">
          + {{ t('pages.sweep.oldRulesAdd') }}
        </NButton>
      </div>
      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" type="primary" @click="pickOldOneAndCloseRules">
            {{ t('pages.sweep.oldPickOne') }}
          </NButton>
          <NButton size="small" @click="showOldRules = false">
            {{ t('pages.sweep.oldRulesClose') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 旧版本「移动」：把准备删除的包移到另一个库根 -->
    <NModal
      v-model:show="showOldMove"
      preset="card"
      :title="t('pages.sweep.oldMove')"
      style="width: 460px"
    >
      <p class="sweep__hint">{{ t('pages.sweep.oldMoveHint') }}</p>
      <NSelect
        v-model:value="oldMoveTarget"
        :options="appStore.gameRoots.map((root) => ({ label: root, value: root }))"
        :placeholder="t('pages.sweep.oldMoveTarget')"
      />
      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" @click="showOldMove = false">{{ t('common.cancel') }}</NButton>
          <NButton
            size="small"
            type="primary"
            :loading="oldMoving"
            :disabled="!oldMoveTarget"
            @click="confirmOldMove"
          >
            {{ t('common.confirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 不被需要的包：搜索 / 删除 / 移走 / 详情 -->
    <NModal
      v-model:show="showUnusedSearch"
      preset="card"
      :title="t('pages.sweep.unusedSearchTitle')"
      style="width: 400px"
    >
      <NInput
        v-model:value="unusedSearchDraft"
        :placeholder="t('pages.sweep.unusedSearchPlaceholder')"
        clearable
        @keyup.enter="applyUnusedSearch"
      />
      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" @click="showUnusedSearch = false">
            {{ t('common.cancel') }}
          </NButton>
          <NButton size="small" type="primary" @click="applyUnusedSearch">
            {{ t('pages.sweep.unusedSearch') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <NModal
      v-model:show="showUnusedDelete"
      preset="card"
      :title="t('pages.sweep.unusedDeleteTitle')"
      style="width: 500px"
      :mask-closable="false"
    >
      <NAlert
        v-if="unusedSelected.length === unused.length && !unusedHasFilter"
        type="error"
        :bordered="false"
        :title="t('pages.sweep.unusedDeleteWarningTitle')"
        class="sweep__unused-delete-warning"
      >
        {{ t('pages.sweep.unusedDeleteWarning') }}
      </NAlert>
      <p class="sweep__hint">
        {{ t('pages.sweep.unusedDeleteConfirm', { n: unusedSelected.length }) }}
      </p>
      <p class="sweep__hint">
        {{ t('pages.sweep.unusedSelectedCount', { n: unusedSelected.length }) }} ·
        {{ formatBytes(unusedSelectedBytes) }}
      </p>
      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" :disabled="unusedDeleting" @click="showUnusedDelete = false">
            {{ t('common.cancel') }}
          </NButton>
          <NButton
            size="small"
            type="primary"
            :loading="unusedDeleting"
            @click="confirmUnusedDelete"
          >
            {{ t('pages.sweep.unusedDeleteConfirmAction') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <NModal
      v-model:show="showUnusedMove"
      preset="card"
      :title="t('pages.sweep.unusedMoveTitle')"
      style="width: 460px"
    >
      <p class="sweep__hint">{{ t('pages.sweep.unusedMoveHint') }}</p>
      <NSelect
        v-model:value="unusedMoveTarget"
        :options="appStore.gameRoots.map((root) => ({ label: root, value: root }))"
        :placeholder="t('pages.sweep.unusedMoveTarget')"
      />
      <template #footer>
        <div class="sweep__tolerance-footer">
          <NButton size="small" @click="showUnusedMove = false">
            {{ t('common.cancel') }}
          </NButton>
          <NButton
            size="small"
            type="primary"
            :loading="unusedMoving"
            :disabled="!unusedMoveTarget"
            @click="confirmUnusedMove"
          >
            {{ t('pages.sweep.unusedMoveConfirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <VarDetailDrawer
      v-model:show="dupDrawerOpen"
      :row="dupDrawerRow"
      :collections="[]"
      :category-list="dupDrawerRow?.categoryList ?? []"
      :owned-packages="dupDrawerOwned"
      :dependencies="dupDrawerDeps"
      :deps-loading="dupDrawerDepsLoading"
      :dependents="dupDrawerDependents"
      :required-by-presets="dupDrawerRow?.requiredBy ?? 0"
      :thumbnail="dupDrawerThumb"
      @delete="deleteFromDupDrawer"
      @rescan="startScan()"
      @update:show="(value: boolean) => (dupDrawerOpen = value)"
    />

    <VarDetailDrawer
      v-model:show="unusedDrawerOpen"
      :row="unusedDrawerRow"
      :collections="[]"
      :category-list="unusedDrawerRow?.categoryList ?? []"
      :owned-packages="unusedDrawerOwned"
      :dependencies="unusedDrawerDeps"
      :deps-loading="unusedDrawerDepsLoading"
      :dependents="unusedDrawerDependents"
      :required-by-presets="unusedDrawerRow?.requiredBy ?? 0"
      :thumbnail="unusedDrawerThumb"
      @delete="deleteFromUnusedDrawer"
      @rescan="rescanFromUnusedDrawer"
      @add-to-collection="onUnusedAddToCollection"
      @update:show="(value: boolean) => (unusedDrawerOpen = value)"
    />

    <NModal
      v-model:show="showWhitelist"
      preset="card"
      :title="t('pages.sweep.whitelistTitle')"
      style="width: 460px"
    >
      <div class="sweep__rules">
        <p class="sweep__hint">{{ t('pages.sweep.whitelistHint') }}</p>
        <div class="sweep__whitelist-add">
          <NInput
            v-model:value="whitelistInput"
            :placeholder="t('pages.sweep.whitelistPlaceholder')"
            @keyup.enter="addWhitelistEntry"
          />
          <NButton size="small" type="primary" @click="addWhitelistEntry">
            {{ t('pages.sweep.whitelistAdd') }}
          </NButton>
        </div>
        <div v-if="morphWhitelist.length > 0" class="sweep__whitelist-list">
          <div v-for="entry in morphWhitelist" :key="entry" class="sweep__whitelist-row">
            <span class="sweep__whitelist-name" :title="entry">{{ entry }}</span>
            <NButton size="tiny" secondary @click="removeWhitelistEntry(entry)">
              {{ t('common.delete') }}
            </NButton>
          </div>
        </div>
        <p v-else class="sweep__hint">{{ t('pages.sweep.whitelistEmpty') }}</p>
      </div>
    </NModal>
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
  font-weight: 400;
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
  font-weight: 400;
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
  font-weight: 400;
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
  background: var(--vt-bg-modal);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-md);
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
}

.sweep__occ:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

.sweep__occ:hover {
  background: var(--vt-bg-hover);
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

.sweep__threshold {
  width: 96px;
}

.sweep__classify {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-width: 0;
}

.sweep__classify-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.sweep__classify-row {
  display: grid;
  grid-template-columns: 24px minmax(120px, 1fr) 72px 100px 120px 56px;
  gap: var(--vt-space-3);
  align-items: center;
  padding: var(--vt-space-2) var(--vt-space-3);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.sweep__classify-name {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__classify-count,
.sweep__classify-size,
.sweep__classify-precision {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-align: right;
}

.sweep__classify-skip {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  padding: var(--vt-space-2) var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-card);
  border-radius: var(--vt-radius-sm);
}

.sweep__classify-detail {
  max-height: 380px;
  overflow: auto;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.sweep__classify-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--vt-font-size-sm);
}

.sweep__classify-table th,
.sweep__classify-table td {
  max-width: 260px;
  padding: 6px 10px;
  overflow: hidden;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__classify-table th {
  position: sticky;
  top: 0;
  font-weight: 500;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-panel);
}

/* ── 原版清理页版面（U23） ── */
.sweep__scanbar {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
}

.sweep__scanbar-group {
  display: inline-flex;
  align-items: center;
}

/* 开始扫描 + 扫描范围连体（原版 107 + 186） */
.sweep__scan-start {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.sweep__scan-scope {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.sweep__scanbar-spacer {
  flex: 1;
}

.sweep__scope-num {
  color: var(--vt-primary-text);
}

.sweep__scope-inline {
  margin-left: var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

/* 筛选卡 60 高 */
.sweep__filter {
  flex: none;
}

.sweep__filter-inner {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 12px 16px;
}

.sweep__filter-label {
  font-size: var(--vt-font-size-md);
}

.sweep__filter-select {
  width: 160px;
}

.sweep__filter-spacer {
  flex: 1;
}

/* 结果卡 501 高 */
.sweep__result {
  flex: 1;
  min-height: 501px;
}

.sweep__empty {
  display: grid;
  flex: 1;
  place-items: center;
}

/* 原版大空态：居中图标 + 24px 标题 + 两行说明 */
.sweep__empty-hero {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: center;
  padding: 120px 24px;
  text-align: center;
}

.sweep__empty-hero--compact {
  padding: 160px 24px;
}

.sweep__empty-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.45;
}

.sweep__empty-title {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
}

.sweep__empty-hint {
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.sweep__summary-bar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
}

/* 旧版本两栏：左结果 / 右准备删除 */
.sweep__old-cols {
  display: flex;
  flex: 1;
  gap: 16px;
  min-height: 0;
}

.sweep__old-left {
  flex: 1;
  min-width: 0;
}

.sweep__old-right {
  flex: none;
  width: 380px;
}

.sweep__old-head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}

.sweep__old-title {
  font-size: 16px;
}

.sweep__old-head-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.sweep__old-actions {
  display: flex;
  gap: var(--vt-space-2);
  padding: 0 16px 12px;
}

.sweep__old-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: 0 16px 16px;
  overflow: auto;
}

.sweep__old-info {
  flex: none;
}

/* 旧版本分组分页条：贴底右对齐，与「不被需要」标签一致 */
.sweep__old-pager {
  display: flex;
  flex: none;
  justify-content: flex-end;
  padding-top: 4px;
}

/* 原版 ListView：每个包一张内嵌卡，83×83 缩略图 + 名称/全选/反选 + 版本行 */
.sweep__old-group {
  flex: none;
}

.sweep__old-group-head {
  display: flex;
  gap: var(--vt-space-4);
  align-items: flex-start;
  padding: var(--vt-space-4);
}

.sweep__old-thumb {
  flex: none;
  width: 83px;
  height: 83px;
  object-fit: cover;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.sweep__old-thumb--empty {
  display: grid;
  place-items: center;
  color: var(--vt-text-tertiary);
}

.sweep__old-group-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-2);
  min-width: 0;
}

.sweep__old-group-title-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  min-width: 0;
}

.sweep__old-group-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 16px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__old-group-actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
}

.sweep__old-rows {
  display: flex;
  flex-direction: column;
}

.sweep__old-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
  padding: 6px 0;
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__old-row:last-child {
  border-bottom: none;
}

.sweep__old-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__old-prepared {
  display: flex;
  flex-direction: column;
}

.sweep__old-prepared-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
  padding: 6px 0;
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__old-prepared-row:last-child {
  border-bottom: none;
}

.sweep__old-prepared-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 旧版本扫描选项 / 选择规则弹窗 */
.sweep__old-option {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  padding-bottom: var(--vt-space-4);
  margin-bottom: var(--vt-space-4);
  border-bottom: 1px dashed var(--vt-divider);
}

.sweep__old-option:last-child {
  padding-bottom: 0;
  margin-bottom: 0;
  border-bottom: none;
}

.sweep__old-option-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.sweep__old-rules {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.sweep__old-rules-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.sweep__old-rules-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
  padding: 6px var(--vt-space-3);
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__old-rules-row:last-child {
  border-bottom: none;
}

.sweep__old-rules-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 不被需要的包：扫描选项卡 + 结果列表（原版 ListView） */
.sweep__unused-tab {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-height: 0;
  overflow: auto;
}

.sweep__unused-options {
  flex: none;
}

.sweep__unused-results {
  display: flex;
  flex: none;
  flex-direction: column;
}

.sweep__unused-head {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-3) var(--vt-space-4);
}

.sweep__unused-head-left {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
}

.sweep__unused-title {
  font-size: 16px;
  font-weight: 600;
}

.sweep__unused-select-actions,
.sweep__unused-head-actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
}

.sweep__unused-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 0 var(--vt-space-4) var(--vt-space-3);
}

.sweep__unused-category {
  width: 160px;
}

.sweep__unused-folder {
  width: 240px;
}

.sweep__unused-summary {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  padding: 0 var(--vt-space-4) var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.sweep__unused-summary :deep(.n-pagination) {
  margin-left: auto;
}

.sweep__unused-list {
  display: flex;
  flex-direction: column;
  padding: 0 var(--vt-space-4) var(--vt-space-4);
}

.sweep__unused-page-select {
  padding: 6px 0;
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__unused-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
  padding: 8px 0;
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__unused-row:last-child {
  border-bottom: none;
}

.sweep__unused-thumb {
  flex: none;
  width: 60px;
  height: 60px;
  object-fit: cover;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.sweep__unused-thumb--empty {
  display: grid;
  place-items: center;
  color: var(--vt-text-tertiary);
}

.sweep__unused-row-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.sweep__unused-row-title {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
}

.sweep__unused-category-tag {
  flex: none;
  font-weight: 600;
  border-radius: 2px;
}

.sweep__unused-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__unused-row-path {
  overflow: hidden;
  font-size: 12px;
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__unused-pagination {
  display: flex;
  justify-content: center;
  padding: 0 var(--vt-space-4) var(--vt-space-4);
}

.sweep__unused-empty {
  padding: 24px 0;
}

.sweep__unused-delete-warning {
  margin-bottom: var(--vt-space-3);
}

.sweep__step {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  padding: var(--vt-space-3) 0;
  border-bottom: 1px dashed var(--vt-divider);
}

.sweep__step-title {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin: 0;
  font-size: var(--vt-font-size-md);
}

.sweep__step-num {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  font-size: 11px;
  color: #fff;
  background: var(--vt-primary);
  border-radius: 2px;
}

.sweep__step-meta {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.sweep__step-box {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  padding: 12px 16px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.sweep__step-box-head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.sweep__step-box-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.sweep__step-actions {
  display: flex;
  gap: var(--vt-space-2);
  padding-top: var(--vt-space-3);
}

/* 变形：双视图分段 + 选项卡 */
.sweep__morph-tabs {
  display: flex;
  flex: none;
  overflow: hidden;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.sweep__morph-tab {
  flex: 1;
  height: 34px;
  font: inherit;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  cursor: pointer;
  background: transparent;
  border: none;
  border-left: 1px solid var(--vt-border);
}

.sweep__morph-tab:first-child {
  border-left: none;
}

.sweep__morph-tab--active {
  color: var(--vt-text-primary);
  background: var(--vt-bg-card);
}

.sweep__morph-options {
  flex: none;
}

.sweep__morph-options-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: 12px 16px;
}

.sweep__morph-threshold-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.sweep__morph-actions {
  display: flex;
  gap: var(--vt-space-2);
}

/* 容差 / 规则弹窗 */
.sweep__tolerance {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.sweep__tolerance-label {
  font-size: var(--vt-font-size-md);
}

.sweep__tolerance-input {
  width: 96px;
}

.sweep__tolerance-unit {
  color: var(--vt-text-secondary);
}

.sweep__tolerance-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

.sweep__rules {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

/* 扫描范围 / 白名单弹窗 */
.sweep__scope-modal {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.sweep__scope-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.sweep__scope-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  max-height: 300px;
  overflow: auto;
}

.sweep__scope-root {
  font-weight: 500;
}

.sweep__scope-path {
  margin-left: 8px;
  overflow: hidden;
  font-size: 12px;
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__whitelist-add {
  display: flex;
  gap: var(--vt-space-2);
}

.sweep__whitelist-list {
  display: flex;
  flex-direction: column;
  max-height: 260px;
  overflow: auto;
}

.sweep__whitelist-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  border-bottom: 1px solid var(--vt-divider);
}

.sweep__whitelist-row:last-child {
  border-bottom: 0;
}

.sweep__whitelist-name {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sweep__dup-search {
  width: 208px;
}

.sweep__dup-filter {
  width: 160px;
}
</style>
