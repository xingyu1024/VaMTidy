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
  NList,
  NListItem,
  NModal,
  NPagination,
  NSelect,
  NTag,
  useDialog,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import GameManageModal from '../../components/game/GameManageModal.vue'
import DownloadListModal from '../../components/common/DownloadListModal.vue'
import DepsMissingPopover from '../../components/preset/DepsMissingPopover.vue'
import PresetDetailDrawer from '../../components/preset/PresetDetailDrawer.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { mapConcurrent } from '../../utils/concurrency'
import {
  queryPackages,
  queryPresets,
  replacePresets,
  syncGameDirectories
} from '../../db/repositories'
import {
  EXTRA_PRESET_DIRS,
  PRESET_CATEGORIES,
  PRESET_SCAN_DIRS,
  findMissingDependencies,
  matchDependencyFiles,
  minimalScanRoots,
  presetCategoryFromPath,
  type PresetCategory
} from '../../utils/preset-dependencies'
import type { DepParseResult, DependencyScanMode, DependencySession } from '@vamtidy/contracts'
import { formatBytes, formatDate } from '../../utils/format'
import { LruCache } from '../../utils/lru-cache'
import { joinRoot } from '../../utils/path'

/**
 * 我的游戏预设（原版 preset）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：
 * - 标题行：左 32px 主色下划标题，右侧为库根下拉 +「管理」+ 灰色路径
 *   （与开始页同一套 `header-section`）；
 * - 操作条卡片 106px：第一行搜索胶囊 + 按目录筛选 + 仅看缺失依赖；
 *   第二行「全选 / 反选 / 导出 / 删除」按钮组；
 * - 主体左右分栏：左 200px 预设类型侧栏（全部 + 9 类，各带计数），
 *   右列「信息卡片 / 创建时间 / 已选择 N」工具行 + 卡片网格 + 60/页分页。
 *
 * 类型划分按原版 `presetScanList` 的扫描目录（见 utils/preset-dependencies）。
 * 原版整页为会员功能，本仓本地全量开放（D-03），不出现赞助入口。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

interface PresetRow {
  id: string
  name: string
  category: PresetCategory
  mtime: number
  size: number
  missingDeps: number
  /** O-10：缺失包名清单（最多保留 200 个，超出只计数不展示）。 */
  missingList?: string[]
  depMode?: DependencyScanMode
  depError?: string
  /** 包内声明的依赖包名（抽屉「依赖列表」与补全依赖用）。 */
  dependencies?: string[]
  /** 依赖数量（原版排序字段之一）。 */
  depsCount?: number
  /** 同名 `.jpg` 的 JPEG data URL；`undefined` 表示还没加载。 */
  thumbnail?: string
}

const props = withDefaults(defineProps<{ mode?: 'page' | 'select' }>(), { mode: 'page' })
const emit = defineEmits<{ cancel: []; confirm: [paths: string[]] }>()
/** `select` 供 Var 页「从预设选择」弹窗复用，隐藏页面标题与扫描控件。 */
const isSelect = computed(() => props.mode === 'select')

const rows = ref<PresetRow[]>([])
/** O-10：每行最多保留多少缺失包名（再多用户也不会逐个读，只显示总数）。 */
const MAX_MISSING_ROWS = 200
const selectedIds = ref<string[]>([])
const keyword = ref('')
const dirFilter = ref<'all' | PresetCategory>('all')
const onlyMissing = ref(false)
const scanning = ref(false)
/** 导出/删除进行中（按钮 loading）；同时只允许一个。 */
const busy = ref<'export' | 'delete' | null>(null)
/** 导出时把预设引用的库内 VAR 一并复制到 `presets-export/dependencies/` */
const exportWithDependencies = ref(false)
const scanned = ref(false)
const view = ref<'card' | 'image' | 'table'>('card')
/** 预设详情抽屉（原版每页都有详情入口）。 */
const detailOpen = ref(false)
const detailRow = ref<PresetRow | null>(null)
/** 补全依赖：复用下载清单弹窗（方式/路径/I AGREE 在弹窗里选）。 */
const fillDepsOpen = ref(false)
const fillDepsRow = ref<PresetRow | null>(null)
const fillDepsInstalled = ref<Set<string>>(new Set())

function openDetail(row: PresetRow): void {
  detailRow.value = row
  detailOpen.value = true
}

function deleteFromDetail(id: string): void {
  selectedIds.value = [id]
  detailOpen.value = false
  deleteSelected()
}

async function fillDepsFromDetail(id: string): Promise<void> {
  const row = rows.value.find((item) => item.id === id)
  const root = appStore.activeGameRoot
  if (!row || !root) return
  try {
    fillDepsInstalled.value = new Set(
      (await queryPackages(root, { requiredBy: false, sorted: false })).map((record) =>
        record.fileName.toLowerCase()
      )
    )
    fillDepsRow.value = row
    fillDepsOpen.value = true
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}
const sortDesc = ref(true)
/** 左栏折叠（原版 `sidebar-toggle-btn`：展开 200 → 收起 52 图标栏）。 */
const sidebarCollapsed = ref(false)

/** O-10：完整缺失清单弹窗（浮层里放不下时点「查看全部」）。 */
const missingDialogRow = ref<PresetRow | null>(null)

function openMissingDialog(row: PresetRow): void {
  missingDialogRow.value = row
}

async function copyMissing(): Promise<void> {
  const row = missingDialogRow.value
  if (!row) return
  try {
    await navigator.clipboard.writeText(row.missingList?.join('\n') ?? '')
    message.success(t('pages.preset.missingCopied', { n: row.missingList?.length ?? 0 }))
  } catch {
    message.error(t('pages.preset.missingCopyFailed'))
  }
}

const CATEGORY_LABEL_KEY: Record<PresetCategory, string> = {
  appearance: 'catAppearance',
  clothing: 'catClothing',
  hair: 'catHair',
  pose: 'catPose',
  morphs: 'catMorphs',
  skin: 'catSkin',
  general: 'catGeneral',
  plugin: 'catPlugins',
  scenePlugin: 'catScenePlugins',
  scene: 'catScene'
}

/**
 * 卡片类型标签配色（原版实测 `presetCategoryColor`）：
 * 外观 #E91E63 / 服装 #7D74FF / 皮肤 #F4A460 / 场景 #FF5722 / 人物插件 #00922C。
 * 未取证的分类沿用主色以外的中性灰，避免臆造色值。
 */
const CATEGORY_COLORS: Record<PresetCategory, string> = {
  appearance: '#E91E63',
  clothing: '#7D74FF',
  hair: '#006AFF',
  pose: '#3B84B1',
  morphs: '#828282',
  skin: '#F4A460',
  general: '#828282',
  plugin: '#00922C',
  scenePlugin: '#00922C',
  scene: '#FF5722'
}

function categoryColor(category: PresetCategory): string {
  return CATEGORY_COLORS[category] ?? '#828282'
}

function categoryLabel(category: PresetCategory): string {
  return t(`pages.preset.${CATEGORY_LABEL_KEY[category]}`)
}

/** 左栏：全部 + 9 类（原版 11 项：多出「全部」与「场景插件」之外的场景分类）。 */
/** 侧栏图标：全部=网格，其余按语义取自制图标（原版为 Ionicons，本仓自绘同义图形）。 */
const CATEGORY_ICON: Record<PresetCategory, string> = {
  appearance: 'person',
  clothing: 'shirt',
  hair: 'hair',
  pose: 'pose',
  morphs: 'morph',
  skin: 'skin',
  general: 'cube',
  plugin: 'plugin',
  scenePlugin: 'plugin',
  scene: 'scene'
}

const categories = computed(() => [
  {
    key: 'all' as const,
    label: t('pages.preset.typeAll'),
    count: rows.value.length,
    icon: 'grid'
  },
  ...PRESET_CATEGORIES.map((category) => ({
    key: category,
    label: categoryLabel(category),
    count: rows.value.filter((row) => row.category === category).length,
    icon: CATEGORY_ICON[category]
  }))
])

/** 排序：原版头卡下拉（创建时间 / 依赖数量 / 名称）。 */
const sortKey = ref<'mtime' | 'deps' | 'name'>('mtime')
const sortOptions = computed(() => [
  { label: t('pages.preset.sortCreated'), value: 'mtime' },
  { label: t('pages.preset.sortDependencies'), value: 'deps' },
  { label: t('pages.preset.sortName'), value: 'name' }
])
/** 卡片 `···` 菜单（原版：查看详情 / 删除）。 */
const cardMenuOptions = computed(() => [
  { label: t('pages.preset.menuDetail'), key: 'detail' },
  { label: t('pages.preset.menuDelete'), key: 'delete' }
])

function onCardMenu(key: string, row: PresetRow): void {
  if (key === 'detail') openDetail(row)
  else if (key === 'delete') {
    selectedIds.value = [row.id]
    deleteSelected()
  }
}

/** 清除筛选（原版 `清除筛选`）：搜索 / 类型 / 扫描目录 / 仅看缺失。 */
function clearFilters(): void {
  keyword.value = ''
  dirFilter.value = 'all'
  dirPaths.value = new Set()
  onlyMissing.value = false
}

/** 原版黄色提示：数据库里的条数与磁盘实际条数不一致时提醒需要更新。 */
const pendingUpdate = computed(() => {
  const local = rows.value.length
  const db = appStore.databasePackageCount ?? local
  return local !== db ? { db, local } : null
})

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const list = rows.value.filter((row) => {
    if (dirFilter.value !== 'all' && row.category !== dirFilter.value) return false
    if (dirPaths.value.size > 0 && !matchesAnyScanDir(row.id)) return false
    if (onlyMissing.value && row.missingDeps === 0) return false
    if (q && !row.name.toLowerCase().includes(q)) return false
    return true
  })
  const dir = sortDesc.value ? -1 : 1
  return [...list].sort((a, b) => {
    if (sortKey.value === 'name') return a.name.localeCompare(b.name, 'zh-CN') * dir
    if (sortKey.value === 'deps') return ((a.depsCount ?? 0) - (b.depsCount ?? 0)) * dir
    return (a.mtime - b.mtime) * dir
  })
})

// ── 「按目录筛选」（D-39 遗留：原版按物理扫描目录多选） ──────────────
/** 所有可筛选的扫描目录（相对库根，正斜杠）——类型目录 + 旧版补充目录。 */
const scanDirs = computed(() => {
  const out = new Set<string>()
  for (const list of Object.values(PRESET_SCAN_DIRS)) for (const dir of list) out.add(dir)
  for (const dir of EXTRA_PRESET_DIRS) out.add(dir)
  return [...out].sort((a, b) => a.localeCompare(b))
})
const dirPaths = ref<Set<string>>(new Set())
const showDirFilter = ref(false)
/** 每个扫描目录命中的预设条数（弹窗展示用）。 */
const scanDirCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const row of rows.value) {
    const normalized = row.id.replace(/\\/g, '/').toLowerCase()
    for (const dir of scanDirs.value) {
      if (normalized.includes(`/${dir.toLowerCase()}/`)) {
        counts.set(dir, (counts.get(dir) ?? 0) + 1)
      }
    }
  }
  return counts
})

/** 行是否落在任一已选扫描目录下（空集合 = 不筛选）。 */
function matchesAnyScanDir(filePath: string): boolean {
  const normalized = `/${filePath.replace(/\\/g, '/').toLowerCase()}`
  for (const dir of dirPaths.value) {
    if (normalized.includes(`/${dir.toLowerCase()}/`)) return true
  }
  return false
}

function toggleDirPath(dir: string): void {
  const next = new Set(dirPaths.value)
  if (next.has(dir)) next.delete(dir)
  else next.add(dir)
  dirPaths.value = next
  page.value = 1
}

function clearDirPaths(): void {
  dirPaths.value = new Set()
  page.value = 1
}

// 原版底部分页：60/页（另有 120/240 可选）
const page = ref(1)
const pageSize = ref(60)

const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize.value)))
const pageJump = ref<number | null>(1)

function jumpToPage(value: number | null): void {
  if (!value || !Number.isFinite(value)) return
  page.value = Math.min(Math.max(1, Math.round(value)), pageCount.value)
}

watch([page, pageCount], () => {
  pageJump.value = page.value
})
const paged = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch([keyword, dirFilter, dirPaths, onlyMissing, rows, sortDesc], () => {
  page.value = 1
})

/**
 * 缩略图按当前页懒加载（原版同样在卡片初始化时拉 base64）。
 * 键带上 mtime：文件没变时重扫/切页不重复走 IPC；文件变了自然失效。
 *
 * 缓存是**定长 LRU**（性能计划 P3）：原先的 `Map` 只增不减，翻遍大库后
 * 所有 base64 常驻渲染进程。容量 6 页（120），与 VarFilePage / ClothingPage
 * 同口径；被淘汰的行重扫时会重新拉一次，代价可接受。
 */
const THUMB_CAPACITY = 120
const thumbnailCache = new LruCache<string, string>(THUMB_CAPACITY)
const thumbnailLoading = new Set<string>()

function thumbnailKey(id: string, mtime: number): string {
  return `${id}|${mtime}`
}

function cachedThumbnail(id: string, mtime: number): string | undefined {
  return thumbnailCache.get(thumbnailKey(id, mtime))
}

/** 重扫可能替换行对象；把结果同步给当前同一预设，避免旧请求写进已丢弃的行。 */
function applyThumbnail(row: PresetRow, value: string): void {
  row.thumbnail = value
  const current = rows.value.find(
    (candidate) => candidate.id === row.id && candidate.mtime === row.mtime
  )
  if (current) current.thumbnail = value
}

async function loadThumbnailsFor(target: PresetRow[]): Promise<void> {
  const pending = target.filter(
    (row) => row.thumbnail === undefined && !thumbnailLoading.has(thumbnailKey(row.id, row.mtime))
  )
  if (pending.length === 0) return
  for (const row of pending) thumbnailLoading.add(thumbnailKey(row.id, row.mtime))
  await mapConcurrent(pending, 4, async (row) => {
    const key = thumbnailKey(row.id, row.mtime)
    try {
      const data = await api.preset.thumbnailBase64(row.id)
      const value = typeof data === 'string' ? data : ''
      thumbnailCache.set(key, value)
      applyThumbnail(row, value)
    } catch {
      // 单张失败不阻塞其它卡片；下次重扫仍会重试。
      applyThumbnail(row, '')
    } finally {
      thumbnailLoading.delete(key)
    }
  })
}

async function loadPageThumbnails(): Promise<void> {
  if (view.value !== 'card') return
  await loadThumbnailsFor(paged.value)
}

watch([paged, view], () => void loadPageThumbnails(), { immediate: true })

const columns = computed<DataTableColumns<PresetRow>>(() => [
  { type: 'selection' },
  { title: t('pages.preset.colName'), key: 'name', ellipsis: { tooltip: true } },
  {
    title: t('pages.preset.typeLabel'),
    key: 'category',
    width: 120,
    render: (row) => categoryLabel(row.category)
  },
  {
    title: t('pages.preset.colDeps'),
    key: 'missingDeps',
    width: 120,
    render: (row) => {
      if (row.depError) {
        return h(
          NTag,
          { size: 'small', type: 'error', bordered: false },
          {
            default: () => t('pages.preset.depsError'),
            title: () => row.depError
          }
        )
      }
      if (row.depMode === 'off') {
        return h(
          NTag,
          { size: 'small', bordered: false },
          { default: () => t('pages.preset.depsOff') }
        )
      }
      return row.missingDeps > 0
        ? h(DepsMissingPopover, {
            missing: row.missingList ?? [],
            total: row.missingDeps,
            onViewAll: () => openMissingDialog(row)
          })
        : h(
            NTag,
            { size: 'small', type: 'success', bordered: false },
            { default: () => t('pages.preset.depsOk') }
          )
    }
  },
  {
    title: t('pages.preset.colSize'),
    key: 'size',
    width: 100,
    render: (row) => formatBytes(row.size)
  }
])

async function filesUnder(dir: string, extensions: string[]): Promise<string[]> {
  const exists = (await api.fs.exists(dir)) as boolean
  if (!exists) return []
  return (await api.fs.getAllFiles(dir, extensions)) as string[]
}

/** 按原版 presetScanList 的目录逐个收集（缺目录时静默跳过）。 */
async function collectPresetFiles(root: string): Promise<string[]> {
  const dirs = [
    ...PRESET_CATEGORIES.flatMap((category) => PRESET_SCAN_DIRS[category]),
    ...EXTRA_PRESET_DIRS
  ]
  // 性能计划 S6：13 个扫描目录里有 8 个同在 Custom/Atom/Person 下，
  // 逐个 getAllFiles 会把同一棵大树走 8 遍。收敛到共同祖先只走 1 遍，
  // 分类仍由 presetCategoryFromPath 按完整路径判定，语义不变。
  const roots = minimalScanRoots(dirs)
  const groups = await Promise.all(
    roots.map((relative) => filesUnder(joinRoot(root, relative), ['.vap', '.json']))
  )
  return [...new Set(groups.flat())]
}

async function rescan(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  scanning.value = true
  rows.value = []
  selectedIds.value = []
  let session: DependencySession | null = null
  try {
    const [presetFiles, installedVarFiles] = await Promise.all([
      collectPresetFiles(root),
      filesUnder(joinRoot(root, 'AddonPackages'), ['.var'])
    ])
    const details = await mapConcurrent(presetFiles, 3, async (file) => ({
      file,
      size: (await api.fs.filesize(file)) as number,
      mtime: (await api.fs.mtime(file)) as number
    }))
    const begun = (await api.capsule.presetDepsBegin(presetFiles)) as DependencySession
    session = begun
    const sessionId = begun.sessionId
    const parsed = new Map<string, DepParseResult>()
    const errors = new Map<string, string>()
    await mapConcurrent(presetFiles, 3, async (file) => {
      try {
        const result = (await api.capsule.presetDepsGet(sessionId, file)) as DepParseResult
        parsed.set(file, result)
      } catch (error) {
        errors.set(file, error instanceof Error ? error.message : String(error))
      }
    })

    if (appStore.activeGameRoot !== root) return
    rows.value = details.map(({ file, size, mtime }) => {
      const result = parsed.get(file)
      const missing = result ? findMissingDependencies(result.dependencies, installedVarFiles) : []
      return {
        id: file,
        name:
          file
            .replace(/\\/g, '/')
            .split('/')
            .pop()
            ?.replace(/\.(vap|json)$/i, '') ?? file,
        category: presetCategoryFromPath(file),
        mtime,
        size,
        missingDeps: missing.length,
        missingList: missing.slice(0, MAX_MISSING_ROWS),
        depMode: result?.mode,
        depError: errors.get(file),
        dependencies: result?.dependencies ?? [],
        depsCount: result?.dependencies.length ?? 0,
        thumbnail: cachedThumbnail(file, mtime)
      }
    })
    scanned.value = true
    // 落 PresetDatabase（与 1.2.2 同库同表）：下次进页面先读索引，
    // 依赖清单已存则离线可算缺口，不必重新解析每个 .vap / .json。
    await replacePresets(
      root,
      rows.value.map((row) => ({
        filepath: row.id,
        filename: row.name,
        gameId: root,
        type: row.category,
        ext: row.id.toLowerCase().endsWith('.vap') ? 'vap' : 'json',
        // 原版 basePresetTable 字段：package_names 供「被预设需要」反查，packages_count 为引用数
        package_names: row.dependencies ?? [],
        packages_count: row.dependencies?.length ?? 0,
        created_at: row.mtime,
        modified_at: row.mtime,
        dependencies_loaded: !row.depError,
        dependencies: row.dependencies ?? []
      }))
    ).catch(() => undefined)
    if (errors.size > 0) {
      message.warning(t('pages.preset.scanPartial', { n: errors.size }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (session) await api.capsule.presetDepsEnd(session.sessionId).catch(() => undefined)
    scanning.value = false
  }
}

/**
 * 先用索引里已有的行渲染首屏（`PresetDatabase.basePresetTable`），再后台重扫。
 * 大库有上千个预设时，避免每次进页面都是长时间空白。
 */
async function hydrateFromIndex(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root || rows.value.length > 0) return
  try {
    const [indexed, installed] = await Promise.all([
      queryPresets(root),
      queryPackages(root, { requiredBy: false })
    ])
    if (indexed.length === 0 || rows.value.length > 0) return
    const installedFiles = installed.map((row) => row.filePath)
    rows.value = indexed.map((row) => {
      const dependencies = row.dependencies ?? []
      const missing = row.dependencies_loaded
        ? findMissingDependencies(dependencies, installedFiles)
        : []
      return {
        id: row.filepath,
        name: row.filename,
        category: row.type as PresetCategory,
        mtime: row.modified_at,
        size: 0,
        missingDeps: missing.length,
        missingList: missing.slice(0, MAX_MISSING_ROWS),
        depMode: undefined,
        depError: row.dependencies_loaded ? undefined : t('pages.preset.depsError'),
        dependencies,
        depsCount: dependencies.length,
        thumbnail: cachedThumbnail(row.filepath, row.modified_at)
      }
    })
  } catch {
    // 索引不可用就等重扫结果
  }
}

onMounted(() => {
  void loadGameNames()
  if (!appStore.activeGameRoot) return
  // 弹窗模式只读索引（打开即用）；索引为空时才做一次全量扫描。
  if (isSelect.value) {
    void hydrateFromIndex().then(() => {
      if (rows.value.length === 0) void rescan()
    })
    return
  }
  void hydrateFromIndex().then(() => rescan())
})

watch(
  () => appStore.activeGameRoot,
  (next, previous) => {
    rows.value = []
    selectedIds.value = []
    scanned.value = false
    thumbnailCache.clear()
    if (next && next !== previous) void hydrateFromIndex().then(() => rescan())
  }
)

watch(
  () => appStore.gameRoots,
  () => void loadGameNames(),
  { deep: true }
)

function onSelectionChange(keys: (string | number)[]): void {
  selectedIds.value = keys.map(String)
}

/** 单卡勾选（原版卡片左上勾选框）：点卡片本体不选中，避免误触。 */
function toggleCard(id: string): void {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = [...next]
}

function toggleAll(): void {
  selectedIds.value =
    selectedIds.value.length === paged.value.length ? [] : paged.value.map((row) => row.id)
}

/** 选中行的文件路径（`PresetRow.id` 就是 filepath）。 */
function selectedPaths(): string[] {
  const selected = new Set(selectedIds.value)
  return rows.value.filter((row) => selected.has(row.id)).map((row) => row.id)
}

// ── 「查看已选」弹窗（原版预设管理工具条，10 条/页） ─────────────────
const VIEW_SELECTED_PAGE_SIZE = 10
const viewSelectedOpen = ref(false)
const viewSelectedKeyword = ref('')
const viewSelectedPage = ref(1)
const viewSelectedDraft = ref<Set<string>>(new Set())

const viewSelectedFiltered = computed(() => {
  const q = viewSelectedKeyword.value.trim().toLowerCase()
  return rows.value.filter((row) => {
    if (!viewSelectedDraft.value.has(row.id)) return false
    return !q || row.name.toLowerCase().includes(q) || row.id.toLowerCase().includes(q)
  })
})
const viewSelectedPageCount = computed(() =>
  Math.max(1, Math.ceil(viewSelectedFiltered.value.length / VIEW_SELECTED_PAGE_SIZE))
)
const viewSelectedPaged = computed(() =>
  viewSelectedFiltered.value.slice(
    (viewSelectedPage.value - 1) * VIEW_SELECTED_PAGE_SIZE,
    viewSelectedPage.value * VIEW_SELECTED_PAGE_SIZE
  )
)

function openViewSelected(): void {
  viewSelectedDraft.value = new Set(selectedIds.value)
  viewSelectedKeyword.value = ''
  viewSelectedPage.value = 1
  viewSelectedOpen.value = true
}

function toggleViewSelected(id: string): void {
  const next = new Set(viewSelectedDraft.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  viewSelectedDraft.value = next
}

function selectAllViewSelected(): void {
  const next = new Set(viewSelectedDraft.value)
  for (const row of viewSelectedFiltered.value) next.add(row.id)
  viewSelectedDraft.value = next
}

function invertViewSelected(): void {
  const next = new Set(viewSelectedDraft.value)
  for (const row of viewSelectedFiltered.value) {
    if (next.has(row.id)) next.delete(row.id)
    else next.add(row.id)
  }
  viewSelectedDraft.value = next
}

function clearViewSelected(): void {
  viewSelectedDraft.value = new Set()
}

function saveViewSelected(): void {
  selectedIds.value = [...viewSelectedDraft.value]
  viewSelectedOpen.value = false
}

watch([viewSelectedOpen, viewSelectedPage], () => {
  if (viewSelectedOpen.value) void loadThumbnailsFor(viewSelectedPaged.value)
})

watch(viewSelectedKeyword, () => {
  viewSelectedPage.value = 1
})

watch(viewSelectedPageCount, (count) => {
  if (viewSelectedPage.value > count) viewSelectedPage.value = count
})

/** 弹窗确认：把所选预设文件路径交给调用方（Var 页据此解析依赖）。 */
function confirmSelect(): void {
  emit('confirm', selectedPaths())
}

function cancelSelect(): void {
  emit('cancel')
}

/** 弹窗空态「前往扫描预设」：关闭后回到预设页。 */
function goPresetPage(): void {
  emit('cancel')
  void router.push('/resources/preset')
}

/** 库根「管理」：就地打开「管理游戏本体」弹窗（原版 GameManage，不跳页）。 */
const showGameManage = ref(false)

function openManage(): void {
  showGameManage.value = true
}

/**
 * 导出所选预设。
 *
 * 回归：这两个按钮此前**连 `@click` 都没有**，是纯装饰。
 * 现在：选目录 → `preset.copy`（保留同名缩略图）→ 结果提示。
 *
 * 勾「带上依赖」时再调 `preset.copyPackages`：把所选预设引用的、库内已装的
 * VAR 复制到 `<target>/presets-export/dependencies/`（原版
 * `preset:copy-presets-packages` 的语义，只复制传入文件、不移原库）。
 */
async function exportSelected(): Promise<void> {
  const paths = selectedPaths()
  if (paths.length === 0) return
  busy.value = 'export'
  try {
    const targetDir = await api.preset.copyWithDialog()
    if (!targetDir) return
    const result = await api.preset.copy(paths, targetDir)
    if (result.failed > 0) {
      message.warning(
        t('pages.preset.exportPartial', { copied: result.copied, failed: result.failed })
      )
    } else {
      message.success(t('pages.preset.exportDone', { n: result.copied }))
    }
    if (exportWithDependencies.value) await exportDependencies(paths, targetDir)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy.value = null
  }
}

/**
 * 复制所选预设引用的 VAR 到 `presets-export/dependencies/`。
 *
 * 依赖清单来自扫描时落库的 `PresetDatabase.basePresetTable.dependencies`
 * （`creator.packageName:/内部路径` 形态）；按包名主干在库内已安装包里取
 * 「最高版本」的那个文件——与原版 `getDependencyMatchFromIndex` 同口径。
 */
async function exportDependencies(paths: string[], targetDir: string): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  try {
    const indexed = await queryPresets(root)
    const byPath = new Map(indexed.map((row) => [row.filepath.toLowerCase(), row]))
    const dependencies = new Set<string>()
    for (const path of paths) {
      const row = byPath.get(path.toLowerCase())
      for (const dependency of row?.dependencies ?? []) dependencies.add(dependency)
    }
    // 库内已安装的 VAR 绝对路径（取当前库根）
    const installed = (await queryPackages(root, {
      requiredBy: false,
      sorted: false
    })) as { filePath: string }[]
    const varFiles = installed.map((row) => row.filePath)
    const matched = matchDependencyFiles([...dependencies], varFiles)
    if (matched.length === 0) {
      message.info(t('pages.preset.exportNoDeps'))
      return
    }
    const exported = await api.preset.copyPackages(matched, targetDir)
    if (exported) {
      message.success(t('pages.preset.exportDepsDone', { n: matched.length }))
    } else {
      message.warning(t('pages.preset.exportDepsPartial'))
    }
  } catch (error) {
    message.warning(
      t('pages.preset.exportDepsFailed', {
        reason: error instanceof Error ? error.message : String(error)
      })
    )
  }
}

/** 删除所选预设：二次确认后调主进程（过库根守卫），成功则从列表移除。 */
function deleteSelected(): void {
  const paths = selectedPaths()
  if (paths.length === 0) return
  dialog.warning({
    title: t('pages.preset.deletePreset'),
    content: t('pages.preset.deleteConfirm', { n: paths.length }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      busy.value = 'delete'
      try {
        // 原版逐个删除并计数：主体 + 同名缩略图一起进回收站。
        const removed = new Set<string>()
        let failed = 0
        for (const path of paths) {
          if (await api.preset.delete(path)) removed.add(path)
          else failed += 1
        }
        rows.value = rows.value.filter((row) => !removed.has(row.id))
        selectedIds.value = []
        if (failed > 0) {
          message.warning(t('pages.preset.deletePartial', { deleted: removed.size, failed }))
        } else {
          message.success(t('pages.preset.deleteDone', { n: removed.size }))
        }
        return true
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
        return false
      } finally {
        busy.value = null
      }
    }
  })
}

function invertSelection(): void {
  const current = new Set(selectedIds.value)
  selectedIds.value = paged.value.filter((row) => !current.has(row.id)).map((row) => row.id)
}

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

const gameNames = ref<Map<string, string>>(new Map())

async function loadGameNames(): Promise<void> {
  if (appStore.gameRoots.length === 0) {
    gameNames.value = new Map()
    return
  }
  try {
    const rows = await syncGameDirectories(appStore.gameRoots)
    gameNames.value = new Map(rows.map((row) => [row.gamePath.toLowerCase(), row.name]))
  } catch {
    // 库目录索引不可用时退回文件夹名
  }
}

const rootOptions = computed(() =>
  appStore.gameRoots.map((path) => ({
    label: gameNames.value.get(path.toLowerCase()) || rootName(path),
    value: path
  }))
)
</script>

<template>
  <div class="preset" :class="{ 'preset--select': isSelect }">
    <!-- 标题行（原版 header-section 实测）：标题 32px · 库根下拉 200×34 · 管理 56×34
         · 黄色「需要更新 (数据库 N / 本地 M)」· 扫描预设 107×34 · 刷新 46×34
         弹窗模式改为 18px「选择预设」+ 取消 / 保存选择（原版 SelectPresetModal）。 -->
    <header class="preset__top">
      <PageTitle v-if="!isSelect" :title="t('pages.preset.title')" />
      <span v-else class="preset__select-title">{{ t('pages.preset.selectTitle') }}</span>
      <div class="preset__rootbar">
        <NSelect
          v-model:value="appStore.activeGameRoot"
          class="preset__root-select"
          :options="rootOptions"
          :placeholder="t('pages.start.noRoot')"
          :disabled="rootOptions.length === 0"
          @update:value="(value: string) => appStore.setActiveRoot(value)"
        />
        <NButton @click="openManage">
          {{ t('pages.start.manage') }}
        </NButton>
        <template v-if="!isSelect">
          <span
            v-if="pendingUpdate"
            class="preset__pending"
            :title="t('pages.preset.needUpdate', pendingUpdate)"
          >
            {{ t('pages.preset.needUpdate', pendingUpdate) }}
          </span>
          <div class="preset__top-spacer" />
          <NButton
            size="small"
            type="primary"
            class="preset__rescan"
            :loading="scanning"
            :disabled="!appStore.activeGameRoot"
            @click="rescan"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="search" /></NIcon
            ></template>
            {{ t('pages.preset.scan') }}
          </NButton>
          <NButton
            size="small"
            secondary
            class="preset__icon-btn"
            :aria-label="t('common.refresh')"
            :loading="scanning"
            :disabled="!appStore.activeGameRoot"
            @click="rescan"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="refresh" /></NIcon
            ></template>
          </NButton>
        </template>
        <template v-else>
          <div class="preset__top-spacer" />
          <NButton @click="cancelSelect">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="confirmSelect">
            {{ t('pages.preset.saveSelection') }}
          </NButton>
        </template>
      </div>
    </header>

    <GameManageModal v-model:show="showGameManage" @changed="loadGameNames" />

    <PresetDetailDrawer
      v-model:show="detailOpen"
      :row="detailRow"
      :category-label="detailRow ? categoryLabel(detailRow.category) : ''"
      :category-color="detailRow ? categoryColor(detailRow.category) : '#828282'"
      :missing="detailRow?.missingList ?? []"
      @delete="deleteFromDetail"
      @fill-deps="fillDepsFromDetail"
    />
    <DownloadListModal
      v-model:show="fillDepsOpen"
      :dependencies="fillDepsRow?.missingList ?? []"
      :installed="fillDepsInstalled"
    />

    <!-- 操作条（原版一张卡两行）：行1 搜索(208+46 连体) / 按目录筛选 / 仅看缺失依赖；
         行2 全选 / 反选 / 清空 …… 导出 / 删除 -->
    <Panel class="preset__actions">
      <div class="preset__actions-inner">
        <div class="preset__actions-row">
          <div class="preset__search">
            <NInput
              v-model:value="keyword"
              :placeholder="t('pages.preset.searchPlaceholder')"
              :input-props="{ 'aria-label': t('pages.preset.searchPlaceholder') }"
              clearable
            />
            <NButton class="preset__search-btn" :aria-label="t('common.search')">
              <template #icon
                ><NIcon :size="16"><AppIcon name="search" /></NIcon
              ></template>
            </NButton>
          </div>
          <NButton
            secondary
            :aria-label="t('pages.preset.filterByDir')"
            @click="showDirFilter = true"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="folder" /></NIcon
            ></template>
            {{ t('pages.preset.filterByDir')
            }}<template v-if="dirPaths.size > 0">（{{ dirPaths.size }}）</template>
          </NButton>
          <NCheckbox v-model:checked="onlyMissing" class="preset__only-missing">
            {{ t('pages.preset.onlyMissing') }}
          </NCheckbox>
          <NButton size="small" secondary @click="clearFilters">
            {{ t('pages.preset.clearFilters') }}
          </NButton>
        </div>

        <div class="preset__actions-row">
          <NButton :disabled="paged.length === 0" @click="toggleAll">
            {{ t('pages.preset.selectAll') }}
          </NButton>
          <NButton :disabled="paged.length === 0" @click="invertSelection">
            {{ t('pages.preset.invertSelection') }}
          </NButton>
          <NButton
            secondary
            class="preset__icon-btn"
            :disabled="selectedIds.length === 0"
            :aria-label="t('common.close')"
            @click="selectedIds = []"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="close" /></NIcon
            ></template>
          </NButton>

          <div class="preset__spacer" />

          <!-- 原版有勾选时出现「查看已选 (N)」，在导出左侧 -->
          <NButton v-if="selectedIds.length > 0" secondary @click="openViewSelected">
            {{ t('pages.preset.viewSelected', { n: selectedIds.length }) }}
          </NButton>
          <NCheckbox
            v-if="!isSelect"
            v-model:checked="exportWithDependencies"
            class="preset__export-deps"
            :disabled="selectedIds.length === 0"
          >
            {{ t('pages.preset.exportWithDependencies') }}
          </NCheckbox>
          <NButton
            secondary
            :loading="busy === 'export'"
            :disabled="selectedIds.length === 0"
            @click="exportSelected"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="export" /></NIcon
            ></template>
            {{ t('pages.preset.export') }}
          </NButton>
          <NButton
            type="error"
            :loading="busy === 'delete'"
            :disabled="selectedIds.length === 0"
            @click="deleteSelected"
          >
            {{ t('common.delete') }}
          </NButton>
        </div>
      </div>
    </Panel>

    <div class="preset__workbench">
      <!-- 类型侧栏：原版 200 宽、菜单项 42 高、图标 20 + 名称 + 计数；
           折叠后 52 宽图标栏（原版 sidebar-toggle-btn） -->
      <Panel
        class="preset__sidebar"
        :class="{ 'preset__sidebar--collapsed': sidebarCollapsed }"
        :title="sidebarCollapsed ? undefined : t('pages.preset.typeLabel')"
      >
        <template v-if="!sidebarCollapsed" #actions>
          <NButton
            quaternary
            size="tiny"
            class="preset__sidebar-toggle preset__sidebar-toggle--collapse"
            :aria-label="t('pages.preset.collapseSidebar')"
            @click="sidebarCollapsed = true"
          >
            <template #icon
              ><NIcon :size="16"><AppIcon name="caret" /></NIcon
            ></template>
          </NButton>
        </template>
        <div v-if="!sidebarCollapsed" class="preset__type-list" role="menu">
          <button
            v-for="cat in categories"
            :key="cat.key"
            type="button"
            role="menuitem"
            class="preset__type-item"
            :class="{ 'preset__type-item--active': dirFilter === cat.key }"
            @click="dirFilter = cat.key"
          >
            <NIcon :size="18" class="preset__type-icon">
              <AppIcon :name="cat.icon" />
            </NIcon>
            <span class="preset__type-label">{{ cat.label }} ({{ cat.count }})</span>
          </button>
        </div>
        <div v-else class="preset__rail" role="menu">
          <NButton
            quaternary
            size="tiny"
            class="preset__sidebar-toggle"
            :aria-label="t('pages.preset.expandSidebar')"
            @click="sidebarCollapsed = false"
          >
            <template #icon
              ><NIcon :size="16"><AppIcon name="caret" /></NIcon
            ></template>
          </NButton>
          <button
            v-for="cat in categories"
            :key="cat.key"
            type="button"
            role="menuitem"
            class="preset__rail-item"
            :class="{ 'preset__rail-item--active': dirFilter === cat.key }"
            :aria-label="cat.label"
            :title="cat.label"
            @click="dirFilter = cat.key"
          >
            <NIcon :size="18"><AppIcon :name="cat.icon" /></NIcon>
          </button>
        </div>
      </Panel>

      <!-- 主区：头卡（视图/排序/已选/分页）+ 网格 + 分页 -->
      <section class="preset__main">
        <Panel class="preset__head">
          <div class="preset__head-row">
            <!-- 视图分段：信息卡片（带文字）/ 图片 / 列表 -->
            <div class="preset__views" role="group" :aria-label="t('pages.preset.infoCard')">
              <button
                type="button"
                class="preset__view-btn"
                :class="{ 'preset__view-btn--active': view === 'card' }"
                :aria-pressed="view === 'card'"
                :aria-label="t('pages.preset.infoCard')"
                @click="view = 'card'"
              >
                <NIcon :size="15"><AppIcon name="info" /></NIcon>
                <span v-if="view === 'card'">{{ t('pages.preset.infoCard') }}</span>
              </button>
              <button
                type="button"
                class="preset__view-btn"
                :class="{ 'preset__view-btn--active': view === 'image' }"
                :aria-pressed="view === 'image'"
                :aria-label="t('pages.preset.imageView')"
                @click="view = 'image'"
              >
                <NIcon :size="15"><AppIcon name="grid" /></NIcon>
              </button>
              <button
                type="button"
                class="preset__view-btn"
                :class="{ 'preset__view-btn--active': view === 'table' }"
                :aria-pressed="view === 'table'"
                :aria-label="t('pages.preset.tableView')"
                @click="view = 'table'"
              >
                <NIcon :size="15"><AppIcon name="list" /></NIcon>
              </button>
            </div>

            <NSelect
              v-model:value="sortKey"
              class="preset__sort-select"
              :options="sortOptions"
              :aria-label="t('pages.preset.sortLabel')"
            />
            <NButton
              size="small"
              secondary
              class="preset__icon-btn"
              :aria-label="t('pages.preset.sortLabel')"
              @click="sortDesc = !sortDesc"
            >
              <template #icon>
                <NIcon :size="15"><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon>
              </template>
            </NButton>

            <span class="preset__selected">
              {{ t('pages.preset.selectedCount', { n: selectedIds.length }) }}
            </span>
            <NButton v-if="selectedIds.length > 0" text size="small" @click="selectedIds = []">
              {{ t('pages.preset.clearSelection') }}
            </NButton>
          </div>

          <div class="preset__head-row">
            <span class="preset__total vt-num">{{
              t('pages.preset.totalCount', { n: filtered.length })
            }}</span>
            <NPagination
              v-if="filtered.length > 0"
              v-model:page="page"
              v-model:page-size="pageSize"
              class="preset__pager"
              :item-count="filtered.length"
              :page-sizes="[60, 120, 240]"
              :page-slot="5"
              show-size-picker
              size="small"
            />
            <span class="preset__jump">
              {{ t('pages.preset.pageJump') }}
              <NInput
                :value="pageJump === null ? '' : String(pageJump)"
                size="small"
                class="preset__jump-input"
                :aria-label="t('pages.preset.pageJump')"
                @update:value="(raw: string) => jumpToPage(Number(raw) || null)"
              />
            </span>
          </div>
        </Panel>

        <Panel class="preset__body" :padded="!isSelect" :flush="isSelect">
          <Skeleton v-if="scanning && rows.length === 0" variant="grid" :count="12" />

          <template v-else-if="filtered.length > 0">
            <NDataTable
              v-if="view === 'table'"
              :columns="columns"
              :data="paged"
              :row-key="(row: PresetRow) => row.id"
              :checked-row-keys="selectedIds"
              size="small"
              :bordered="false"
              @update:checked-row-keys="onSelectionChange"
            />
            <!-- 图片墙（原版三段视图的第二段：只展示缩略图，点开详情） -->
            <div v-else-if="view === 'image'" class="preset__image-grid">
              <button
                v-for="item in paged"
                :key="item.id"
                type="button"
                class="preset__image-tile"
                :title="item.name"
                @click="openDetail(item)"
              >
                <img
                  v-if="item.thumbnail"
                  class="preset__image-img"
                  :src="item.thumbnail"
                  :alt="item.name"
                  draggable="false"
                />
                <span v-else class="preset__image-empty">
                  <NIcon size="22"><AppIcon name="preset" /></NIcon>
                </span>
                <span class="preset__image-name">{{ item.name }}</span>
              </button>
            </div>

            <!-- 预设卡片网格（原版 181×243：缩略图 179×179 + 底部 62） -->
            <div v-else class="preset__grid">
              <article
                v-for="item in paged"
                :key="item.id"
                class="preset__card"
                :class="{ 'preset__card--selected': selectedIds.includes(item.id) }"
                tabindex="0"
                @click="openDetail(item)"
                @keydown.enter.prevent="openDetail(item)"
              >
                <div class="preset__thumb">
                  <!-- 原版卡片左上角勾选框 -->
                  <span class="preset__card-check" @click.stop>
                    <NCheckbox
                      :checked="selectedIds.includes(item.id)"
                      :aria-label="item.name"
                      @update:checked="toggleCard(item.id)"
                    />
                  </span>
                  <img
                    v-if="item.thumbnail"
                    class="preset__thumb-img"
                    :src="item.thumbnail"
                    :alt="item.name"
                    draggable="false"
                  />
                  <span v-else class="preset__thumb-empty">
                    <NIcon size="22"><AppIcon name="preset" /></NIcon>
                  </span>
                  <span
                    class="preset__thumb-type"
                    :style="{ background: categoryColor(item.category) }"
                  >
                    {{ categoryLabel(item.category) }}
                  </span>
                  <span class="preset__card-menu" @click.stop>
                    <NDropdown
                      trigger="click"
                      :options="cardMenuOptions"
                      @select="(key: string) => onCardMenu(key, item)"
                    >
                      <NButton size="tiny" quaternary :aria-label="t('common.more')">
                        <template #icon
                          ><NIcon :size="15"><AppIcon name="more" /></NIcon
                        ></template>
                      </NButton>
                    </NDropdown>
                  </span>
                </div>
                <div class="preset__card-meta">
                  <span class="preset__card-name" :title="item.name">{{ item.name }}</span>
                  <span class="preset__card-detail">
                    <DepsMissingPopover
                      v-if="item.missingDeps > 0"
                      class="preset__card-warn"
                      :missing="item.missingList ?? []"
                      :total="item.missingDeps"
                      @view-all="openMissingDialog(item)"
                    />
                    <span
                      v-else-if="item.depError"
                      class="preset__card-warn"
                      :title="item.depError"
                    >
                      {{ t('pages.preset.depsError') }}
                    </span>
                    <span v-else-if="item.depMode === 'off'">{{ t('pages.preset.depsOff') }}</span>
                    <span v-else>
                      {{ t('pages.preset.deps') }} {{ t('pages.preset.depsOk') }}
                    </span>
                    <span class="preset__meta-sep">|</span>
                    <span>{{ formatDate(item.mtime) }}</span>
                  </span>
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
            :description="t('pages.preset.noPresets')"
            :hint="t('pages.preset.noPresetsHint')"
          >
            <template #action>
              <NButton v-if="isSelect" type="primary" @click="goPresetPage">
                {{ t('pages.preset.goScanPresets') }}
              </NButton>
              <NButton v-else secondary :loading="scanning" @click="rescan">
                {{ t('pages.preset.rescan') }}
              </NButton>
            </template>
          </EmptyState>
        </Panel>
      </section>
    </div>

    <!-- 查看已选（原版预设工具条：搜索 + 全选/反选 + 10 条/页，保存修改回写选择） -->
    <NModal
      v-model:show="viewSelectedOpen"
      preset="card"
      :title="t('pages.preset.viewSelectedTitle')"
      style="width: 720px"
    >
      <div class="preset__selected-view">
        <p class="preset__selected-summary">
          {{ t('pages.preset.viewSelectedSummary', { n: viewSelectedDraft.size }) }}
        </p>
        <div class="preset__selected-toolbar">
          <NInput
            v-model:value="viewSelectedKeyword"
            clearable
            :placeholder="t('pages.preset.searchSelected')"
          />
          <NButtonGroup>
            <NButton @click="selectAllViewSelected">
              {{ t('pages.preset.selectAll') }}
            </NButton>
            <NButton @click="invertViewSelected">
              {{ t('pages.preset.invertSelection') }}
            </NButton>
            <NButton
              secondary
              class="preset__icon-btn"
              :disabled="viewSelectedDraft.size === 0"
              :aria-label="t('common.close')"
              @click="clearViewSelected"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="close" /></NIcon
              ></template>
            </NButton>
          </NButtonGroup>
        </div>

        <NList v-if="viewSelectedPaged.length > 0" class="preset__selected-list" hoverable>
          <NListItem v-for="row in viewSelectedPaged" :key="row.id">
            <div class="preset__selected-row">
              <NCheckbox
                :checked="viewSelectedDraft.has(row.id)"
                @update:checked="toggleViewSelected(row.id)"
              />
              <span class="preset__selected-thumb">
                <img v-if="row.thumbnail" :src="row.thumbnail" :alt="row.name" draggable="false" />
                <NIcon v-else :size="18"><AppIcon name="preset" /></NIcon>
              </span>
              <div class="preset__selected-meta">
                <span class="preset__selected-name" :title="row.name">{{ row.name }}</span>
                <span class="preset__selected-path" :title="row.id">{{ row.id }}</span>
              </div>
            </div>
          </NListItem>
        </NList>
        <p v-else class="preset__selected-empty">{{ t('pages.preset.noPresets') }}</p>

        <NPagination
          v-if="viewSelectedPageCount > 1"
          v-model:page="viewSelectedPage"
          :page-count="viewSelectedPageCount"
          :page-slot="7"
          size="small"
          class="preset__selected-pager"
        />
      </div>
      <template #footer>
        <div class="preset__missing-footer">
          <NButton @click="viewSelectedOpen = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="saveViewSelected">
            {{ t('pages.preset.saveChanges') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- O-10：完整缺失依赖清单（浮层放不下时从这里看全） -->
    <NModal
      :show="missingDialogRow !== null"
      preset="card"
      :title="t('pages.preset.missingDialogTitle')"
      style="width: 520px"
      @update:show="
        (value: boolean) => {
          if (!value) missingDialogRow = null
        }
      "
    >
      <template v-if="missingDialogRow">
        <p class="preset__missing-name" :title="missingDialogRow.id">{{ missingDialogRow.name }}</p>
        <p class="preset__missing-count">
          {{ t('pages.preset.missingTitle', { n: missingDialogRow.missingDeps }) }}
        </p>
        <ul class="preset__missing-list">
          <li v-for="name in missingDialogRow.missingList ?? []" :key="name">{{ name }}</li>
        </ul>
        <p
          v-if="missingDialogRow.missingDeps > (missingDialogRow.missingList?.length ?? 0)"
          class="preset__missing-more"
        >
          {{
            t('pages.preset.missingMore', {
              n: missingDialogRow.missingDeps - (missingDialogRow.missingList?.length ?? 0)
            })
          }}
        </p>
      </template>
      <template #footer>
        <div class="preset__missing-footer">
          <NButton size="small" @click="missingDialogRow = null">{{ t('common.close') }}</NButton>
          <NButton size="small" type="primary" @click="copyMissing">
            {{ t('pages.preset.missingCopy') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 按目录筛选（原版按物理扫描目录多选；D-39 遗留项） -->
    <NModal
      v-model:show="showDirFilter"
      preset="card"
      :title="t('pages.preset.filterByDir')"
      style="width: 520px"
    >
      <div class="preset__dir-filter">
        <p v-if="scanDirs.length === 0" class="preset__missing-more">
          {{ t('pages.preset.noPresets') }}
        </p>
        <label v-for="dir in scanDirs" :key="dir" class="preset__dir-option">
          <NCheckbox :checked="dirPaths.has(dir)" @update:checked="() => toggleDirPath(dir)" />
          <span class="preset__dir-path" :title="dir">{{ dir }}</span>
          <span class="preset__dir-count vt-num">{{ scanDirCounts.get(dir) ?? 0 }}</span>
        </label>
      </div>
      <template #footer>
        <div class="preset__missing-footer">
          <NButton size="small" :disabled="dirPaths.size === 0" @click="clearDirPaths">
            {{ t('pages.preset.clearDirFilter') }}
          </NButton>
          <NButton size="small" type="primary" @click="showDirFilter = false">
            {{ t('common.confirm') }}
          </NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.preset {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

/* 弹窗模式：内容高度自适应（原版 SelectPresetModal） */
.preset--select {
  height: auto;
}

.preset__select-title {
  flex: none;
  font-size: 18px;
  white-space: nowrap;
}

/* 标题行：原版 header-section，左标题右库根控件 */
.preset__top {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--vt-space-3) var(--vt-space-4);
  row-gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
}

.preset__rootbar {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: var(--vt-space-2) var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.preset__root-select {
  flex: none;
  width: 200px;
}

.preset__top-spacer {
  flex: 1;
}

.preset__icon-btn {
  width: 46px;
}

/* 原版黄色提醒：需要更新（数据库 N / 本地 M） */
.preset__pending {
  font-size: var(--vt-font-size-md);
  color: var(--vt-warning);
}

/* 操作条：卡片内 12px 16px 内边距、两行、行间距 12px */
.preset__actions {
  flex: none;
}

.preset__actions-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
}

.preset__actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
}

/* 原版搜索：208 输入 + 46 方形按钮连体 */
.preset__search {
  display: flex;
  flex: none;
  width: 254px;
}

.preset__search :deep(.n-input) {
  flex: 1;
  min-width: 0;
}

.preset__search :deep(.n-input .n-input__border),
.preset__search :deep(.n-input .n-input__state-border) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.preset__search-btn {
  flex: none;
  width: 46px;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.preset__spacer {
  flex: 1;
}

/* 导出「带上依赖」开关：与导出按钮同组，贴在它左边 */
.preset__export-deps {
  flex: none;
}

/* 工作台：横向 flex、gap 20px（原版 preset-manage-flex） */
.preset__workbench {
  display: flex;
  flex: 1;
  gap: var(--vt-space-4-5);
  min-height: 0;
}

/* 弹窗模式：原版 `.container-GridView-preset` 65vh / 30vh，滚动留在工作台内 */
.preset--select .preset__workbench {
  flex: none;
  max-height: 65vh;
  min-height: 30vh;
}

.preset--select .preset__main {
  min-height: 0;
}

.preset--select .preset__body {
  flex: none;
  max-height: calc(65vh - 112px);
}

/* 类型侧栏：原版 200px，独立卡片、内部滚动 */
.preset__sidebar {
  flex: 0 0 200px;
  width: 200px;
  overflow: auto;
}

/* 折叠态：52px 图标栏（原版 `.preset-sidebar.is-collapsed`） */
.preset__sidebar--collapsed {
  flex: 0 0 52px;
  width: 52px;
}

.preset__sidebar-toggle {
  color: var(--vt-text-secondary);
}

.preset__sidebar-toggle--collapse {
  transform: rotate(180deg);
}

.preset__rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: var(--vt-space-2) 0;
}

.preset__rail-item {
  display: grid;
  place-items: center;
  width: 36px;
  height: 42px;
  color: var(--vt-text-secondary);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
}

.preset__rail-item:hover {
  background: var(--vt-bg-hover);
}

.preset__rail-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
}

.preset__type-list {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: var(--vt-space-2) 0;
}

/* 原版 n-menu-item：42 高、图标 18 + 名称、选中薄荷底 */
.preset__type-item {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  height: 42px;
  padding: 0 20px;
  font: inherit;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.preset__type-icon {
  flex: none;
  color: var(--vt-text-secondary);
}

.preset__type-item--active .preset__type-icon {
  color: inherit;
}

.preset__type-item:hover {
  background: var(--vt-bg-hover);
}

.preset__type-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
}

.preset__type-label {
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

/* 头卡（原版 772×96）：行1 视图分段 + 排序 + 升降序 + 已选择；行2 计数 + 分页 + 跳至 */
.preset__head {
  flex: none;
}

.preset__head-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 10px 16px;
}

.preset__head-row + .preset__head-row {
  padding-top: 0;
}

.preset__views {
  display: inline-flex;
  overflow: hidden;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.preset__view-btn {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  height: 28px;
  padding: 0 9px;
  font: inherit;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  cursor: pointer;
  background: transparent;
  border: none;
  border-left: 1px solid var(--vt-border);
}

.preset__view-btn:first-child {
  border-left: none;
}

.preset__view-btn--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
}

.preset__sort-select {
  width: 125px;
}

.preset__selected {
  display: inline-flex;
  gap: 4px;
  align-items: baseline;
  margin-left: auto;
  font-size: var(--vt-font-size-md);
}

.preset__selected-num {
  color: var(--vt-primary-text);
}

.preset__total {
  font-size: var(--vt-font-size-md);
}

.preset__pager {
  margin-left: var(--vt-space-2);
}

.preset__jump {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  font-size: var(--vt-font-size-md);
}

.preset__jump-input {
  width: 56px;
}

/* 工具行：信息卡片 · 创建时间 ↓ · 已选择 N · N 条 */
.preset__meta-row {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  opacity: 0.72;
}

.preset__sort {
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: 0;
}

.preset__meta-sep {
  opacity: 0.5;
}

.preset__body {
  flex: 1;
  overflow: auto;
}

/* 图片墙：原版 image 视图 3/4/5/6 列断点，只展示缩略图 */
.preset__image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}

.preset__image-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-md);
}

.preset__image-tile:hover {
  border-color: var(--vt-primary);
}

.preset__image-tile:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

.preset__image-img,
.preset__image-empty {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-sunken);
}

.preset__image-name {
  padding: 6px 8px;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 preset-card-grid：右列 772 宽下 4 列 181px、gap 20/16 */
.preset__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 20px 16px;
}

/* 原版 mock-preset-card */
.preset__card {
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition: box-shadow 0.2s ease;
}

.preset__card:hover {
  box-shadow: var(--vt-shadow-md);
}

.preset__card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 卡片勾选框：左上 8px（原版同款） */
.preset__card-check {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 3;
}

.preset__card--selected {
  border-color: var(--vt-primary);
}

/* 原版 mock-thumbnail：padding-top 100%、圆角 4px 4px 0 0 */
.preset__thumb {
  position: relative;
  width: 100%;
  padding-top: 100%;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm) var(--vt-radius-sm) 0 0;
}

.preset__thumb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preset__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 45%);
}

/* 类型标签（原版实测）：右上 6px、高 22、12px/600 白字、实心分类色、圆角 2 */
.preset__card-menu {
  position: absolute;
  right: 4px;
  bottom: 4px;
  z-index: 4;
}

.preset__thumb-type {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 3;
  padding: 0 7px;
  font-size: 12px;
  font-weight: 400;
  line-height: 22px;
  color: #fff;
  border-radius: 2px;
}

/* 原版 card 底部 62 高：名称 14 + 详情 12、padding 9 */
.preset__card-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px;
}

.preset__card-name {
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 mock-card-detail：12px、opacity .5 */
.preset__card-detail {
  display: flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-primary);
  white-space: nowrap;
  opacity: 0.5;
}

.preset__card-detail > span:not(.preset__meta-sep):not(:last-child) {
  flex: none;
}

.preset__card-detail > span:last-child {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.preset__card-warn {
  color: var(--vt-warning);
  opacity: 1;
}

.preset__card-ok {
  color: var(--vt-success);
  opacity: 1;
}

/* O-10：缺失清单弹窗 */
.preset__missing-name {
  margin: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 400;
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__missing-count {
  margin: 4px 0 var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.preset__missing-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 320px;
  margin: 0;
  padding: var(--vt-space-2) var(--vt-space-3);
  overflow: auto;
  font-family: var(--vt-font-mono, ui-monospace, monospace);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  list-style: none;
  background: var(--vt-bg-2);
  border: 1px solid var(--vt-border-1);
  border-radius: var(--vt-radius-md);
}

.preset__missing-more {
  margin: var(--vt-space-2) 0 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.preset__missing-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

/* 查看已选弹窗（原版 720 宽，列表 10 条/页） */
.preset__selected-view {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.preset__selected-summary {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.preset__selected-toolbar {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.preset__selected-toolbar :deep(.n-input) {
  flex: 1;
  min-width: 0;
}

.preset__selected-list {
  max-height: 320px;
  overflow: auto;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.preset__selected-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
}

.preset__selected-thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 40px;
  height: 40px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-2);
  border-radius: var(--vt-radius-sm);
}

.preset__selected-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preset__selected-meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.preset__selected-name {
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  font-weight: 600;
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__selected-path {
  overflow: hidden;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__selected-empty {
  margin: 0;
  padding: var(--vt-space-4);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-align: center;
}

.preset__selected-pager {
  justify-content: center;
}

/* 按目录筛选弹窗：每行 目录路径 + 命中条数 */
.preset__dir-filter {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  max-height: 420px;
  overflow: auto;
}

.preset__dir-option {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: var(--vt-space-1) 0;
  font-size: var(--vt-font-size-base);
}

.preset__dir-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--vt-text-primary);
}

.preset__dir-count {
  flex: none;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.preset__footer {
  flex: none;
}

.preset__footer-inner {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  min-height: var(--vt-footer-bar-height);
  padding: var(--vt-space-2) var(--vt-space-4);
}

.preset__summary {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

@media (max-width: 1500px) {
  .preset__grid {
    grid-template-columns: repeat(5, minmax(110px, 1fr));
  }
}

@media (max-width: 1200px) {
  .preset__grid {
    grid-template-columns: repeat(4, minmax(110px, 1fr));
  }
}

@media (max-width: 900px) {
  .preset__sidebar {
    display: none;
  }
}
</style>
