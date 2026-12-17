<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NButtonGroup,
  NCheckbox,
  NIcon,
  NInput,
  NInputGroup,
  NList,
  NListItem,
  NModal,
  NPopconfirm,
  NPopover,
  NSelect,
  NSpin,
  NTabPane,
  NTabs,
  NSwitch,
  NTooltip,
  useDialog,
  useMessage
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import GameManageModal from '../../components/game/GameManageModal.vue'
import DemandPlanDrawer from '../../components/demand/DemandPlanDrawer.vue'
import DemandTransferModal from '../../components/demand/DemandTransferModal.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { STORE_KEY, type DemandSyncResult } from '@vamtidy/contracts'
import { BackupFormatError, parseDemandBackup, serializeDemandBackup } from '../../utils/backup'
import {
  loadDemand,
  matchDemandRules,
  queryPackages,
  resolveDemandPlanPaths,
  saveDemand,
  saveUsingPlans,
  type DemandGroupView,
  type DemandPlanView
} from '../../db/repositories'
import { formatRelativeTime, validateTransfer } from '../../utils/demand'
import { joinRoot } from '../../utils/path'

/**
 * 按需启动（原版 demand = 启动方案管理器）。
 *
 * 版面与 1.2.2 实测一致（1024 内容宽、1200×800）：
 * - 标题行：32px 标题 + 库根下拉 200 / 管理 56 / 转移文件 107 ··· 环境检查 180×28；
 * - 左栏 643：列头「方案列表」18/400 + 5 枚 46×34 图标按钮（自动选择/更多/备份/
 *   检查失效引用组/自动检查），次行 时间 80 + 升降序 46 ··· 搜索 80 + 新建方案/分组 142；
 * - 分组卡 643×63：标题（N）+ 全选 72 + 清除 38 ··· 方案 72 + 折叠 48，空态灰字；
 * - 右栏 309：列头「已选方案（N）」+ 生成链接 107 + 更多 46 ··· 全部取消 83，
 *   空态内嵌卡 309×64「在左侧选择方案」。
 *
 * 功能：方案/分组 CRUD、四类成员（VAR/预设/文件夹/合集）与自动规则、详情抽屉、
 * 勾选写 `demandUsingPlanTable`、生成链接 = 本地软链同步、自动同步/依赖分目录开关、
 * 自动执行（规则扫描并回写方案）、自动检查（清理失效引用）、备份/还原、转移引导。
 */

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

const groups = ref<DemandGroupView[]>([])
const plans = ref<DemandPlanView[]>([])
const selected = ref<Set<string>>(new Set())
const keyword = ref('')
const searchTerm = ref('')
const sortKey = ref<'time' | 'name' | 'type'>('time')
const sortDesc = ref(true)
const collapsed = ref<Set<string>>(new Set())
const loading = ref(false)
let loadSeq = 0
const syncing = ref(false)
const generating = ref(false)

const autoSync = ref(true)
const splitDepend = ref(false)
const autoExecute = ref(false)
const autoCheck = ref(true)
const lastSync = ref<DemandSyncResult | null>(null)

const showNew = ref(false)
const newTab = ref<'scheme' | 'group'>('scheme')
const newName = ref('')
const newGroupId = ref('')
const showGroupChange = ref(false)
const groupTarget = ref<DemandPlanView | null>(null)
const groupChangeValue = ref('')

const showGameManage = ref(false)
const showTransfer = ref(false)
const showDrawer = ref(false)
const drawerPlan = ref<DemandPlanView | null>(null)
const showBackup = ref(false)
const showSearch = ref(false)
const envIssues = ref<string[]>([])
const envChecked = ref(false)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

const ungroupedCount = computed(() => plans.value.filter((plan) => !plan.groupId).length)

const groupOptions = computed(() => [
  { label: t('pages.demand.ungrouped', { n: ungroupedCount.value }), value: '' },
  ...groups.value.map((group) => ({ label: group.name, value: group.id }))
])

const sortOptions = computed(() => [
  { label: t('pages.demand.time'), value: 'time' },
  { label: t('pages.demand.name'), value: 'name' },
  { label: t('pages.demand.type'), value: 'type' }
])

function relativeTime(createdAt: number): string {
  return formatRelativeTime(createdAt, Date.now(), {
    justNow: t('pages.dataStatistics.trends.justNow'),
    minutesAgo: t('pages.dataStatistics.trends.minutesAgo'),
    hoursAgo: t('pages.dataStatistics.trends.hoursAgo'),
    daysAgo: t('pages.dataStatistics.trends.daysAgo')
  })
}

/**
 * 分组 → 过滤并排序后的方案列表。
 *
 * 原实现由模板对每个分组重复调用 `plansOf(id)`（每渲染 G 次全量 filter+sort）；
 * 这里一次遍历生成 Map，模板直接读数组，复杂度从 O(G·P log P) 降到 O(P log P)。
 */
const plansByGroup = computed(() => {
  const q = searchTerm.value.trim().toLowerCase()
  const map = new Map<string, DemandPlanView[]>()
  for (const plan of plans.value) {
    if (q && !plan.name.toLowerCase().includes(q)) continue
    const key = plan.groupId ?? ''
    const bucket = map.get(key)
    if (bucket) bucket.push(plan)
    else map.set(key, [plan])
  }
  const desc = sortDesc.value ? -1 : 1
  for (const bucket of map.values()) {
    bucket.sort((a, b) => {
      const result =
        sortKey.value === 'name'
          ? a.name.localeCompare(b.name, 'zh-CN')
          : sortKey.value === 'type'
            ? String(a.type ?? '').localeCompare(String(b.type ?? ''))
            : a.createdAt - b.createdAt
      return result * desc
    })
  }
  return map
})

/** 左侧分组卡列表（含实时计数与组内方案，模板不再重复计算）。 */
const groupEntries = computed(() => {
  const ungrouped = plansByGroup.value.get('') ?? []
  return [
    {
      id: '',
      name: t('pages.demand.ungrouped', { n: ungroupedCount.value }),
      plans: ungrouped
    },
    ...groups.value.map((group) => {
      const list = plansByGroup.value.get(group.id) ?? []
      return {
        id: group.id,
        name: t('pages.demand.groupWithCount', { name: group.name, n: list.length }),
        plans: list
      }
    })
  ]
})

function plansOf(groupId: string): DemandPlanView[] {
  return plansByGroup.value.get(groupId) ?? []
}

const selectedPlans = computed(() => plans.value.filter((plan) => selected.value.has(plan.id)))

function applyDemandData(data: Awaited<ReturnType<typeof loadDemand>>): void {
  groups.value = data.groups
  plans.value = data.plans
  if (drawerPlan.value) {
    const fresh = data.plans.find((plan) => plan.id === drawerPlan.value?.id)
    if (fresh) drawerPlan.value = fresh
  }
  selected.value = new Set(data.usingPlanIds)
}

/**
 * 抽屉编辑后的轻量刷新：只重读方案/分组并同步「已选」，
 * 不再重复读配置键、全量失效检查与自动执行（此前每次抽屉动作都跑一遍）。
 */
async function refreshLists(): Promise<void> {
  const seq = ++loadSeq
  try {
    const data = await loadDemand(appStore.activeGameRoot)
    if (seq !== loadSeq) return
    applyDemandData(data)
    if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
  } catch (error) {
    if (seq === loadSeq) message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  try {
    const data = await loadDemand(appStore.activeGameRoot)
    if (seq !== loadSeq) return
    applyDemandData(data)
    const [sync, split, execute, check] = await Promise.all([
      api.store.get(STORE_KEY.demandAutoSync),
      api.store.get(STORE_KEY.demandSplitDepend),
      api.store.get(STORE_KEY.demandAutoExecute),
      api.store.get(STORE_KEY.demandAutoCheck)
    ])
    if (seq !== loadSeq) return
    if (typeof sync === 'boolean') autoSync.value = sync
    if (typeof split === 'boolean') splitDepend.value = split
    if (typeof execute === 'boolean') autoExecute.value = execute
    if (typeof check === 'boolean') autoCheck.value = check
    if (autoCheck.value) await checkReferences()
    if (seq !== loadSeq) return
    if (autoExecute.value) await runAutoExecute(true)
    if (seq !== loadSeq) return
    if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
  } catch (error) {
    if (seq === loadSeq) message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

/** 落库（方案 + 分组一起写：`saveDemand` 会删掉不在数组里的行）。 */
async function persist(): Promise<void> {
  try {
    await saveDemand(groups.value, plans.value)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

// ── 备份 / 还原（原版 592×329 「备份/还原方案数据」）────────────────
async function exportBackup(): Promise<void> {
  try {
    const content = serializeDemandBackup(
      groups.value.map((group) => ({ id: group.id, name: group.name })),
      plans.value.map((plan) => ({ ...plan }))
    )
    const saved = await api.path.saveTextFile('VaMTidy-方案备份.json', content)
    showBackup.value = false
    if (saved) message.success(t('pages.demand.backup.exported', { path: saved }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function importBackup(): Promise<void> {
  try {
    const picked = await api.path.selectFile([{ name: 'JSON', extensions: ['json'] }])
    if (!picked) return
    const text = await api.fs.readTextFile(picked)
    const merged = parseDemandBackup(text, { groups: groups.value, plans: plans.value })
    groups.value = merged.groups
    plans.value = merged.plans.map((plan) => ({ ...plan }))
    await persist()
    showBackup.value = false
    message.success(
      t('pages.demand.backup.imported', {
        plans: merged.plans.length,
        groups: merged.groups.length
      })
    )
  } catch (error) {
    const reason = error instanceof BackupFormatError ? error.message : String(error)
    message.error(t('pages.demand.backup.failed', { reason }))
  }
}

// ── 新建方案 / 分组（原版 500×364 `NewModal`，两个标签页）───────────
function openNew(tab: 'scheme' | 'group' = 'scheme', groupId = ''): void {
  newTab.value = tab
  newName.value = ''
  newGroupId.value = groupId
  showNew.value = true
}

async function createScheme(): Promise<void> {
  const name = newName.value.trim()
  if (!name) {
    message.warning(t('pages.demand.editor.nameRequired'))
    return
  }
  const now = Date.now()
  const plan: DemandPlanView = {
    id: `plan-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    groupId: newGroupId.value,
    createdAt: now,
    type: 'manual'
  }
  plans.value = [...plans.value, plan]
  await persist()
  showNew.value = false
  message.success(t('pages.demand.createSuccess'))
  drawerPlan.value = plan
  showDrawer.value = true
}

async function createGroup(): Promise<void> {
  const name = newName.value.trim()
  if (!name) {
    message.warning(t('pages.demand.editor.groupNameRequired'))
    return
  }
  const now = Date.now()
  groups.value = [
    ...groups.value,
    { id: `group-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name }
  ]
  await persist()
  showNew.value = false
  message.success(t('pages.demand.groupCreateSuccess'))
}

function toggleScheme(id: string): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  void persistUsing(next)
}

async function persistUsing(next: Set<string>): Promise<void> {
  selected.value = next
  try {
    await saveUsingPlans(appStore.activeGameRoot, [...next])
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function toggleCollapse(groupId: string): void {
  const next = new Set(collapsed.value)
  if (next.has(groupId)) next.delete(groupId)
  else next.add(groupId)
  collapsed.value = next
}

/** 分组头「全选」：只对当前分组的可见方案生效。 */
function selectGroup(groupId: string): void {
  const next = new Set(selected.value)
  for (const plan of plansOf(groupId)) next.add(plan.id)
  void persistUsing(next)
}

function clearGroup(groupId: string): void {
  const next = new Set(selected.value)
  for (const plan of plansOf(groupId)) next.delete(plan.id)
  void persistUsing(next)
}

function clearAll(): void {
  void persistUsing(new Set())
}

async function removePlan(plan: DemandPlanView): Promise<void> {
  plans.value = plans.value.filter((item) => item.id !== plan.id)
  const next = new Set(selected.value)
  next.delete(plan.id)
  await persistUsing(next)
  await persist()
  message.success(t('pages.demand.deleteSuccess'))
}

function askDelete(plan: DemandPlanView): void {
  dialog.warning({
    title: t('pages.demand.deleteTitle'),
    content: t('pages.demand.deleteConfirm'),
    positiveText: t('pages.demand.deleteConfirmButton'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => void removePlan(plan)
  })
}

function openGroupChange(plan: DemandPlanView): void {
  groupTarget.value = plan
  groupChangeValue.value = plan.groupId
  showGroupChange.value = true
}

async function submitGroupChange(): Promise<void> {
  const target = groupTarget.value
  if (!target) return
  plans.value = plans.value.map((plan) =>
    plan.id === target.id ? { ...plan, groupId: groupChangeValue.value } : plan
  )
  await persist()
  showGroupChange.value = false
  message.success(t('pages.demand.groupUpdated'))
}

function openDrawer(plan: DemandPlanView): void {
  drawerPlan.value = plan
  showDrawer.value = true
}

// ── 生成链接 = 本地软链同步 ────────────────────────────────────────
/**
 * 生成链接前必须先「转移文件」：VaM 会加载 `AddonPackages` 下的全部内容，
 * 只有把原有资源挪走、只留本仓管理的链接目录，按需启动才成立。
 * 原版同样以 `请先按说明转移游戏文件` 阻断。
 */
async function addonIsTransferred(): Promise<boolean> {
  const root = appStore.activeGameRoot
  if (!root) return false
  try {
    const entries = (await api.fs.readDir(joinRoot(root, 'AddonPackages'))) as {
      name: string
      isDirectory: boolean
    }[]
    return validateTransfer({
      addonEntries: entries,
      managedDirs: ['link-packages', 'link-folders', 'depend'],
      sourcePath: 'checked',
      sourceExists: true
    }).ok
  } catch {
    return false
  }
}

async function generateLink(): Promise<void> {
  if (selectedPlans.value.length === 0) return
  if (!(await addonIsTransferred())) {
    message.warning(t('pages.demand.needTransfer'))
    showTransfer.value = true
    return
  }
  generating.value = true
  try {
    const result = await syncLinks(false)
    if (!result) return
    if (!result.ok) {
      message.warning(t('pages.demand.needTransfer'))
      return
    }
    const names = selectedPlans.value.map((plan) => plan.name).join(',')
    const text = `VaM.exe -onDemand="${names}"`
    await navigator.clipboard.writeText(text).catch(() => undefined)
    message.success(text)
  } finally {
    generating.value = false
  }
}

async function syncLinks(silent: boolean): Promise<DemandSyncResult | null> {
  const root = appStore.activeGameRoot
  if (!root) {
    if (!silent) message.error(t('pages.demand.sync.noRoot'))
    return null
  }
  if (syncing.value) return lastSync.value
  syncing.value = true
  try {
    const varPaths: string[] = []
    const dependencyPaths: string[] = []
    const folderPaths: string[] = []
    const missing: string[] = []
    const planUpdates = new Map<string, DemandPlanView>()
    for (const plan of selectedPlans.value) {
      const paths = await resolveDemandPlanPaths(root, plan)
      varPaths.push(...paths.varPaths)
      dependencyPaths.push(...paths.dependencyPaths)
      folderPaths.push(...paths.folderPaths)
      missing.push(...paths.missingVarNames)
      const updated: DemandPlanView = {
        ...plan,
        ...(paths.presetVarNames.length > 0 ? { presetVarNames: paths.presetVarNames } : {}),
        ...(paths.varDependencyNames.length > 0
          ? { varDependencyNames: paths.varDependencyNames }
          : {}),
        ...(paths.presetDependencyNames.length > 0
          ? { presetDependencyNames: paths.presetDependencyNames }
          : {}),
        ...(paths.collectionDependencyNames.length > 0
          ? { collectionDependencyNames: paths.collectionDependencyNames }
          : {})
      }
      if (!updated.presetVarNames) delete updated.presetVarNames
      if (!updated.varDependencyNames) delete updated.varDependencyNames
      if (!updated.presetDependencyNames) delete updated.presetDependencyNames
      if (!updated.collectionDependencyNames) delete updated.collectionDependencyNames
      if (JSON.stringify(updated) !== JSON.stringify(plan)) planUpdates.set(plan.id, updated)
    }
    if (planUpdates.size > 0) {
      plans.value = plans.value.map((plan) => planUpdates.get(plan.id) ?? plan)
      await persist()
    }
    if (missing.length > 0 && !silent) {
      message.warning(t('pages.demand.sync.missingVars', { n: new Set(missing).size }))
    }
    const result = (await api.demand.syncLinks({
      gameRoot: root,
      varPaths: [...new Set(varPaths)],
      dependencyPaths: [...new Set(dependencyPaths)],
      folderPaths: [...new Set(folderPaths)],
      splitDepend: splitDepend.value
    })) as DemandSyncResult
    lastSync.value = result
    if (!result.ok) {
      const first = result.failed[0]
      const hint =
        first && ['EPERM', 'EACCES'].includes(first.code)
          ? t('pages.demand.sync.needAdmin')
          : first && first.code === 'ENOTSUP'
            ? t('pages.demand.sync.needNtfs')
            : ''
      if (!silent) {
        message.error(
          t('pages.demand.sync.failed', {
            n: result.failed.length,
            code: first?.code ?? '',
            hint
          })
        )
      }
    } else if (!silent) {
      message.success(
        t('pages.demand.sync.done', { linked: result.linked, skipped: result.skipped })
      )
    }
    return result
  } catch (error) {
    if (!silent) message.error(error instanceof Error ? error.message : String(error))
    return null
  } finally {
    syncing.value = false
    void loadEnv()
    if (autoSyncDirty) {
      autoSyncDirty = false
      if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
    }
  }
}

/** 自动同步合并窗口（400ms）：勾选/开关连点时只重建一次软链。 */
const AUTO_SYNC_DELAY_MS = 400
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null
let autoSyncDirty = false

function scheduleAutoSync(): void {
  if (autoSyncTimer) clearTimeout(autoSyncTimer)
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null
    void runAutoSync()
  }, AUTO_SYNC_DELAY_MS)
}

async function runAutoSync(): Promise<void> {
  if (syncing.value) {
    autoSyncDirty = true
    return
  }
  await syncLinks(true)
}

async function setAutoSync(value: boolean): Promise<void> {
  autoSync.value = value
  await api.store.set(STORE_KEY.demandAutoSync, value).catch(() => undefined)
  if (value && selected.value.size > 0) scheduleAutoSync()
}

async function setSplitDepend(value: boolean): Promise<void> {
  splitDepend.value = value
  await api.store.set(STORE_KEY.demandSplitDepend, value).catch(() => undefined)
  if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
}

async function setAutoExecute(value: boolean): Promise<void> {
  autoExecute.value = value
  await api.store.set(STORE_KEY.demandAutoExecute, value).catch(() => undefined)
  if (value) await runAutoExecute(false)
}

async function setAutoCheck(value: boolean): Promise<void> {
  autoCheck.value = value
  await api.store.set(STORE_KEY.demandAutoCheck, value).catch(() => undefined)
  if (value) await checkReferences()
}

// ── 自动执行：按规则扫描新包并回写方案 ────────────────────────────
async function runAutoExecute(silent: boolean): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  try {
    const packages = await queryPackages(root, { requiredBy: false, sorted: false })
    const rows = packages.map((pkg) => ({
      filename: pkg.fileName.replace(/\.var$/i, ''),
      filepath: pkg.filePath
    }))
    let changed = 0
    const next = plans.value.map((plan) => {
      if (!plan.rules || plan.rules.length === 0) return plan
      const matched = matchDemandRules(plan.rules, rows)
      if (matched.length === 0) return plan
      const current = plan.varNames ?? []
      const merged = [...current]
      for (const name of matched) if (!merged.includes(name)) merged.push(name)
      if (merged.length === current.length) return plan
      changed += 1
      return { ...plan, varNames: merged }
    })
    if (changed > 0) {
      plans.value = next
      await persist()
    }
    if (!silent) message.success(t('pages.demand.autoSelectDone', { n: changed }))
  } catch (error) {
    if (!silent) message.error(error instanceof Error ? error.message : String(error))
  }
}

function askAutoSelect(): void {
  dialog.warning({
    title: t('pages.demand.autoSelect'),
    content: t('pages.demand.autoSelectConfirm'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => void runAutoExecute(false)
  })
}

// ── 自动检查：清理失效引用 ────────────────────────────────────────
async function checkReferences(): Promise<number> {
  const root = appStore.activeGameRoot
  if (!root) return 0
  try {
    const packages = await queryPackages(root, { requiredBy: false, sorted: false })
    const installed = new Set(packages.map((pkg) => pkg.fileName.toLowerCase()))
    let changed = 0
    const next: DemandPlanView[] = []
    for (const plan of plans.value) {
      const vars = (plan.varNames ?? []).filter((name) => installed.has(name.toLowerCase()))
      const missingPresets: string[] = []
      for (const preset of plan.presetPaths ?? []) {
        const exists = await api.fs.exists(preset).catch(() => false)
        if (!exists) missingPresets.push(preset)
      }
      const folders: string[] = []
      for (const folder of plan.folderPaths ?? []) {
        const exists = await api.fs.exists(folder).catch(() => false)
        if (exists) folders.push(folder)
      }
      const varChanged = vars.length !== (plan.varNames ?? []).length
      const presetChanged = missingPresets.length !== (plan.presetPaths ?? []).length
      const folderChanged = folders.length !== (plan.folderPaths ?? []).length
      if (!varChanged && !presetChanged && !folderChanged) {
        next.push(plan)
        continue
      }
      changed += 1
      const updated: DemandPlanView = { ...plan }
      if (vars.length > 0) updated.varNames = vars
      else delete updated.varNames
      const keptPresets = (plan.presetPaths ?? []).filter((path) => !missingPresets.includes(path))
      if (keptPresets.length > 0) updated.presetPaths = keptPresets
      else delete updated.presetPaths
      if (folders.length > 0) updated.folderPaths = folders
      else delete updated.folderPaths
      next.push(updated)
    }
    if (changed > 0) {
      plans.value = next
      await persist()
    }
    return changed
  } catch {
    return 0
  }
}

async function runCheckReferences(): Promise<void> {
  const changed = await checkReferences()
  message.success(t('pages.demand.checkRefsDone', { n: changed }))
}

// ── 环境检查（原版 popover：管理员 / NTFS / 资源是否已转移）────────
async function loadEnv(): Promise<void> {
  const issues: string[] = []
  const root = appStore.activeGameRoot
  try {
    const admin = await api.system.checkAdmin()
    if (admin === false) issues.push('admin')
  } catch {
    issues.push('admin')
  }
  if (!root) {
    issues.push('ntfs')
  } else {
    try {
      const ntfs = await api.system.checkNtfs(root)
      if (ntfs === false) issues.push('ntfs')
    } catch {
      // 探测失败不阻断
    }
    try {
      const entries = (await api.fs.readDir(joinRoot(root, 'AddonPackages'))) as {
        name: string
        isDirectory: boolean
      }[]
      const managed = new Set(['link-packages', 'link-folders', 'depend'])
      const leftovers = entries.filter(
        (entry) => !entry.isDirectory || !managed.has(entry.name.toLowerCase())
      )
      if (leftovers.length > 0) issues.push('transfer')
    } catch {
      issues.push('transfer')
    }
  }
  envIssues.value = issues
  envChecked.value = true
}

const envItems = computed(() => [
  {
    key: 'admin',
    ok: !envIssues.value.includes('admin'),
    okText: t('pages.demand.envOkAdmin'),
    failText: t('pages.demand.envFailAdmin'),
    failHint: t('pages.demand.envFailAdminHint')
  },
  {
    key: 'ntfs',
    ok: !envIssues.value.includes('ntfs'),
    okText: t('pages.demand.envOkNtfs'),
    failText: t('pages.demand.envFailNtfs'),
    failHint: t('pages.demand.envFailNtfsHint')
  },
  {
    key: 'transfer',
    ok: !envIssues.value.includes('transfer'),
    okText: t('pages.demand.envOkTransferred'),
    failText: t('pages.demand.envFailNotTransferred'),
    failHint: t('pages.demand.envFailNotTransferredHint')
  }
])

// ── 搜索弹窗（原版 400×122）──────────────────────────────────────
function openSearch(): void {
  showSearch.value = true
  keyword.value = searchTerm.value
}

function applySearch(): void {
  searchTerm.value = keyword.value
  showSearch.value = false
}

function clearSearch(): void {
  keyword.value = ''
  searchTerm.value = ''
  showSearch.value = false
}

onMounted(() => {
  void load()
  void loadEnv()
})

/**
 * 原版「自动执行」由资源库更新事件驱动；本仓没有主进程推送的事件总线，
 * 但状态条同步状态是唯一事实源。页面打开期间同步从非空闲回到空闲时，
 * 重新按规则回写一次，避免必须手动刷新才能把新包并入方案。
 */
watch(
  () => appStore.syncState.phase,
  (next, prev) => {
    if (prev !== 'idle' && next === 'idle' && autoExecute.value) {
      void runAutoExecute(true)
    }
  }
)

onUnmounted(() => {
  if (autoSyncTimer) clearTimeout(autoSyncTimer)
  autoSyncTimer = null
})

watch(
  () => appStore.activeGameRoot,
  (next, prev) => {
    if (next !== prev) void load()
  }
)

watch(
  () => [...selected.value].sort().join('|'),
  () => {
    if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
  }
)

/** 抽屉里改完方案后刷新列表（名称/成员数）；只重读方案数据，不重跑整页初始化。 */
function onDrawerChanged(): void {
  void refreshLists()
}

function onDrawerDeleted(id: string): void {
  const plan = plans.value.find((item) => item.id === id)
  if (plan) void removePlan(plan)
}
</script>

<template>
  <section class="demand">
    <header class="demand__top">
      <PageTitle :title="t('pages.demand.title')" />
      <div class="demand__top-actions">
        <NSelect
          v-model:value="appStore.activeGameRoot"
          class="demand__root"
          :options="appStore.gameRoots.map((path) => ({ label: path, value: path }))"
          :placeholder="t('pages.start.noRoot')"
          :disabled="appStore.gameRoots.length === 0"
        />
        <NButton @click="showGameManage = true">{{ t('pages.demand.manage') }}</NButton>
        <NButton :disabled="!hasRoot" @click="showTransfer = true">
          <template #icon
            ><NIcon :size="18"><AppIcon name="export" /></NIcon
          ></template>
          {{ t('pages.demand.moveFiles') }}
        </NButton>
      </div>
      <NPopover trigger="click" placement="bottom-end" :style="{ width: '396px' }">
        <template #trigger>
          <NButton
            class="demand__env"
            size="small"
            :type="envChecked && envIssues.length > 0 ? 'error' : 'success'"
            :secondary="envChecked && envIssues.length > 0"
            @click="loadEnv"
          >
            <template #icon
              ><NIcon :size="18">
                <AppIcon :name="envIssues.length > 0 ? 'closeCircle' : 'checkCircle'" />
              </NIcon>
            </template>
            {{
              envIssues.length > 0
                ? t('pages.demand.envCheckIssues', { n: envIssues.length })
                : t('pages.demand.envCheckOk')
            }}
          </NButton>
        </template>
        <div class="env-list">
          <div
            v-for="item in envItems"
            :key="item.key"
            class="env-item"
            :class="{ 'env-item--ok': item.ok }"
          >
            <NIcon :size="16">
              <AppIcon :name="item.ok ? 'checkCircle' : 'closeCircle'" />
            </NIcon>
            <div class="env-item__body">
              <span class="env-item__title">{{ item.ok ? item.okText : item.failText }}</span>
              <span v-if="!item.ok" class="env-item__hint">{{ item.failHint }}</span>
            </div>
          </div>
        </div>
      </NPopover>
    </header>

    <div class="demand__body">
      <!-- 左：方案列表 -->
      <section class="demand__col">
        <div class="demand__card-head">
          <h2 class="demand__card-title">{{ t('pages.demand.schemeList') }}</h2>
          <span v-if="autoCheck" class="demand__badge">{{ t('pages.demand.autoChecked') }}</span>
          <div class="demand__card-spacer" />
          <NPopconfirm @positive-click="askAutoSelect">
            <template #trigger>
              <NTooltip trigger="hover" :delay="300">
                <template #trigger>
                  <NButton class="demand__icon-btn" :aria-label="t('pages.demand.autoSelect')">
                    <template #icon
                      ><NIcon :size="18"><AppIcon name="bolt" /></NIcon
                    ></template>
                  </NButton>
                </template>
                {{ t('pages.demand.autoSelectTooltip') }}
              </NTooltip>
            </template>
            {{ t('pages.demand.autoSelectConfirm') }}
          </NPopconfirm>
          <NPopover trigger="click" placement="bottom" :style="{ width: '320px' }">
            <template #trigger>
              <NButton class="demand__icon-btn" :aria-label="t('pages.demand.moreActions')">
                <template #icon
                  ><NIcon :size="18"><AppIcon name="more" /></NIcon
                ></template>
              </NButton>
            </template>
            <div class="demand__popover">
              <div class="demand__popover-row">
                <span class="demand__popover-label">{{ t('pages.demand.autoExecute') }}</span>
                <NSwitch :value="autoExecute" size="small" @update:value="setAutoExecute">
                  <template #checked>{{ t('common.on') }}</template>
                  <template #unchecked>{{ t('common.off') }}</template>
                </NSwitch>
              </div>
              <p class="demand__popover-hint">{{ t('pages.demand.autoExecuteHint') }}</p>
            </div>
          </NPopover>
          <NButton
            class="demand__icon-btn"
            :aria-label="t('pages.demand.backupTip')"
            @click="showBackup = true"
          >
            <template #icon
              ><NIcon :size="18"><AppIcon name="cloud" /></NIcon
            ></template>
          </NButton>
          <NButtonGroup>
            <NTooltip trigger="hover" :delay="300">
              <template #trigger>
                <NButton class="demand__icon-btn" :loading="loading" @click="runCheckReferences">
                  <template #icon
                    ><NIcon :size="18"><AppIcon name="refresh" /></NIcon
                  ></template>
                </NButton>
              </template>
              {{ autoCheck ? t('pages.demand.checkRefsTip') : t('pages.demand.checkRefsOffTip') }}
            </NTooltip>
            <NPopover trigger="click" placement="bottom" :style="{ width: '320px' }">
              <template #trigger>
                <NButton class="demand__icon-btn" :aria-label="t('pages.demand.autoCheck')">
                  <template #icon
                    ><NIcon :size="18"><AppIcon name="settings" /></NIcon
                  ></template>
                </NButton>
              </template>
              <div class="demand__popover">
                <div class="demand__popover-row">
                  <span class="demand__popover-label">{{ t('pages.demand.autoCheck') }}</span>
                  <NSwitch :value="autoCheck" size="small" @update:value="setAutoCheck">
                    <template #checked>{{ t('common.on') }}</template>
                    <template #unchecked>{{ t('common.off') }}</template>
                  </NSwitch>
                </div>
                <p class="demand__popover-hint">{{ t('pages.demand.autoCheckHint') }}</p>
              </div>
            </NPopover>
          </NButtonGroup>
        </div>

        <div class="demand__toolbar">
          <NInputGroup class="demand__sort-group">
            <NSelect v-model:value="sortKey" class="demand__sort" :options="sortOptions" />
            <NTooltip trigger="hover" :delay="300">
              <template #trigger>
                <NButton
                  class="demand__sort-btn"
                  :aria-label="t('pages.demand.sortToggle')"
                  @click="sortDesc = !sortDesc"
                >
                  <template #icon>
                    <NIcon :size="18"><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon>
                  </template>
                </NButton>
              </template>
              {{ sortDesc ? t('pages.demand.sortOrder') : t('pages.demand.sortOrderAsc') }}
            </NTooltip>
          </NInputGroup>
          <div class="demand__spacer" />
          <NButton @click="openSearch">
            <template #icon
              ><NIcon :size="18"><AppIcon name="search" /></NIcon
            ></template>
            {{ t('pages.demand.search') }}
          </NButton>
          <NButton type="primary" @click="openNew('scheme')">
            <template #icon
              ><NIcon :size="18"><AppIcon name="add" /></NIcon
            ></template>
            {{ t('pages.demand.newScheme') }}
          </NButton>
        </div>

        <NSpin :show="loading" class="demand__groups-wrap">
          <div class="demand__groups">
            <div v-for="entry in groupEntries" :key="entry.id" class="demand-card">
              <div class="demand-card__head">
                <span class="demand-card__name">{{ entry.name }}</span>
                <NButtonGroup>
                  <NButton size="small" @click="selectGroup(entry.id)">
                    <template #icon
                      ><NIcon :size="12"><AppIcon name="selectCircle" /></NIcon
                    ></template>
                    {{ t('pages.demand.selectAll') }}
                  </NButton>
                  <NButton
                    size="small"
                    :disabled="entry.plans.every((plan) => !selected.has(plan.id))"
                    :aria-label="t('pages.demand.clearSelection')"
                    @click="clearGroup(entry.id)"
                  >
                    <template #icon
                      ><NIcon :size="12"><AppIcon name="close" /></NIcon
                    ></template>
                  </NButton>
                </NButtonGroup>
                <div class="demand__spacer" />
                <NButton size="small" @click="openNew('scheme', entry.id)">
                  <template #icon
                    ><NIcon :size="18"><AppIcon name="add" /></NIcon
                  ></template>
                  {{ t('pages.demand.scheme') }}
                </NButton>
                <NButton size="small" @click="toggleCollapse(entry.id)">
                  {{
                    collapsed.has(entry.id) ? t('pages.demand.expand') : t('pages.demand.collapse')
                  }}
                </NButton>
              </div>
              <p v-if="entry.plans.length === 0" class="demand-card__empty">
                {{ t('pages.demand.emptyGroup') }}
              </p>
              <NList v-else-if="!collapsed.has(entry.id)" hoverable clickable>
                <NListItem v-for="plan in entry.plans" :key="plan.id" class="demand-plan">
                  <div class="demand-plan__main">
                    <div class="demand-plan__left">
                      <NCheckbox
                        :checked="selected.has(plan.id)"
                        :aria-label="plan.name"
                        @update:checked="() => toggleScheme(plan.id)"
                      />
                      <span class="demand-plan__name">{{ plan.name }}</span>
                      <span class="demand-plan__time">{{ relativeTime(plan.createdAt) }}</span>
                    </div>
                    <div class="demand-plan__actions">
                      <NButton size="small" @click.stop="openDrawer(plan)">
                        {{ t('pages.demand.detail') }}
                      </NButton>
                      <NButton size="small" @click.stop="openGroupChange(plan)">
                        {{ t('pages.demand.group') }}
                      </NButton>
                      <NButton size="small" @click.stop="askDelete(plan)">
                        {{ t('pages.demand.delete') }}
                      </NButton>
                    </div>
                  </div>
                </NListItem>
              </NList>
            </div>
          </div>
        </NSpin>
      </section>

      <!-- 右：已选方案 -->
      <section class="demand__col demand__col--picked">
        <div class="demand__card-head">
          <h2 class="demand__card-title">
            {{ t('pages.demand.selectedSchemes', { n: selectedPlans.length }) }}
          </h2>
          <span v-if="autoSync && selectedPlans.length > 0" class="demand__badge demand__badge--ok">
            {{ t('pages.demand.autoSynced') }}
          </span>
          <div class="demand__card-spacer" />
        </div>
        <div class="demand__picked-actions">
          <NButton
            type="primary"
            :disabled="selectedPlans.length === 0"
            :loading="generating"
            @click="generateLink"
          >
            <template #icon
              ><NIcon :size="18"><AppIcon name="link" /></NIcon
            ></template>
            {{ t('pages.demand.generateLink') }}
          </NButton>
          <NPopover trigger="click" placement="bottom-start" :style="{ width: '360px' }">
            <template #trigger>
              <NButton class="demand__icon-btn" :aria-label="t('pages.demand.moreActions')">
                <template #icon
                  ><NIcon :size="18"><AppIcon name="more" /></NIcon
                ></template>
              </NButton>
            </template>
            <div class="demand__popover">
              <div class="demand__popover-row">
                <span class="demand__popover-label">{{ t('pages.demand.autoSync') }}</span>
                <NSwitch :value="autoSync" size="small" @update:value="setAutoSync">
                  <template #checked>{{ t('common.on') }}</template>
                  <template #unchecked>{{ t('common.off') }}</template>
                </NSwitch>
              </div>
              <p class="demand__popover-hint">{{ t('pages.demand.autoSyncHint') }}</p>
              <div class="demand__popover-row">
                <span class="demand__popover-label">{{ t('pages.demand.splitDepend') }}</span>
                <NSwitch :value="splitDepend" size="small" @update:value="setSplitDepend">
                  <template #checked>{{ t('common.on') }}</template>
                  <template #unchecked>{{ t('common.off') }}</template>
                </NSwitch>
              </div>
              <p class="demand__popover-hint">{{ t('pages.demand.splitDependHint') }}</p>
            </div>
          </NPopover>
          <div class="demand__spacer" />
          <NButton :disabled="selectedPlans.length === 0" @click="clearAll">
            {{ t('pages.demand.clearAll') }}
          </NButton>
        </div>

        <NList v-if="selectedPlans.length > 0" hoverable class="demand__picked-list">
          <NListItem v-for="plan in selectedPlans" :key="plan.id">
            <div class="demand-plan__main">
              <div class="demand-plan__left">
                <span class="demand-plan__name">{{ plan.name }}</span>
              </div>
              <div class="demand-plan__actions">
                <NButton size="small" @click="openDrawer(plan)">
                  {{ t('pages.demand.detail') }}
                </NButton>
                <NButton size="small" @click="toggleScheme(plan.id)">
                  {{ t('pages.demand.remove') }}
                </NButton>
              </div>
            </div>
          </NListItem>
        </NList>
        <div v-else class="demand__picked-empty">
          <span>{{ t('pages.demand.pickLeft') }}</span>
        </div>
      </section>
    </div>

    <!-- 新建方案 / 分组（500×364，两标签） -->
    <NModal
      v-model:show="showNew"
      preset="card"
      :title="t('pages.demand.newTitle')"
      style="width: 500px"
    >
      <NTabs v-model:value="newTab" type="line">
        <NTabPane name="scheme" :tab="t('pages.demand.newSchemeTab')">
          <div class="demand__form">
            <label class="demand__label">{{ t('pages.demand.schemeName') }}</label>
            <NInput
              key="new-scheme"
              v-model:value="newName"
              :maxlength="30"
              show-count
              autofocus
              :placeholder="t('pages.demand.schemeNamePlaceholder')"
            />
            <label class="demand__label">{{ t('pages.demand.belongGroup') }}</label>
            <NSelect v-model:value="newGroupId" :options="groupOptions" />
          </div>
        </NTabPane>
        <NTabPane name="group" :tab="t('pages.demand.newGroupTab')">
          <div class="demand__form">
            <label class="demand__label">{{ t('pages.demand.groupName') }}</label>
            <NInput
              key="new-group"
              v-model:value="newName"
              :maxlength="15"
              show-count
              :placeholder="t('pages.demand.groupNamePlaceholder')"
            />
          </div>
        </NTabPane>
      </NTabs>
      <template #footer>
        <div class="demand__modal-footer">
          <NButton size="small" @click="showNew = false">{{ t('common.cancel') }}</NButton>
          <NButton v-if="newTab === 'scheme'" size="small" type="primary" @click="createScheme">
            {{ t('pages.demand.confirmCreateScheme') }}
          </NButton>
          <NButton v-else size="small" type="primary" @click="createGroup">
            {{ t('pages.demand.confirmCreateGroup') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 更改方案分组（500×226） -->
    <NModal
      v-model:show="showGroupChange"
      preset="card"
      :title="t('pages.demand.editor.changeGroupTitle')"
      style="width: 500px"
    >
      <div class="demand__form">
        <label class="demand__label">{{ t('pages.demand.editor.changeGroupLabel') }}</label>
        <NSelect v-model:value="groupChangeValue" :options="groupOptions" />
      </div>
      <template #footer>
        <div class="demand__modal-footer">
          <NButton size="small" @click="showGroupChange = false">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" @click="submitGroupChange">
            {{ t('common.confirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 搜索方案名（400×122） -->
    <NModal
      v-model:show="showSearch"
      preset="card"
      :title="t('pages.demand.searchTitle')"
      style="width: 400px"
    >
      <NInput
        v-model:value="keyword"
        :placeholder="t('pages.demand.searchPlaceholder')"
        autofocus
        @keydown.enter="applySearch"
      />
      <template #footer>
        <div class="demand__modal-footer">
          <NButton v-if="searchTerm" size="small" @click="clearSearch">
            {{ t('pages.demand.clearSelection') }}
          </NButton>
          <NButton size="small" type="primary" @click="applySearch">
            {{ t('pages.demand.search') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 备份/还原（592×329） -->
    <NModal
      v-model:show="showBackup"
      preset="card"
      :title="t('pages.demand.backupTitle')"
      style="width: 592px"
    >
      <div class="demand__backup">
        <p>{{ t('pages.demand.backupIntro') }}</p>
        <div class="demand__backup-row">
          <NButton @click="exportBackup">{{ t('pages.demand.backupExport') }}</NButton>
          <span>{{ t('pages.demand.backupExportHint') }}</span>
        </div>
        <div class="demand__backup-row">
          <NButton @click="importBackup">{{ t('pages.demand.backupImport') }}</NButton>
          <span>{{ t('pages.demand.backupImportHint') }}</span>
        </div>
        <p class="demand__backup-warning">{{ t('pages.demand.backupWarning') }}</p>
      </div>
      <template #footer>
        <div class="demand__modal-footer">
          <NButton size="small" @click="showBackup = false">{{ t('common.cancel') }}</NButton>
        </div>
      </template>
    </NModal>

    <GameManageModal v-model:show="showGameManage" @changed="load" />

    <DemandTransferModal
      v-model:show="showTransfer"
      :root="appStore.activeGameRoot"
      @transferred="loadEnv"
    />

    <DemandPlanDrawer
      v-model:show="showDrawer"
      :plan="drawerPlan"
      :root="appStore.activeGameRoot"
      @changed="onDrawerChanged"
      @deleted="onDrawerDeleted"
    />
  </section>
</template>

<style scoped>
.demand {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.demand__top {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--vt-space-2) var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.demand__top-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2) var(--vt-space-3);
  align-items: center;
}

.demand__root {
  width: 200px;
}

.demand__env {
  margin-left: auto;
}

/* 主体：原版 n-grid 643 : 309（gap 24），列头在卡外 */
.demand__body {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 643fr) minmax(280px, 309fr);
  gap: 24px;
  min-height: 0;
}

.demand__col {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  min-height: 0;
}

.demand__card-head {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  min-height: 34px;
}

.demand__card-title {
  margin: 0;
  font-size: 18px;
  font-weight: 400;
  line-height: 1.6;
}

.demand__card-spacer,
.demand__spacer {
  flex: 1;
}

.demand__badge {
  padding: 1px 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--vt-text-secondary);
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: 2px;
}

.demand__badge--ok {
  color: var(--vt-success);
  border-color: color-mix(in srgb, var(--vt-success) 40%, transparent);
}

.demand__icon-btn {
  width: 46px;
  height: 34px;
}

.demand__toolbar {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
}

.demand__sort-group {
  width: 126px;
}

.demand__sort {
  width: 80px;
}

.demand__sort-btn {
  width: 46px;
}

.demand__groups-wrap {
  flex: 1;
  min-height: 0;
}

.demand__groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  overflow: auto;
}

/* 分组卡：原版 643×63，内距 16 12 0 16 */
.demand-card {
  flex: none;
  padding: 16px 12px 0 16px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.demand-card__head {
  display: flex;
  gap: 12px;
  align-items: center;
  min-height: 28px;
}

.demand-card__name {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.demand-card__empty {
  margin: 0 16px;
  padding: 0 0 14px;
  font-size: var(--vt-font-size-base);
  line-height: 1.4;
  color: var(--vt-text-primary);
  opacity: 0.5;
}

.demand-plan__main {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  justify-content: space-between;
  width: 100%;
}

.demand-plan__left {
  display: flex;
  flex: 1;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.demand-plan__name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.demand-plan__time {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  opacity: 0.5;
}

.demand-plan__actions {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: center;
}

.demand__picked-actions {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
}

.demand__picked-list {
  flex: none;
}

/* 右栏空态：内嵌卡 309×64，居中一行灰字 */
.demand__picked-empty {
  display: grid;
  place-items: center;
  min-height: 64px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.demand__picked-empty span {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.demand__popover {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.demand__popover-row {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.demand__popover-label {
  font-size: var(--vt-font-size-base);
  font-weight: 500;
}

.demand__popover-hint {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.demand__form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
}

.demand__label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.demand__modal-footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.demand__backup {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: var(--vt-font-size-base);
}

.demand__backup p {
  margin: 0;
}

.demand__backup-row {
  display: flex;
  gap: 12px;
  align-items: center;
}

.demand__backup-row span {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.demand__backup-warning {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-warning);
}

/* 环境检查 popover */
.env-list {
  display: flex;
  flex-direction: column;
}

.env-item {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  padding: 8px 0;
  color: var(--vt-error);
}

.env-item--ok {
  color: var(--vt-success);
}

.env-item__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.env-item__title {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.env-item__hint {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
