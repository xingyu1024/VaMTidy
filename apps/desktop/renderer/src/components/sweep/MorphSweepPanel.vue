<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NAlert,
  NButton,
  NCard,
  NIcon,
  NInput,
  NInputNumber,
  NList,
  NListItem,
  NModal,
  NPagination,
  NProgress,
  NSelect,
  NSpin,
  NTabPane,
  NTabs,
  NTag,
  useDialog,
  useMessage
} from 'naive-ui'
import type { MorphItem, MorphSummary } from '@vamtidy/contracts'
import AppIcon from '../common/AppIcon.vue'
import EmptyState from '../common/EmptyState.vue'
import CategoryTag from '../download/CategoryTag.vue'
import VarDetailDrawer, { type VarRow as DrawerVarRow } from '../var/VarDetailDrawer.vue'
import { api } from '../../api'
import {
  forgetPackagesByPath,
  queryDependentsOf,
  queryPackageDependencies,
  queryPackages,
  stemOf,
  type PackageRecord
} from '../../db/repositories'
import { mapConcurrent } from '../../utils/concurrency'
import { formatBytes } from '../../utils/format'
import { trashRemovedPaths } from '../../utils/trash'
import { LruCache } from '../../utils/lru-cache'
import { addonRootOf } from '../../utils/sweep-paths'
import { useAppStore } from '../../stores/app'

/**
 * 清理页「整理变形」（原版 `morph` 标签）。
 *
 * 对齐 1.2.2 的两个子标签：
 * - 变形数量：扫描选项卡（Morph 数量阈值 / 开始扫描 / 停止 / 白名单）+
 *   结果卡（Preload / 类型 / 排序 / 文件名搜索 / 30 条分页 / 缩略图 /
 *   分类标签 / 变形数颜色分级 / 查看变形 / 包详情）。
 * - 重复变形：开始扫描 / 停止 / 扫描范围 + 结果卡（类型 / 性别 / 名称搜索 /
 *   50 条分页 / 查看详情），详情弹窗按 CRC 分组并支持深度校验。
 *
 * 白名单按原版语义匹配**包文件名**（含作者名、不含 `.var`；含版本号精确匹配，
 * 不含版本号匹配同包所有版本），默认 11 个基础包。
 */

const props = defineProps<{
  /** 当前扫描范围（重复变形使用；父页面的扫描范围弹窗负责修改） */
  scanRoots: string[]
  hasRoot: boolean
}>()

const emit = defineEmits<{ 'open-scan-scope': [] }>()

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

const morphView = ref<'count' | 'duplicate'>('count')

// ── 阈值 / 白名单 ────────────────────────────────────────────────

const THRESHOLD_KEY = 'vamtidy.sweep.morphThreshold'
const WHITELIST_KEY = 'vamtidy.sweep.morphWhitelist'

/** 原版 `DEFAULT_WHITELIST`（1.2.2 内置 11 个基础包；弹窗文案写「15 个」是原版笔误）。 */
const DEFAULT_WHITELIST = [
  "AshAuryn.AshAuryn's_174_Asymmetry_Morphs_for_Mouth.2",
  'AshAuryn.Pose_Tools.4',
  'AshAuryn.Sexpressions.5',
  'cotyounoyume.ExpressionBlushingAndTears',
  'kemenate.Morphs.10',
  'Oeshii.ReloadedMorphs.1',
  'SPQR.SPQRAlive.40',
  'V2.___UniversalMorphCollection___.100',
  'vamX.1.29',
  'vamX.Base.1',
  'vecterror._MorphCollection_.26'
]

function loadThreshold(): number {
  const parsed = Number.parseInt(localStorage.getItem(THRESHOLD_KEY) ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300
}

function loadWhitelist(): string[] {
  try {
    const raw = localStorage.getItem(WHITELIST_KEY)
    if (raw === null) return [...DEFAULT_WHITELIST]
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      : [...DEFAULT_WHITELIST]
  } catch {
    return [...DEFAULT_WHITELIST]
  }
}

const morphThreshold = ref(loadThreshold())
const morphWhitelist = ref<string[]>(loadWhitelist())
const showWhitelist = ref(false)
const whitelistInput = ref('')

watch(morphThreshold, (value) => {
  try {
    localStorage.setItem(THRESHOLD_KEY, String(value ?? 300))
  } catch {
    // 配额满 / 隐私模式：阈值丢失不影响扫描
  }
})

function persistWhitelist(): void {
  try {
    localStorage.setItem(WHITELIST_KEY, JSON.stringify(morphWhitelist.value))
  } catch {
    // 同上
  }
}

/** 原版 `isWhitelisted(filename, whitelist)`：完全相等或 `entry.` 前缀。 */
function isWhitelistedPackage(fileName: string): boolean {
  return morphWhitelist.value.some(
    (entry) => fileName === entry || fileName.startsWith(`${entry}.`)
  )
}

function hasVersion(entry: string): boolean {
  const last = entry.split('.').at(-1) ?? ''
  return /^\d+$/.test(last)
}

function addWhitelistEntry(): void {
  const value = whitelistInput.value.trim().replace(/\.var$/i, '')
  if (!value) return
  if (morphWhitelist.value.includes(value)) {
    message.warning(t('pages.sweep.whitelistDuplicate'))
    return
  }
  morphWhitelist.value = [...morphWhitelist.value, value]
  persistWhitelist()
  whitelistInput.value = ''
}

function removeWhitelistEntry(value: string): void {
  morphWhitelist.value = morphWhitelist.value.filter((entry) => entry !== value)
  persistWhitelist()
}

function restoreDefaultWhitelist(): void {
  dialog.warning({
    title: t('pages.sweep.whitelistRestore'),
    content: t('pages.sweep.whitelistRestoreConfirm', { n: DEFAULT_WHITELIST.length }),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      morphWhitelist.value = [...DEFAULT_WHITELIST]
      persistWhitelist()
      message.success(t('pages.sweep.whitelistRestored'))
    }
  })
}

// ── 通用 ────────────────────────────────────────────────────────

type MorphGender = 'female' | 'male' | 'other'

function genderOf(key: string): MorphGender {
  const lower = key.toLowerCase()
  if (lower.startsWith('female/')) return 'female'
  if (lower.startsWith('male/')) return 'male'
  return 'other'
}

function genderLabel(gender: MorphGender): string {
  return t(`pages.sweep.morphDupGenders.${gender}`)
}

function genderTagType(gender: MorphGender): 'error' | 'info' | 'default' {
  return gender === 'female' ? 'error' : gender === 'male' ? 'info' : 'default'
}

const genderOptions = computed(() => [
  { label: t('pages.sweep.morphDupAllGenders'), value: 'all' },
  { label: t('pages.sweep.morphDupFemale'), value: 'female' },
  { label: t('pages.sweep.morphDupMale'), value: 'male' },
  { label: t('pages.sweep.morphDupOther'), value: 'other' }
])

/** 路径比较键：统一分隔符 + 小写（Windows）。 */
function pathKeyOf(path: string): string {
  return path.replace(/\//g, '\\').toLowerCase()
}

/** 原版 `shortenFilepath`：库根名 + AddonPackages 下的相对路径。 */
function shortPathOf(filePath: string): string {
  const found = addonRootOf(filePath)
  if (!found) return filePath
  const gameRoot = found.root.slice(0, Math.max(0, found.root.lastIndexOf('\\')))
  const name = gameRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? gameRoot
  return `${name} / ${found.rel}`
}

/** 原版变形数颜色：>=1000 红、>=500 橙、其余绿。 */
function morphCountColor(count: number): string {
  if (count >= 1000) return '#d03050'
  if (count >= 500) return '#f0a020'
  return '#18a058'
}

// ── 变形数量 ────────────────────────────────────────────────────

interface MorphRow {
  filePath: string
  fileName: string
  category: string
  morphCount: number
  preloadMorphs: boolean | null
  isMorphOnly: boolean
}

type MorphScanState = 'idle' | 'scanning' | 'stopping' | 'done' | 'stopped'

const morphState = ref<MorphScanState>('idle')
const morphRows = ref<MorphRow[]>([])
const morphErrors = ref<string[]>([])
const morphSessionId = ref('')
const morphStopRequested = ref(false)
const morphProgress = ref({ done: 0, total: 0 })

const morphPercent = computed(() => {
  const { done, total } = morphProgress.value
  return total > 0 ? Math.floor((done / total) * 100) : 0
})

const morphScanning = computed(
  () => morphState.value === 'scanning' || morphState.value === 'stopping'
)

const morphScanButtonText = computed(() => {
  if (morphState.value === 'scanning') return t('pages.sweep.morphScanningShort')
  if (morphState.value === 'stopping') return t('pages.sweep.morphStoppingShort')
  return t('pages.sweep.scanStart')
})

const morphPreloadFilter = ref<'all' | 'on' | 'off'>('all')
const morphTypeFilter = ref<'all' | 'morphOnly' | 'notMorphOnly'>('all')
const morphSort = ref<'countDesc' | 'countAsc' | 'nameAsc'>('countDesc')
const morphSearch = ref('')
const morphPage = ref(1)
const MORPH_PAGE_SIZE = 30

const morphPreloadOptions = computed(() => [
  { label: t('pages.sweep.morphPreloadAll'), value: 'all' },
  { label: t('pages.sweep.morphPreloadOn'), value: 'on' },
  { label: t('pages.sweep.morphPreloadOff'), value: 'off' }
])

const morphTypeOptions = computed(() => [
  { label: t('pages.sweep.morphTypeAll'), value: 'all' },
  { label: t('pages.sweep.morphTypeOnly'), value: 'morphOnly' },
  { label: t('pages.sweep.morphTypeNotOnly'), value: 'notMorphOnly' }
])

const morphSortOptions = computed(() => [
  { label: t('pages.sweep.morphSortCountDesc'), value: 'countDesc' },
  { label: t('pages.sweep.morphSortCountAsc'), value: 'countAsc' },
  { label: t('pages.sweep.morphSortName'), value: 'nameAsc' }
])

const filteredMorphRows = computed(() => {
  let rows = morphRows.value
  if (morphPreloadFilter.value === 'on') rows = rows.filter((row) => row.preloadMorphs)
  else if (morphPreloadFilter.value === 'off') rows = rows.filter((row) => !row.preloadMorphs)
  if (morphTypeFilter.value === 'morphOnly') rows = rows.filter((row) => row.isMorphOnly)
  else if (morphTypeFilter.value === 'notMorphOnly') {
    rows = rows.filter((row) => !row.isMorphOnly)
  }
  const query = morphSearch.value.trim().toLowerCase()
  if (query) rows = rows.filter((row) => row.fileName.toLowerCase().includes(query))
  const sorted = [...rows]
  if (morphSort.value === 'countAsc') {
    sorted.sort((a, b) => a.morphCount - b.morphCount)
  } else if (morphSort.value === 'nameAsc') {
    sorted.sort((a, b) => a.fileName.localeCompare(b.fileName))
  } else {
    sorted.sort((a, b) => b.morphCount - a.morphCount)
  }
  return sorted
})

const morphPageCount = computed(() =>
  Math.max(1, Math.ceil(filteredMorphRows.value.length / MORPH_PAGE_SIZE))
)
const pagedMorphRows = computed(() => {
  const start = (morphPage.value - 1) * MORPH_PAGE_SIZE
  return filteredMorphRows.value.slice(start, start + MORPH_PAGE_SIZE)
})

watch([morphPreloadFilter, morphTypeFilter, morphSort, morphSearch], () => {
  morphPage.value = 1
})
watch(morphPageCount, (count) => {
  if (morphPage.value > count) morphPage.value = count
})

const morphThumbs = new LruCache<string, string>(MORPH_PAGE_SIZE * 6)
const morphThumbVersion = ref(0)
const morphThumbPending = new Set<string>()

function morphThumbOf(filePath: string): string | undefined {
  void morphThumbVersion.value
  return morphThumbs.get(filePath)
}

async function loadMorphThumbs(rows: MorphRow[]): Promise<void> {
  const pending = rows.filter(
    (row) => !morphThumbs.has(row.filePath) && !morphThumbPending.has(row.filePath)
  )
  if (pending.length === 0) return
  for (const row of pending) morphThumbPending.add(row.filePath)
  await mapConcurrent(pending, 5, async (row) => {
    try {
      const res = (await api.var.thumbnail(row.filePath)) as {
        base64: string
        mime: string
      } | null
      if (res) {
        morphThumbs.set(row.filePath, `data:${res.mime};base64,${res.base64}`)
        morphThumbVersion.value += 1
      }
    } catch {
      // 单张失败保留占位
    } finally {
      morphThumbPending.delete(row.filePath)
    }
  })
}

watch(pagedMorphRows, (rows) => void loadMorphThumbs(rows), { immediate: true })

async function endMorphSession(): Promise<void> {
  const id = morphSessionId.value
  morphSessionId.value = ''
  if (id) await api.capsule.morphEnd(id).catch(() => undefined)
}

/**
 * 变形数量扫描。
 *
 * 候选包走 `var.listMorphPackages`（只读清单缓存，含变形的包），
 * 白名单按包文件名过滤；逐包 `morph.analyze` 后只保留 `morphCount >= 阈值`。
 * 会话保留到下一次扫描 / 组件卸载，供「查看变形」弹窗调用 `morph.list`。
 */
async function startMorphScan(): Promise<void> {
  if (morphScanning.value) return
  await endMorphSession()
  morphRows.value = []
  morphErrors.value = []
  morphStopRequested.value = false
  morphProgress.value = { done: 0, total: 0 }
  morphState.value = 'scanning'
  let keepSession = false
  let sessionId = ''
  try {
    const roots = appStore.gameRoots.length > 0 ? [...appStore.gameRoots] : []
    const lists = await Promise.all(
      roots.map((root) =>
        api.var.listMorphPackages(root).catch(() => {
          message.error(t('pages.sweep.morphRootFailed', { root }))
          return [] as { varPath: string; fileName: string }[]
        })
      )
    )
    const byPath = new Map<string, { varPath: string; fileName: string }>()
    for (const list of lists) {
      for (const row of list) {
        if (isWhitelistedPackage(row.fileName)) continue
        if (!byPath.has(row.varPath)) byPath.set(row.varPath, row)
      }
    }
    const candidates = [...byPath.values()].sort((a, b) => a.fileName.localeCompare(b.fileName))
    if (candidates.length === 0) {
      message.warning(t('pages.sweep.morphNoPackages'))
      morphState.value = 'idle'
      return
    }
    const categories = await queryPackages()
      .then((rows) => new Map(rows.map((row) => [pathKeyOf(row.filePath), row.category])))
      .catch(() => new Map<string, string>())
    morphProgress.value = { done: 0, total: candidates.length }
    const begun = (await api.capsule.morphBegin(candidates.map((row) => row.varPath))) as {
      sessionId: string
    }
    sessionId = begun.sessionId
    morphSessionId.value = sessionId
    const threshold = morphThreshold.value
    await mapConcurrent(candidates, 8, async (candidate) => {
      if (morphStopRequested.value) return
      try {
        const summary = (await api.capsule.morphAnalyze(
          sessionId,
          candidate.varPath
        )) as MorphSummary
        if (summary.morphCount >= threshold) {
          morphRows.value.push({
            filePath: candidate.varPath,
            fileName: candidate.fileName,
            category: categories.get(pathKeyOf(candidate.varPath)) ?? 'other',
            morphCount: summary.morphCount,
            preloadMorphs: summary.preloadMorphs,
            isMorphOnly: summary.isMorphOnly
          })
        }
      } catch {
        morphErrors.value.push(candidate.fileName)
      } finally {
        if (!morphStopRequested.value) {
          morphProgress.value = {
            done: Math.min(morphProgress.value.done + 1, candidates.length),
            total: candidates.length
          }
        }
      }
    })
    morphRows.value.sort((a, b) => b.morphCount - a.morphCount)
    if (morphStopRequested.value) {
      keepSession = true
      morphState.value = 'stopped'
      if (morphRows.value.length > 0) {
        message.info(
          t('pages.sweep.morphScanStoppedMessage', {
            done: morphProgress.value.done,
            total: morphProgress.value.total,
            n: morphRows.value.length
          })
        )
      } else {
        message.info(
          t('pages.sweep.morphScanStoppedNoResult', {
            done: morphProgress.value.done,
            total: morphProgress.value.total
          })
        )
      }
      return
    }
    keepSession = true
    morphState.value = 'done'
    if (morphErrors.value.length > 0) {
      message.warning(
        t('pages.sweep.morphScanDoneSkipped', {
          n: morphRows.value.length,
          failed: morphErrors.value.length
        })
      )
    } else if (morphRows.value.length > 0) {
      message.success(t('pages.sweep.morphScanDone', { n: morphRows.value.length }))
    } else {
      message.success(t('pages.sweep.morphScanDoneEmpty'))
    }
  } catch (error) {
    morphState.value = 'idle'
    morphRows.value = []
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (!keepSession) {
      const id = sessionId || morphSessionId.value
      morphSessionId.value = ''
      if (id) await api.capsule.morphEnd(id).catch(() => undefined)
    }
  }
}

function stopMorphScan(): void {
  if (morphState.value !== 'scanning') return
  morphStopRequested.value = true
  morphState.value = 'stopping'
}

// ── 变形明细弹窗 ────────────────────────────────────────────────

const morphDetailOpen = ref(false)
const morphDetailRow = ref<MorphRow | null>(null)
const morphDetailItems = ref<MorphItem[]>([])
const morphDetailLoading = ref(false)
const morphDetailError = ref('')
const morphDetailGender = ref<'all' | MorphGender>('all')
const morphDetailSearch = ref('')

const filteredDetailItems = computed(() => {
  let items = morphDetailItems.value
  if (morphDetailGender.value !== 'all') {
    items = items.filter((item) => item.gender === morphDetailGender.value)
  }
  const query = morphDetailSearch.value.trim().toLowerCase()
  if (query) {
    items = items.filter(
      (item) =>
        item.name.toLowerCase().includes(query) || item.relPath.toLowerCase().includes(query)
    )
  }
  return items
})

async function openMorphDetail(row: MorphRow): Promise<void> {
  morphDetailRow.value = row
  morphDetailItems.value = []
  morphDetailError.value = ''
  morphDetailGender.value = 'all'
  morphDetailSearch.value = ''
  morphDetailOpen.value = true
  if (!morphSessionId.value) {
    morphDetailError.value = t('pages.sweep.morphDetailSessionExpired')
    return
  }
  morphDetailLoading.value = true
  try {
    morphDetailItems.value = (await api.capsule.morphList(
      morphSessionId.value,
      row.filePath
    )) as MorphItem[]
  } catch {
    morphDetailError.value = t('pages.sweep.morphDetailLoadFailed')
  } finally {
    morphDetailLoading.value = false
  }
}

// ── 重复变形 ────────────────────────────────────────────────────

type MorphDupType = 'identical' | 'conflict'

interface MorphDupOccurrence {
  varPath: string
  fileName: string
  key: string
  crc: number
  size: number
  gender: MorphGender
}

interface MorphDupGroup {
  key: string
  displayName: string
  type: MorphDupType
  gender: MorphGender
  variantCount: number
  occurrences: MorphDupOccurrence[]
}

const morphDupState = ref<'idle' | 'scanning' | 'done'>('idle')
const morphDupGroups = ref<MorphDupGroup[]>([])
const morphDupErrors = ref<string[]>([])
const morphDupStopRequested = ref(false)
const morphDupProgress = ref({ done: 0, total: 0 })
const morphDupType = ref<'all' | MorphDupType>('all')
const morphDupGender = ref<'all' | MorphGender>('all')
const morphDupSearch = ref('')
const morphDupQuery = ref('')
const morphDupPage = ref(1)
const MORPH_DUP_PAGE_SIZE = 50
let morphDupSearchTimer: ReturnType<typeof setTimeout> | null = null

watch(morphDupSearch, (value) => {
  if (morphDupSearchTimer) clearTimeout(morphDupSearchTimer)
  morphDupSearchTimer = setTimeout(() => {
    morphDupQuery.value = value.trim().toLowerCase()
  }, 300)
})

const morphDupPercent = computed(() => {
  const { done, total } = morphDupProgress.value
  return total > 0 ? Math.floor((done / total) * 100) : 0
})

const morphDupTypeOptions = computed(() => [
  { label: t('pages.sweep.morphDupAllTypes'), value: 'all' },
  { label: t('pages.sweep.morphDupOnlyIdentical'), value: 'identical' },
  { label: t('pages.sweep.morphDupOnlyConflict'), value: 'conflict' }
])

const filteredMorphDupGroups = computed(() => {
  const query = morphDupQuery.value
  return morphDupGroups.value.filter((group) => {
    if (morphDupType.value !== 'all' && group.type !== morphDupType.value) return false
    if (morphDupGender.value !== 'all' && group.gender !== morphDupGender.value) return false
    if (!query) return true
    return (
      group.displayName.toLowerCase().includes(query) ||
      group.key.toLowerCase().includes(query) ||
      group.occurrences.some((occurrence) => occurrence.fileName.toLowerCase().includes(query))
    )
  })
})

const morphDupPageCount = computed(() =>
  Math.max(1, Math.ceil(filteredMorphDupGroups.value.length / MORPH_DUP_PAGE_SIZE))
)
const pagedMorphDupGroups = computed(() => {
  const start = (morphDupPage.value - 1) * MORPH_DUP_PAGE_SIZE
  return filteredMorphDupGroups.value.slice(start, start + MORPH_DUP_PAGE_SIZE)
})

watch([morphDupType, morphDupGender, morphDupQuery], () => {
  morphDupPage.value = 1
})
watch(morphDupPageCount, (count) => {
  if (morphDupPage.value > count) morphDupPage.value = count
})

async function listMorphCandidatesForRoots(
  roots: string[]
): Promise<{ varPath: string; fileName: string }[]> {
  if (roots.length === 0) return []
  const lists = await Promise.all(
    roots.map((root) =>
      api.var.listMorphPackages(root).catch(() => {
        message.error(t('pages.sweep.morphRootFailed', { root }))
        return [] as { varPath: string; fileName: string }[]
      })
    )
  )
  const byPath = new Map<string, { varPath: string; fileName: string }>()
  for (const list of lists)
    for (const row of list) if (!byPath.has(row.varPath)) byPath.set(row.varPath, row)
  return [...byPath.values()].sort((a, b) => a.fileName.localeCompare(b.fileName))
}

/**
 * 重复变形扫描（原版 `useMorphDupScan`）。
 *
 * 只读 `.vmb` 中央目录的 CRC32+size 指纹；同一相对路径出现 ≥2 次即候选组，
 * 组内指纹全等为「完全相同」，否则为「同名冲突（N 个变体）」。
 * 深度哈希只在详情弹窗按需执行。
 */
async function startMorphDupScan(): Promise<void> {
  if (morphDupState.value === 'scanning') return
  const roots = props.scanRoots
  if (roots.length === 0) {
    message.warning(t('pages.sweep.needRoot'))
    return
  }
  morphDupState.value = 'scanning'
  morphDupStopRequested.value = false
  morphDupGroups.value = []
  morphDupErrors.value = []
  morphDupProgress.value = { done: 0, total: 0 }
  try {
    const candidates = await listMorphCandidatesForRoots(roots)
    if (candidates.length === 0) {
      message.warning(t('pages.sweep.morphDupNoPackages'))
      morphDupState.value = 'idle'
      return
    }
    morphDupProgress.value = { done: 0, total: candidates.length }
    const byKey = new Map<string, MorphDupOccurrence[]>()
    await mapConcurrent(candidates, 8, async (candidate) => {
      if (morphDupStopRequested.value) return
      try {
        const scan = await api.var.scanMorphFingerprints(candidate.varPath)
        if (!scan.ok) {
          morphDupErrors.value.push(candidate.fileName)
          return
        }
        for (const morph of scan.morphs) {
          const bucket = byKey.get(morph.key) ?? []
          bucket.push({
            varPath: candidate.varPath,
            fileName: candidate.fileName,
            key: morph.key,
            crc: morph.crc,
            size: morph.size,
            gender: genderOf(morph.key)
          })
          byKey.set(morph.key, bucket)
        }
      } catch {
        morphDupErrors.value.push(candidate.fileName)
      } finally {
        if (!morphDupStopRequested.value) {
          morphDupProgress.value = {
            done: Math.min(morphDupProgress.value.done + 1, candidates.length),
            total: candidates.length
          }
        }
      }
    })
    if (morphDupStopRequested.value) {
      morphDupState.value = 'idle'
      message.warning(t('pages.sweep.morphDupScanStopped'))
      return
    }
    const groups: MorphDupGroup[] = []
    for (const [key, occurrences] of byKey.entries()) {
      if (occurrences.length < 2) continue
      const fingerprints = new Set(occurrences.map((row) => `${row.crc}:${row.size}`))
      groups.push({
        key,
        displayName: key.split('/').at(-1) ?? key,
        type: fingerprints.size === 1 ? 'identical' : 'conflict',
        gender: genderOf(key),
        variantCount: fingerprints.size,
        occurrences: [...occurrences].sort((a, b) => a.fileName.localeCompare(b.fileName))
      })
    }
    groups.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'conflict' ? -1 : 1
      return b.occurrences.length - a.occurrences.length
    })
    morphDupGroups.value = groups
    morphDupState.value = 'done'
    if (morphDupErrors.value.length > 0) {
      message.warning(
        t('pages.sweep.morphDupDoneSkipped', {
          n: groups.length,
          failed: morphDupErrors.value.length
        })
      )
    } else {
      message.success(t('pages.sweep.morphDupDone', { n: groups.length }))
    }
  } catch (error) {
    morphDupState.value = 'idle'
    morphDupGroups.value = []
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function stopMorphDupScan(): void {
  if (morphDupState.value !== 'scanning') return
  morphDupStopRequested.value = true
  morphDupState.value = 'idle'
  morphDupGroups.value = []
  message.warning(t('pages.sweep.morphDupScanStopped'))
}

// ── 重复详情 ────────────────────────────────────────────────────

interface MorphVariantGroup {
  key: string
  crc: string
  occurrences: MorphDupOccurrence[]
}

const dupDetailOpen = ref(false)
const dupDetailGroup = ref<MorphDupGroup | null>(null)

const dupVariantGroups = computed<MorphVariantGroup[]>(() => {
  const group = dupDetailGroup.value
  if (!group) return []
  const buckets = new Map<string, MorphDupOccurrence[]>()
  for (const occurrence of group.occurrences) {
    const key = `${occurrence.crc}:${occurrence.size}`
    const bucket = buckets.get(key) ?? []
    bucket.push(occurrence)
    buckets.set(key, bucket)
  }
  return [...buckets.entries()].map(([key, occurrences]) => ({
    key,
    crc: (occurrences[0]?.crc ?? 0).toString(16).toUpperCase(),
    occurrences
  }))
})

function openDupDetail(group: MorphDupGroup): void {
  dupDetailGroup.value = group
  dupDetailOpen.value = true
}

async function deepCheck(group: MorphDupGroup): Promise<void> {
  const loading = message.loading(
    t('pages.sweep.morphDupDeepChecking', { name: group.displayName }),
    { duration: 0 }
  )
  try {
    const hashes: string[] = []
    for (const occurrence of group.occurrences) {
      const hash = await api.var.hashMorphVmb(occurrence.varPath, occurrence.key)
      if (!hash) {
        message.error(t('pages.sweep.morphDupDeepReadFailed', { name: occurrence.fileName }))
        return
      }
      hashes.push(hash)
    }
    if (new Set(hashes).size === 1) message.success(t('pages.sweep.morphDupDeepIdentical'))
    else message.warning(t('pages.sweep.morphDupDeepConflict'))
  } catch {
    message.error(t('pages.sweep.morphDupDeepError'))
  } finally {
    loading.destroy()
  }
}

// ── VAR 详情抽屉（包详情 / 重复详情中的文件） ──────────────────

const varDrawerOpen = ref(false)
const varDrawerRow = ref<DrawerVarRow | null>(null)
const varDrawerDeps = ref<string[]>([])
const varDrawerDependents = ref<string[]>([])
const varDrawerDepsLoading = ref(false)
const varDrawerOwned = ref<Set<string>>(new Set())
const varDrawerThumb = ref<string | undefined>(undefined)

function toDrawerRow(row: PackageRecord): DrawerVarRow {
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
    category: row.category,
    categoryList: row.categoryList ?? (row.category ? [row.category] : []),
    dependenciesCount: row.dependenciesCount,
    requiredBy: row.requiredBy,
    createTime: row.createTime,
    parsingStatus: row.parsingStatus
  }
}

async function openVarDrawer(filePath: string): Promise<void> {
  const all = await queryPackages().catch(() => [])
  const pkg = all.find((row) => pathKeyOf(row.filePath) === pathKeyOf(filePath))
  if (!pkg) {
    message.warning(t('pages.sweep.morphVarNotIndexed'))
    return
  }
  varDrawerRow.value = toDrawerRow(pkg)
  varDrawerThumb.value = morphThumbs.get(pkg.filePath)
  varDrawerDeps.value = []
  varDrawerDependents.value = []
  varDrawerDepsLoading.value = true
  varDrawerOpen.value = true
  try {
    const [deps, dependents] = await Promise.all([
      queryPackageDependencies([pkg.fileName]),
      queryDependentsOf(pkg.fileName)
    ])
    varDrawerDeps.value = deps.get(stemOf(pkg.fileName)) ?? []
    varDrawerDependents.value = dependents
    varDrawerOwned.value = new Set(all.map((row) => stemOf(row.fileName).toLowerCase()))
  } catch {
    varDrawerDeps.value = []
    varDrawerDependents.value = []
  } finally {
    varDrawerDepsLoading.value = false
  }
}

async function deleteFromVarDrawer(row: DrawerVarRow): Promise<void> {
  try {
    const result = await api.fs.deleteFilesDetailed([row.filePath])
    if (trashRemovedPaths(result).length === 0) {
      message.error(t('pages.sweep.morphDeleteFailed'))
      return
    }
    await forgetPackagesByPath([row.filePath])
    morphRows.value = morphRows.value.filter(
      (item) => pathKeyOf(item.filePath) !== pathKeyOf(row.filePath)
    )
    morphDupGroups.value = morphDupGroups.value
      .map((group) => {
        const occurrences = group.occurrences.filter(
          (item) => pathKeyOf(item.varPath) !== pathKeyOf(row.filePath)
        )
        const fingerprints = new Set(occurrences.map((item) => `${item.crc}:${item.size}`))
        return {
          ...group,
          occurrences,
          variantCount: fingerprints.size,
          type: (fingerprints.size === 1 ? 'identical' : 'conflict') as MorphDupType
        }
      })
      .filter((group) => group.occurrences.length > 1)
    dupDetailGroup.value = null
    dupDetailOpen.value = false
    morphDetailOpen.value = false
    morphDetailRow.value = null
    varDrawerOpen.value = false
    message.success(t('pages.sweep.unusedDeleted', { n: 1 }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function rescanFromVarDrawer(): Promise<void> {
  varDrawerOpen.value = false
  if (morphView.value === 'duplicate') await startMorphDupScan()
  else await startMorphScan()
}

function onVarAddToCollection(): void {
  message.info(t('pages.sweep.unusedCollectionHint'))
}

onBeforeUnmount(() => {
  if (morphDupSearchTimer) clearTimeout(morphDupSearchTimer)
  morphDupSearchTimer = null
  void endMorphSession()
})
</script>

<template>
  <div class="morph-sweep">
    <NTabs v-model:value="morphView" type="segment" size="small" animated class="morph-sweep__tabs">
      <NTabPane name="count" :tab="t('pages.sweep.morphCountTab')" display-directive="show">
        <div class="morph-sweep__pane">
          <NCard size="small" :title="t('pages.sweep.scanOptions')">
            <div class="morph-sweep__options">
              <div class="morph-sweep__threshold-row">
                <span>{{ t('pages.sweep.morphThreshold') }}</span>
                <NInputNumber
                  v-model:value="morphThreshold"
                  :min="1"
                  :max="99999"
                  :step="100"
                  class="morph-sweep__threshold"
                />
                <span class="morph-sweep__muted">{{ t('pages.sweep.morphThresholdHint') }}</span>
              </div>
              <div class="morph-sweep__actions">
                <NButton
                  type="primary"
                  :loading="morphScanning"
                  :disabled="morphScanning"
                  @click="startMorphScan"
                >
                  {{ morphScanButtonText }}
                </NButton>
                <NButton v-if="morphState === 'scanning'" secondary @click="stopMorphScan">
                  {{ t('pages.sweep.morphStop') }}
                </NButton>
                <NButton secondary @click="showWhitelist = true">
                  {{ t('pages.sweep.morphWhitelist', { n: morphWhitelist.length }) }}
                </NButton>
              </div>
              <div v-if="morphScanning" class="morph-sweep__progress">
                <div class="morph-sweep__progress-row">
                  <span class="morph-sweep__muted">
                    {{
                      t('pages.sweep.morphScannedProgress', {
                        done: morphProgress.done,
                        total: morphProgress.total
                      })
                    }}
                  </span>
                  <span>{{ morphPercent }}%</span>
                </div>
                <NProgress
                  type="line"
                  :percentage="morphPercent"
                  :show-indicator="false"
                  processing
                />
              </div>
            </div>
          </NCard>

          <div v-if="morphState === 'idle' && morphRows.length === 0" class="morph-sweep__empty">
            <NIcon :size="48" class="morph-sweep__empty-icon"><AppIcon name="leaf" /></NIcon>
            <h2 class="morph-sweep__empty-title">{{ t('pages.sweep.morphEmptyTitle') }}</h2>
            <p class="morph-sweep__empty-hint">{{ t('pages.sweep.morphEmptyHint1') }}</p>
            <p class="morph-sweep__empty-hint">{{ t('pages.sweep.morphEmptyHint2') }}</p>
          </div>

          <NAlert
            v-else-if="morphState === 'stopped'"
            type="warning"
            :bordered="false"
            :title="
              t('pages.sweep.morphScanStoppedBanner', {
                done: morphProgress.done,
                total: morphProgress.total
              })
            "
          />

          <NCard v-if="morphState === 'done' && morphRows.length === 0" size="small">
            <EmptyState :description="t('pages.sweep.morphDoneEmpty')" />
          </NCard>
          <NCard v-if="morphState === 'stopped' && morphRows.length === 0" size="small">
            <EmptyState :description="t('pages.sweep.morphStoppedEmpty')" />
          </NCard>

          <NCard v-if="morphRows.length > 0" size="small">
            <div class="morph-sweep__list">
              <div class="morph-sweep__list-header">
                <span class="morph-sweep__summary">
                  {{ t('pages.sweep.morphListFound') }}
                  <strong>{{ filteredMorphRows.length }}</strong>
                  {{ t('pages.sweep.morphListOver') }}
                  <strong>{{ morphThreshold }}</strong>
                  {{ t('pages.sweep.morphListPackages') }}
                </span>
                <div class="morph-sweep__filters">
                  <NSelect
                    v-model:value="morphPreloadFilter"
                    :options="morphPreloadOptions"
                    class="morph-sweep__filter-preload"
                  />
                  <NSelect
                    v-model:value="morphTypeFilter"
                    :options="morphTypeOptions"
                    class="morph-sweep__filter-type"
                  />
                  <NSelect
                    v-model:value="morphSort"
                    :options="morphSortOptions"
                    class="morph-sweep__filter-sort"
                  />
                  <NInput
                    v-model:value="morphSearch"
                    clearable
                    class="morph-sweep__filter-search"
                    :placeholder="t('pages.sweep.morphSearchFilename')"
                  />
                  <NPagination
                    v-model:page="morphPage"
                    :page-count="morphPageCount"
                    show-quick-jumper
                  />
                </div>
              </div>

              <NList hoverable>
                <NListItem v-for="row in pagedMorphRows" :key="row.filePath">
                  <div class="morph-row">
                    <div class="morph-row__thumb">
                      <img
                        v-if="morphThumbOf(row.filePath)"
                        :src="morphThumbOf(row.filePath)"
                        alt=""
                      />
                      <NIcon v-else :size="20"><AppIcon name="file" /></NIcon>
                    </div>
                    <div class="morph-row__main">
                      <div class="morph-row__title">
                        <CategoryTag :category="row.category" />
                        <NTag
                          v-if="row.preloadMorphs"
                          size="small"
                          type="error"
                          :bordered="false"
                          class="morph-row__tag-strong"
                        >
                          {{ t('pages.sweep.morphPreloadTag') }}
                        </NTag>
                        <NTag v-if="row.isMorphOnly" size="small" type="success" :bordered="false">
                          {{ t('pages.sweep.morphOnly') }}
                        </NTag>
                        <span class="morph-row__filename">{{ row.fileName }}</span>
                      </div>
                      <span class="morph-row__path">{{ shortPathOf(row.filePath) }}</span>
                    </div>
                    <div class="morph-row__count">
                      <div
                        class="morph-row__count-num"
                        :style="{ color: morphCountColor(row.morphCount) }"
                      >
                        {{ row.morphCount }}
                      </div>
                      <div class="morph-row__count-label">
                        {{ t('pages.sweep.morphCountUnit') }}
                      </div>
                    </div>
                    <div class="morph-row__action">
                      <NButton size="small" secondary @click="openMorphDetail(row)">
                        {{ t('pages.sweep.morphViewItems') }}
                      </NButton>
                      <NButton size="small" secondary @click="openVarDrawer(row.filePath)">
                        {{ t('pages.sweep.morphPackageDetail') }}
                      </NButton>
                    </div>
                  </div>
                </NListItem>
              </NList>

              <div v-if="morphPageCount > 1" class="morph-sweep__pagination">
                <NPagination
                  v-model:page="morphPage"
                  :page-count="morphPageCount"
                  show-quick-jumper
                />
              </div>
            </div>
          </NCard>
        </div>
      </NTabPane>

      <NTabPane name="duplicate" :tab="t('pages.sweep.morphDupTab')" display-directive="show">
        <div class="morph-sweep__pane">
          <div class="morph-sweep__dup-toolbar">
            <div class="morph-sweep__actions">
              <NButton
                v-if="morphDupState !== 'scanning'"
                :type="morphDupGroups.length > 0 ? 'default' : 'primary'"
                @click="startMorphDupScan"
              >
                <template #icon
                  ><NIcon><AppIcon name="search" /></NIcon
                ></template>
                {{ t('pages.sweep.scanStart') }}
              </NButton>
              <NButton v-else type="warning" @click="stopMorphDupScan">
                <template #icon
                  ><NIcon><AppIcon name="stop" /></NIcon
                ></template>
                {{ t('pages.sweep.morphStopScan') }}
              </NButton>
              <NButton :disabled="!hasRoot" @click="emit('open-scan-scope')">
                {{ t('pages.sweep.scanScope') }} {{ t('pages.sweep.scopeSelectedPrefix') }}
                <strong>{{ scanRoots.length }}</strong>
                {{ t('pages.sweep.scopeSelectedSuffix') }}
              </NButton>
            </div>
          </div>

          <div
            v-if="morphDupState === 'idle' && morphDupGroups.length === 0"
            class="morph-sweep__empty"
          >
            <NIcon :size="48" class="morph-sweep__empty-icon"><AppIcon name="leaf" /></NIcon>
            <h2 class="morph-sweep__empty-title">{{ t('pages.sweep.morphDupEmptyTitle') }}</h2>
            <p class="morph-sweep__empty-hint">{{ t('pages.sweep.morphDupEmptyHint1') }}</p>
            <p class="morph-sweep__empty-hint">{{ t('pages.sweep.morphDupEmptyHint2') }}</p>
          </div>

          <div
            v-else-if="morphDupState === 'scanning'"
            class="morph-sweep__empty morph-sweep__empty--scanning"
          >
            <div class="morph-sweep__spinner">
              <NSpin size="large" />
              <NIcon :size="24" class="morph-sweep__spinner-icon"><AppIcon name="search" /></NIcon>
            </div>
            <h2 class="morph-sweep__scanning-title">
              {{ t('pages.sweep.morphDupScanningTitle') }}
            </h2>
            <p class="morph-sweep__muted">
              {{
                t('pages.sweep.morphDupProcessed', {
                  done: morphDupProgress.done,
                  total: morphDupProgress.total
                })
              }}
            </p>
            <NProgress
              type="line"
              :percentage="morphDupPercent"
              :show-indicator="false"
              processing
              class="morph-sweep__dup-progress"
            />
          </div>

          <template v-else>
            <NCard v-if="morphDupGroups.length > 0" size="small">
              <div class="morph-sweep__list">
                <div class="morph-sweep__list-header morph-sweep__list-header--dup">
                  <div class="morph-sweep__filters">
                    <NSelect
                      v-model:value="morphDupType"
                      :options="morphDupTypeOptions"
                      class="morph-sweep__dup-type"
                    />
                    <NSelect
                      v-model:value="morphDupGender"
                      :options="genderOptions"
                      class="morph-sweep__dup-gender"
                    />
                    <NInput
                      v-model:value="morphDupSearch"
                      clearable
                      class="morph-sweep__dup-search"
                      :placeholder="t('pages.sweep.morphDupSearch')"
                    />
                    <span class="morph-sweep__muted">
                      {{ t('pages.sweep.morphDupCount', { n: filteredMorphDupGroups.length }) }}
                    </span>
                  </div>
                </div>

                <NList hoverable>
                  <NListItem v-for="group in pagedMorphDupGroups" :key="group.key">
                    <div class="morph-dup-row">
                      <div class="morph-dup-row__main">
                        <div class="morph-dup-row__title">
                          <span class="morph-dup-row__name" :title="group.displayName">
                            {{ group.displayName }}
                          </span>
                          <NTag size="small" :type="genderTagType(group.gender)" :bordered="false">
                            {{ genderLabel(group.gender) }}
                          </NTag>
                        </div>
                        <div class="morph-dup-row__meta">
                          <span>
                            {{
                              t('pages.sweep.morphDupInPackages', {
                                n: group.occurrences.length
                              })
                            }}
                          </span>
                          <span>·</span>
                          <span v-if="group.type === 'identical'" class="morph-dup-row__identical">
                            <NIcon :size="13"><AppIcon name="check" /></NIcon>
                            {{ t('pages.sweep.morphDupIdentical') }}
                          </span>
                          <span v-else class="morph-dup-row__conflict">
                            <NIcon :size="13"><AppIcon name="info" /></NIcon>
                            {{
                              t('pages.sweep.morphDupVariantConflict', {
                                n: group.variantCount
                              })
                            }}
                          </span>
                        </div>
                      </div>
                      <NButton size="small" @click="openDupDetail(group)">
                        {{ t('pages.sweep.morphDupViewDetail') }}
                      </NButton>
                    </div>
                  </NListItem>
                </NList>

                <div v-if="morphDupPageCount > 1" class="morph-sweep__pagination">
                  <NPagination
                    v-model:page="morphDupPage"
                    :page-count="morphDupPageCount"
                    show-quick-jumper
                  />
                </div>
              </div>
            </NCard>
            <NCard v-else-if="morphDupState === 'done'" size="small">
              <EmptyState :description="t('pages.sweep.morphDupNoGroups')" />
            </NCard>
          </template>
        </div>
      </NTabPane>
    </NTabs>

    <!-- 配置白名单 -->
    <NModal
      v-model:show="showWhitelist"
      preset="card"
      :mask-closable="false"
      :title="t('pages.sweep.whitelistTitle')"
      style="width: 600px; max-width: 90vw"
    >
      <div class="morph-sweep__whitelist">
        <p class="morph-sweep__whitelist-intro">
          {{ t('pages.sweep.whitelistIntro') }}<br />
          <span class="morph-sweep__success">{{ t('pages.sweep.whitelistVersionExact') }}</span>
          {{
            t('pages.sweep.whitelistVersionExactHint', {
              example: 'AshAuryn.Sexpressions.5'
            })
          }}
          <span class="morph-sweep__warning">{{ t('pages.sweep.whitelistVersionAny') }}</span>
          {{
            t('pages.sweep.whitelistVersionAnyHint', {
              example: 'cotyounoyume.ExpressionBlushingAndTears'
            })
          }}
        </p>
        <div class="morph-sweep__whitelist-add">
          <NInput
            v-model:value="whitelistInput"
            clearable
            :placeholder="t('pages.sweep.whitelistPlaceholder')"
            @keydown.enter="addWhitelistEntry"
          />
          <NButton type="primary" @click="addWhitelistEntry">
            {{ t('pages.sweep.whitelistAdd') }}
          </NButton>
        </div>
        <div class="morph-sweep__whitelist-list">
          <EmptyState
            v-if="morphWhitelist.length === 0"
            :description="t('pages.sweep.whitelistEmpty')"
            class="morph-sweep__whitelist-empty"
          />
          <div v-for="entry in morphWhitelist" :key="entry" class="morph-sweep__whitelist-row">
            <span class="morph-sweep__whitelist-name" :title="entry">{{ entry }}</span>
            <NTag v-if="!hasVersion(entry)" type="warning" size="small">
              {{ t('pages.sweep.whitelistAnyVersionTag') }}
            </NTag>
            <NButton size="tiny" quaternary type="error" @click="removeWhitelistEntry(entry)">
              {{ t('pages.sweep.whitelistRemove') }}
            </NButton>
          </div>
        </div>
        <div class="morph-sweep__whitelist-footer">
          <span class="morph-sweep__muted">
            {{ t('pages.sweep.whitelistCount', { n: morphWhitelist.length }) }}
          </span>
          <div class="morph-sweep__actions">
            <NButton secondary @click="restoreDefaultWhitelist">
              {{ t('pages.sweep.whitelistRestore') }}
            </NButton>
            <NButton @click="showWhitelist = false">
              {{ t('pages.sweep.whitelistClose') }}
            </NButton>
          </div>
        </div>
      </div>
    </NModal>

    <!-- 变形明细 -->
    <NModal
      v-model:show="morphDetailOpen"
      preset="card"
      :title="
        t('pages.sweep.morphDetailTitle', {
          name: morphDetailRow?.fileName ?? ''
        })
      "
      style="width: 700px; max-width: 90vw"
    >
      <div class="morph-sweep__detail">
        <NAlert v-if="morphDetailError" type="warning" :bordered="false">
          {{ morphDetailError }}
        </NAlert>
        <template v-else>
          <div class="morph-sweep__detail-header">
            <span class="morph-sweep__muted">
              {{ t('pages.sweep.morphDetailFound', { n: filteredDetailItems.length }) }}
              <template v-if="filteredDetailItems.length !== morphDetailItems.length">
                {{ t('pages.sweep.morphDetailTotal', { n: morphDetailItems.length }) }}
              </template>
            </span>
            <div class="morph-sweep__filters">
              <NSelect
                v-model:value="morphDetailGender"
                :options="genderOptions"
                class="morph-sweep__detail-gender"
              />
              <NInput
                v-model:value="morphDetailSearch"
                clearable
                class="morph-sweep__detail-search"
                :placeholder="t('pages.sweep.morphDetailSearch')"
              />
            </div>
          </div>
          <NSpin :show="morphDetailLoading">
            <div class="morph-sweep__detail-list">
              <div v-for="item in filteredDetailItems" :key="item.relPath" class="morph-item">
                <div class="morph-item__main">
                  <div class="morph-item__name">
                    <NTag
                      size="small"
                      :type="genderTagType(item.gender)"
                      :bordered="false"
                      class="morph-item__gender"
                    >
                      {{ genderLabel(item.gender) }}
                    </NTag>
                    {{ item.name }}
                  </div>
                  <div class="morph-item__path">{{ item.relPath }}</div>
                </div>
                <div class="morph-item__size">{{ formatBytes(item.size) }}</div>
              </div>
            </div>
          </NSpin>
        </template>
      </div>
    </NModal>

    <!-- 重复详情 -->
    <NModal
      v-model:show="dupDetailOpen"
      preset="card"
      :title="t('pages.sweep.morphDupDetailTitle')"
      style="width: 800px; max-width: 90vw"
    >
      <div v-if="dupDetailGroup" class="morph-sweep__dup-detail">
        <div class="morph-sweep__dup-detail-header">
          <span class="morph-sweep__muted">{{ t('pages.sweep.morphDupNameLabel') }}</span>
          <span class="morph-sweep__dup-detail-name">{{ dupDetailGroup.displayName }}</span>
          <NTag size="small" :type="genderTagType(dupDetailGroup.gender)" :bordered="false">
            {{ genderLabel(dupDetailGroup.gender) }}
          </NTag>
          <NTag size="small" :type="dupDetailGroup.type === 'identical' ? 'success' : 'error'">
            {{
              dupDetailGroup.type === 'identical'
                ? t('pages.sweep.morphDupIdentical')
                : t('pages.sweep.morphDupConflict')
            }}
          </NTag>
        </div>

        <NAlert
          v-if="dupDetailGroup.type === 'conflict'"
          type="error"
          :show-icon="true"
          :bordered="false"
        >
          {{ t('pages.sweep.morphDupConflictWarning') }}
        </NAlert>
        <NAlert v-else type="success" :show-icon="true" :bordered="false">
          <div class="morph-sweep__alert-inline">
            <span>{{ t('pages.sweep.morphDupIdenticalHint') }}</span>
            <NButton @click="deepCheck(dupDetailGroup)">
              <template #icon
                ><NIcon><AppIcon name="search" /></NIcon
              ></template>
              {{ t('pages.sweep.morphDupDeepCheck') }}
            </NButton>
          </div>
        </NAlert>

        <div class="morph-sweep__variants">
          <div
            v-for="variant in dupVariantGroups"
            :key="variant.key"
            class="morph-sweep__variant-group"
          >
            <div v-if="dupDetailGroup.type === 'conflict'" class="morph-sweep__variant-header">
              <span class="morph-sweep__variant-title">
                {{ t('pages.sweep.morphDupVariantHeader', { crc: variant.crc }) }}
              </span>
              <span class="morph-sweep__muted">
                {{ t('pages.sweep.morphDupVariantFiles', { n: variant.occurrences.length }) }}
              </span>
            </div>
            <div
              v-for="occurrence in variant.occurrences"
              :key="occurrence.varPath"
              class="morph-sweep__occurrence"
              @click="openVarDrawer(occurrence.varPath)"
            >
              <NIcon :size="24" class="morph-sweep__muted"><AppIcon name="file" /></NIcon>
              <div class="morph-sweep__occ-main">
                <span class="morph-sweep__occ-filename" :title="occurrence.fileName">
                  {{ occurrence.fileName }}
                </span>
                <span class="morph-sweep__occ-filepath" :title="occurrence.varPath">
                  {{ occurrence.varPath }}
                </span>
              </div>
              <div class="morph-sweep__occ-meta">
                <span>{{ formatBytes(occurrence.size) }}</span>
                <span class="morph-sweep__crc">
                  {{
                    t('pages.sweep.morphDupCrc', {
                      crc: occurrence.crc.toString(16).toUpperCase()
                    })
                  }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </NModal>

    <VarDetailDrawer
      v-model:show="varDrawerOpen"
      :row="varDrawerRow"
      :collections="[]"
      :category-list="varDrawerRow?.categoryList ?? []"
      :owned-packages="varDrawerOwned"
      :dependencies="varDrawerDeps"
      :deps-loading="varDrawerDepsLoading"
      :dependents="varDrawerDependents"
      :required-by-presets="varDrawerRow?.requiredBy ?? 0"
      :thumbnail="varDrawerThumb"
      @delete="deleteFromVarDrawer"
      @rescan="rescanFromVarDrawer"
      @add-to-collection="onVarAddToCollection"
      @update:show="(value: boolean) => (varDrawerOpen = value)"
    />
  </div>
</template>

<style scoped>
.morph-sweep {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-height: 0;
}

.morph-sweep__tabs {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.morph-sweep__tabs :deep(.n-tabs-nav) {
  flex: none;
}

.morph-sweep__tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.morph-sweep__tabs :deep(.n-tab-pane) {
  height: 100%;
}

.morph-sweep__pane {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  padding-top: var(--vt-space-4);
  padding-right: var(--vt-space-1);
  overflow-y: auto;
}

.morph-sweep__options {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.morph-sweep__threshold-row,
.morph-sweep__actions,
.morph-sweep__filters,
.morph-sweep__progress-row,
.morph-sweep__list-header,
.morph-sweep__detail-header,
.morph-sweep__whitelist-add,
.morph-sweep__whitelist-row,
.morph-sweep__whitelist-footer,
.morph-sweep__dup-toolbar,
.morph-sweep__dup-detail-header {
  display: flex;
  align-items: center;
  gap: var(--vt-space-2);
}

.morph-sweep__progress-row,
.morph-sweep__list-header,
.morph-sweep__detail-header,
.morph-sweep__whitelist-footer,
.morph-sweep__dup-detail-header {
  justify-content: space-between;
}

.morph-sweep__threshold {
  width: 140px;
}

.morph-sweep__muted {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  opacity: 0.7;
}

.morph-sweep__progress {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.morph-sweep__empty {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: center;
  height: calc(100vh - 360px);
  text-align: center;
}

.morph-sweep__empty--scanning {
  gap: var(--vt-space-3);
}

.morph-sweep__empty-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.morph-sweep__empty-title,
.morph-sweep__scanning-title {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
}

.morph-sweep__scanning-title {
  font-size: 20px;
  font-weight: 500;
}

.morph-sweep__empty-hint {
  max-width: 760px;
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  opacity: 0.5;
}

.morph-sweep__spinner {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
}

.morph-sweep__spinner-icon {
  position: absolute;
  color: var(--vt-primary);
  opacity: 0.8;
}

.morph-sweep__dup-progress {
  width: 480px;
  max-width: 80vw;
}

.morph-sweep__list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.morph-sweep__list-header {
  flex-wrap: wrap;
  gap: var(--vt-space-4);
}

.morph-sweep__list-header--dup {
  justify-content: flex-start;
}

.morph-sweep__summary {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.morph-sweep__summary strong {
  color: var(--vt-text-primary);
}

.morph-sweep__filters {
  flex-wrap: wrap;
  justify-content: flex-end;
}

.morph-sweep__filter-preload {
  width: 130px;
}

.morph-sweep__filter-type {
  width: 120px;
}

.morph-sweep__filter-sort {
  width: 140px;
}

.morph-sweep__filter-search {
  width: 180px;
}

.morph-sweep__dup-type {
  width: 200px;
}

.morph-sweep__dup-gender {
  width: 160px;
}

.morph-sweep__dup-search {
  width: 200px;
}

.morph-sweep__pagination {
  display: flex;
  justify-content: flex-end;
  padding-top: var(--vt-space-2);
}

/* 结果行：对齐原版 `.morph-row` */
.morph-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  width: 100%;
  min-width: 0;
}

.morph-row__thumb {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.morph-row__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.morph-row__main {
  flex: 1;
  min-width: 0;
}

.morph-row__title {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  margin-bottom: 2px;
}

.morph-row__filename {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.morph-row__tag-strong {
  font-weight: 600;
}

.morph-row__path {
  display: block;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.55;
}

.morph-row__count {
  flex: none;
  min-width: 76px;
  text-align: right;
  white-space: nowrap;
}

.morph-row__count-num {
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
}

.morph-row__count-label {
  margin-top: 2px;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-primary);
  opacity: 0.55;
}

.morph-row__action {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
}

/* 重复变形列表行：对齐原版 `.morph-name` + 第二行 */
.morph-dup-row {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  width: 100%;
}

.morph-dup-row__main {
  flex: 1;
  min-width: 0;
}

.morph-dup-row__title {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
}

.morph-dup-row__name {
  max-width: 300px;
  overflow: hidden;
  font-size: 15px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.morph-dup-row__meta {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 2px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.morph-dup-row__identical,
.morph-dup-row__conflict {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}

.morph-dup-row__identical {
  color: #18a058;
}

.morph-dup-row__conflict {
  color: #d03050;
}

/* 变形明细：对齐原版 `.morph-item` */
.morph-item {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 6px 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.morph-item:last-child {
  border-bottom: none;
}

.morph-item__main {
  flex: 1;
  min-width: 0;
}

.morph-item__name {
  display: flex;
  align-items: center;
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
}

.morph-item__gender {
  margin-right: 6px;
}

.morph-item__path {
  margin-top: 2px;
  font-size: var(--vt-font-size-sm);
  opacity: 0.55;
}

.morph-item__size {
  flex: none;
  font-size: var(--vt-font-size-md);
  white-space: nowrap;
  opacity: 0.7;
}

.morph-sweep__detail-list {
  max-height: 50vh;
  overflow-y: auto;
}

.morph-sweep__detail-gender {
  width: 120px;
}

.morph-sweep__detail-search {
  width: 200px;
}

/* 重复详情：对齐原版 `.occurrence-item` / `.variant-group` */
.morph-sweep__dup-detail {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.morph-sweep__dup-detail-header {
  justify-content: flex-start;
  flex-wrap: wrap;
}

.morph-sweep__dup-detail-name {
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
}

.morph-sweep__alert-inline {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.morph-sweep__variants {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  max-height: 500px;
  padding-right: var(--vt-space-2);
  margin-top: var(--vt-space-4);
  overflow-y: auto;
}

.morph-sweep__variant-group {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.morph-sweep__variant-header {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding-bottom: 4px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--vt-divider);
}

.morph-sweep__variant-title {
  font-weight: 600;
}

.morph-sweep__occurrence {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 12px 16px;
  cursor: pointer;
  background: var(--vt-bg-modal);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-md);
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
}

.morph-sweep__occurrence:hover {
  background: var(--vt-bg-hover);
  border-color: var(--vt-primary);
}

.morph-sweep__occ-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.morph-sweep__occ-filename {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.morph-sweep__occ-filepath {
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.morph-sweep__occ-meta {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 4px;
  align-items: flex-end;
  min-width: 120px;
  font-size: var(--vt-font-size-md);
}

.morph-sweep__crc {
  font-family: monospace;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.morph-sweep__whitelist {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.morph-sweep__whitelist-intro {
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  line-height: 1.7;
}

.morph-sweep__success {
  color: #18a058;
}

.morph-sweep__warning {
  color: #f0a020;
}

.morph-sweep__whitelist-add :deep(.n-input) {
  flex: 1;
}

.morph-sweep__whitelist-list {
  max-height: 400px;
  overflow-y: auto;
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.morph-sweep__whitelist-empty {
  padding: 24px 0;
}

.morph-sweep__whitelist-row {
  padding: var(--vt-space-2) var(--vt-space-3);
  border-bottom: 1px solid var(--vt-divider);
}

.morph-sweep__whitelist-row:last-child {
  border-bottom: none;
}

.morph-sweep__whitelist-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
