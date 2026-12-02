<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NInput,
  NInputNumber,
  NRadioButton,
  NRadioGroup,
  NTabPane,
  NTabs,
  NTag,
  useDialog,
  useMessage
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
  queryPackages,
  type StaleVersionEntry,
  type UnusedPackageEntry
} from '../../db/repositories'
import {
  buildClassifyPlan,
  collectClassifyInputs,
  type ClassifyScanProgress
} from '../../utils/classify-plan'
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
const activeTab = ref<'duplicate' | 'unused' | 'old' | 'morph' | 'classify'>('duplicate')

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
/** O-4：变形扫描进度（逐包串行，done/total + 当前包名）。 */
const morphProgress = ref<{ done: number; total: number; current: string } | null>(null)

const morphPercent = computed(() => {
  const progress = morphProgress.value
  if (!progress || progress.total === 0) return null
  return Math.round((progress.done / progress.total) * 100)
})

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
    morphProgress.value = { done: 0, total: candidates.length, current: candidates[0]?.fileName ?? '' }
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
  const threshold =
    typeof classifyThreshold.value === 'number' ? classifyThreshold.value : 0.8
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
  if (classifyDetail.value && !plan.categories.some((entry) => entry.category === classifyDetail.value)) {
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
      message.warning(
        t('pages.sweep.classifyLedgerWarning', { message: result.ledgerWarning })
      )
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
    classifyLedger.value =
      parsed?.version === 1 && Array.isArray(parsed.moves) ? parsed : null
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
        message.warning(
          t('pages.sweep.classifyUndoBlocked', { n: blocked + missing })
        )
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
  if (tab === 'old' && stale.value.length === 0 && !staleLoading.value) void loadStale()
  if (tab === 'unused' && unused.value.length === 0 && !unusedLoading.value) void loadUnused()
  if (tab === 'classify') void loadClassifyLedger()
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
      <NTabPane name="classify">
        <template #tab>{{ t('pages.sweep.tabClassify') }}</template>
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
      >
        <template #action>
          <NButton type="primary" @click="router.push('/resources/libraryDir')">
            {{ t('pages.sweep.goLibrary') }}
          </NButton>
        </template>
      </EmptyState>
      <!-- 数据为空时工具条的「刷新」就在同一屏，空态只说明原因，不再放重复按钮 -->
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
      >
        <template #action>
          <NButton type="primary" @click="router.push('/resources/libraryDir')">
            {{ t('pages.sweep.goLibrary') }}
          </NButton>
        </template>
      </EmptyState>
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

      <TaskProgress
        v-if="morphRunning && morphProgress"
        :percent="morphPercent"
        :done="morphProgress.done"
        :total="morphProgress.total"
        :current="morphProgress.current"
        :label="t('pages.sweep.morphScanning')"
        :stoppable="false"
        class="sweep__morph-progress"
      />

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
      >
        <template #action>
          <NButton type="primary" @click="router.push('/resources/libraryDir')">
            {{ t('pages.sweep.goLibrary') }}
          </NButton>
        </template>
      </EmptyState>
      <EmptyState
        v-else
        :description="t('pages.sweep.morphEmpty')"
        :hint="t('pages.sweep.morphEmptyHint')"
      />
    </SplitPageLayout>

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
            <NButton
              text
              size="tiny"
              @click="classifyDetail = classifyDetail === category.category ? null : category.category"
            >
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

</style>
