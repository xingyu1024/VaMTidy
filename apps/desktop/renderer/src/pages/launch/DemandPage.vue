<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NInput,
  NModal,
  NPopover,
  NSelect,
  NSwitch,
  NTooltip,
  useMessage,
  NDropdown,
  NIcon
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import Panel from '../../components/common/Panel.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { STORE_KEY, type DemandSyncResult } from '@vamtidy/contracts'
import { BackupFormatError, parseDemandBackup, serializeDemandBackup } from '../../utils/backup'
import {
  loadDemand,
  queryPackages,
  resolveDemandPlanPaths,
  saveDemand,
  saveUsingPlans
} from '../../db/repositories'
import { formatDate } from '../../utils/format'

/**
 * 按需启动（原版 demand = 启动方案管理器）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-30）：标题行（标题 + 库根下拉 200px +
 * 管理 + 转移文件 ······ 环境检查胶囊），主体 `653 : 315` 两栏 ——
 * 左「方案列表」卡（时间排序 + 搜索 + 新建方案/分组 + 分组树），
 * 右「已选方案（N）」卡（生成链接 / 全部取消 + 已选清单）。
 *
 * **生成链接 = 本地同步软链**（2026-12-09 对齐原版 `create-symlink`）：
 * 选中方案里的包在 `AddonPackages/link-packages` 建软链，依赖按「依赖分目录」
 * 开关放 `depend/` 或并入 `link-packages`，文件夹进 `link-folders`；
 * 每次同步先整体重建这三个目录。原版还会把命令行写进剪贴板，本仓同样保留。
 * 环境检查调用既有 `system.checkAdmin` / `system.checkNtfs`（本地真实探测）。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const appStore = useAppStore()

interface Scheme {
  id: string
  name: string
  groupId: string
  createdAt: number
  /** 方案包含的 VAR 文件名（`Creator.Pkg.1.var`） */
  varNames: string[]
}
interface Group {
  id: string
  name: string
}

const groups = ref<Group[]>([])
const schemes = ref<Scheme[]>([])
const selected = ref<Set<string>>(new Set())
const keyword = ref('')
const sortKey = ref<'time' | 'name'>('time')
const sortDesc = ref(true)
const collapsed = ref<Set<string>>(new Set())
const showNew = ref(false)
const newName = ref('')
const newGroupId = ref('')
const generating = ref(false)
const envIssues = ref<string[]>([])
const envChecked = ref(false)
/** 原版卡头开关：「自动同步」= 方案变动后自动重建链接 */
const autoSync = ref(true)
/** 原版卡头开关：「依赖分目录」= 依赖放 `depend/`，否则并入 `link-packages` */
const splitDepend = ref(false)
/** 最近一次同步结果（卡头「已自动同步」徽章与失败提示用） */
const lastSync = ref<DemandSyncResult | null>(null)
const syncing = ref(false)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

const groupOptions = computed(() => [
  { label: t('pages.demand.ungrouped', { n: ungroupedCount.value }), value: '' },
  ...groups.value.map((group) => ({ label: group.name, value: group.id }))
])

const ungroupedCount = computed(() => schemes.value.filter((scheme) => !scheme.groupId).length)

function schemesOf(groupId: string): Scheme[] {
  const q = keyword.value.trim().toLowerCase()
  return schemes.value
    .filter((scheme) => scheme.groupId === groupId)
    .filter((scheme) => (q ? scheme.name.toLowerCase().includes(q) : true))
    .sort((a, b) => {
      const r =
        sortKey.value === 'name' ? a.name.localeCompare(b.name, 'zh-CN') : a.createdAt - b.createdAt
      return sortDesc.value ? -r : r
    })
}

/** 卡头刷新按钮：重新读方案与分组。 */
function reload(): void {
  void load()
}

async function load(): Promise<void> {
  try {
    const data = await loadDemand(appStore.activeGameRoot)
    groups.value = data.groups
    schemes.value = data.plans.map((plan) => ({ ...plan, varNames: plan.varNames ?? [] }))
    selected.value = new Set(data.usingPlanIds)
    // 两个开关按原版存 electron-store（`demand-auto-sync` / `demand-split-depend`）
    const [sync, split] = await Promise.all([
      api.store.get(STORE_KEY.demandAutoSync),
      api.store.get(STORE_KEY.demandSplitDepend)
    ])
    if (typeof sync === 'boolean') autoSync.value = sync
    if (typeof split === 'boolean') splitDepend.value = split
    if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function persist(): Promise<void> {
  try {
    await saveDemand(groups.value, schemes.value)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/**
 * 导出 / 导入按需启动方案备份（alignment-plan C2）。
 *
 * 与合集备份同一套机制：渲染层序列化（数据在 IndexedDB）→ 主进程落盘；
 * 导入按 id 合并，重复导入不产生重复方案。
 */
async function exportBackup(): Promise<void> {
  try {
    const content = serializeDemandBackup(groups.value, schemes.value)
    const saved = await api.path.saveTextFile('VaMTidy-方案备份.json', content)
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
    const merged = parseDemandBackup(text, { groups: groups.value, plans: schemes.value })
    groups.value = merged.groups
    schemes.value = merged.plans.map((plan) => ({ ...plan, varNames: plan.varNames ?? [] }))
    await persist()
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

async function createScheme(): Promise<void> {
  const name = newName.value.trim()
  if (!name) return
  const created: Scheme = {
    id: `scheme-${Date.now().toString(36)}`,
    name,
    groupId: newGroupId.value,
    createdAt: Date.now(),
    varNames: []
  }
  schemes.value = [...schemes.value, created]
  await persist()
  newName.value = ''
  newGroupId.value = ''
  showNew.value = false
  // 新建后直接打开包选择：空方案对「生成链接」没有意义
  openPackages(created)
}

async function persistUsing(next: Set<string>): Promise<void> {
  selected.value = next
  try {
    await saveUsingPlans(appStore.activeGameRoot, [...next])
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function toggleScheme(id: string): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  void persistUsing(next)
}

function toggleGroup(groupId: string): void {
  const next = new Set(collapsed.value)
  if (next.has(groupId)) next.delete(groupId)
  else next.add(groupId)
  collapsed.value = next
}

/** 原版分组头「全选」：只勾当前分组（groupId '' = 未分组）。 */
function selectAllVisible(groupId = ''): void {
  const next = new Set(selected.value)
  for (const scheme of schemesOf(groupId)) next.add(scheme.id)
  void persistUsing(next)
}

function clearGroupSelection(groupId: string): void {
  const next = new Set(selected.value)
  for (const scheme of schemesOf(groupId)) next.delete(scheme.id)
  void persistUsing(next)
}

/** 分组头「+ 方案」：在该分组下新建（弹窗预选分组）。 */
function openNewInGroup(groupId: string): void {
  newGroupId.value = groupId
  showNew.value = true
}

function clearAll(): void {
  void persistUsing(new Set())
}

const selectedSchemes = computed(() =>
  schemes.value.filter((scheme) => selected.value.has(scheme.id))
)

/** 已选方案里出现的全部包名（去重，保持出现顺序）。 */
const selectedVarNames = computed(() => {
  const out = new Set<string>()
  for (const scheme of selectedSchemes.value) for (const name of scheme.varNames) out.add(name)
  return [...out]
})

/**
 * 生成按需启动链接 —— 真正把包同步到 `AddonPackages`。
 *
 * 1. 2.2 的行为不是只写命令行：先在 `AddonPackages/link-packages`（以及
 * `depend/`、`link-folders/`）建软链，VaM 启动时才只加载这些包。
 * 这里同样先做本地同步，再把 `VaM.exe -onDemand="…"` 写进剪贴板。
 *
 * 失败不阻断：链接失败（无管理员/非 NTFS）仍提示命令行文本，并列出错误码
 * 与建议（原版同样允许「只复制文本」）。
 */
async function generateLink(): Promise<void> {
  if (selectedSchemes.value.length === 0) return
  generating.value = true
  try {
    const result = await syncLinks(false)
    const names = selectedSchemes.value.map((scheme) => scheme.name).join(',')
    const text = `VaM.exe -onDemand="${names}"`
    await navigator.clipboard.writeText(text).catch(() => undefined)
    if (result && !result.ok) {
      // 失败明细已在 syncLinks 里提示；这里不重复报成功
      return
    }
    message.success(text)
  } finally {
    generating.value = false
  }
}

/**
 * 本地同步（原版 `handleClickRefresh`）。
 *
 * @param silent 自动同步时为 true：没有变化不弹提示（原版「自动同步已开启」）。
 */
async function syncLinks(silent: boolean): Promise<DemandSyncResult | null> {
  const root = appStore.activeGameRoot
  if (!root) {
    if (!silent) message.error(t('pages.demand.env.noRoot'))
    return null
  }
  if (syncing.value) return lastSync.value
  syncing.value = true
  try {
    const names = selectedVarNames.value
    const paths = await resolveDemandPlanPaths(root, names)
    if (paths.missingVarNames.length > 0 && !silent) {
      message.warning(t('pages.demand.sync.missingVars', { n: paths.missingVarNames.length }))
    }
    const result = (await api.demand.syncLinks({
      gameRoot: root,
      varPaths: paths.varPaths,
      dependencyPaths: paths.dependencyPaths,
      folderPaths: [],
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
      message.error(
        t('pages.demand.sync.failed', {
          n: result.failed.length,
          code: first?.code ?? '',
          hint
        })
      )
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
    // 同步期间又被改过：补跑一轮，避免「界面已改、链接没跟上」
    if (autoSyncDirty) {
      autoSyncDirty = false
      if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
    }
  }
}

/** 卡头「自动同步」开关：立即持久化，开启时马上同步一次。 */
async function updateAutoSync(value: boolean): Promise<void> {
  autoSync.value = value
  await api.store.set(STORE_KEY.demandAutoSync, value).catch(() => undefined)
  if (value && selected.value.size > 0) scheduleAutoSync()
}

async function updateSplitDepend(value: boolean): Promise<void> {
  splitDepend.value = value
  await api.store.set(STORE_KEY.demandSplitDepend, value).catch(() => undefined)
  if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
}

/**
 * 自动同步的合并窗口。
 *
 * 每次同步都是「整体删除 `link-packages`/`depend`/`link-folders` 再重建」，
 * 逐次点击（勾选方案、切开关）会连续触发多次 `rm -rf` + 成百上千条软链，
 * 既慢又容易在中间态被 VaM 读到。
 *
 * 做法：连续变更合并成一次（400ms），同步进行中的变更记 `dirty`，
 * 本轮结束后补跑一次——保证「界面已改、链接没跟上」不会发生。
 */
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
  // 同步进行中的变更由 `syncLinks` 的 finally 补跑，这里只标脏
  if (syncing.value) {
    autoSyncDirty = true
    return
  }
  await syncLinks(true)
}

/** 清空 `link-packages` / `depend` / `link-folders`（原版重建前的清空动作）。 */
async function clearLinks(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  try {
    const result = (await api.demand.clearLinks(root)) as DemandSyncResult
    lastSync.value = result
    message.success(t('pages.demand.sync.cleared'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

// ── 方案包成员（原版 includeVarNames） ────────────────────────────
const showPackages = ref(false)
const packageTarget = ref<Scheme | null>(null)
const packageKeyword = ref('')
const allPackages = ref<{ fileName: string; creator: string; packageName: string }[]>([])
const packagesLoading = ref(false)

/** 打开「选择包」弹窗：列出当前库根的 VAR，勾选后写回方案的 varNames。 */
async function openPackages(scheme: Scheme): Promise<void> {
  packageTarget.value = scheme
  packageKeyword.value = ''
  showPackages.value = true
  if (allPackages.value.length > 0) return
  packagesLoading.value = true
  try {
    const rows = (await queryPackages(appStore.activeGameRoot)) as {
      fileName: string
      creator: string
      packageName: string
    }[]
    allPackages.value = rows.map((row) => ({
      fileName: row.fileName,
      creator: row.creator,
      packageName: row.packageName
    }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    packagesLoading.value = false
  }
}

const packageOptions = computed(() => {
  const q = packageKeyword.value.trim().toLowerCase()
  const picked = new Set(packageTarget.value?.varNames ?? [])
  return allPackages.value
    .filter((row) =>
      q
        ? row.fileName.toLowerCase().includes(q) ||
          row.creator.toLowerCase().includes(q) ||
          row.packageName.toLowerCase().includes(q)
        : true
    )
    .slice(0, 500)
    .map((row) => ({
      label: row.fileName,
      value: row.fileName,
      selected: picked.has(row.fileName)
    }))
})

/** 勾选 / 取消一个包：直接写回 `packageTarget.varNames`（确认时统一落库）。 */
function togglePackage(fileName: string, on: boolean): void {
  const target = packageTarget.value
  if (!target) return
  const next = new Set(target.varNames)
  if (on) next.add(fileName)
  else next.delete(fileName)
  packageTarget.value = { ...target, varNames: [...next] }
}

async function savePackages(): Promise<void> {
  const target = packageTarget.value
  if (!target) return
  schemes.value = schemes.value.map((scheme) =>
    scheme.id === target.id ? { ...scheme, varNames: [...target.varNames] } : scheme
  )
  await persist()
  showPackages.value = false
  if (autoSync.value && selected.value.has(target.id)) scheduleAutoSync()
}

/** 环境检查：管理员权限由主进程真实探测，不满足时给出退化说明。 */
async function checkEnvironment(): Promise<void> {
  const issues: string[] = []
  try {
    // 三态：true 是管理员、false 确定不是、null 探测失败。只有「确定不是」
    // 才报问题——探测失败时骗用户去提权比不提示更糟。
    const admin = await api.system.checkAdmin()
    if (admin === false) issues.push(t('pages.demand.env.admin'))
  } catch {
    issues.push(t('pages.demand.env.admin'))
  }
  if (!hasRoot.value) {
    issues.push(t('pages.demand.env.ntfs'))
  } else {
    // 软链要求 NTFS（原版环境检查同样读磁盘格式）
    try {
      const ntfs = await api.system.checkNtfs(appStore.activeGameRoot)
      if (ntfs === false) issues.push(t('pages.demand.env.notNtfs'))
    } catch {
      // 探测失败不阻断（原版「未能检测磁盘格式」只提示）
    }
  }
  envIssues.value = issues
  envChecked.value = true
}

onMounted(() => void load())

onUnmounted(() => {
  if (autoSyncTimer) clearTimeout(autoSyncTimer)
  autoSyncTimer = null
})

/** 切换库根后重新读该根的使用中方案，避免把上一个库的勾选带过来。 */
watch(
  () => appStore.activeGameRoot,
  (next, prev) => {
    if (next !== prev) void load()
  }
)

/** 方案勾选变化：自动同步开启时重建链接（原版「已自动同步」）。 */
watch(
  () => [...selected.value].sort().join('|'),
  () => {
    if (autoSync.value && selected.value.size > 0) scheduleAutoSync()
  }
)
</script>

<template>
  <section class="demand">
    <header class="demand__top">
      <PageTitle :title="t('pages.demand.title')" />
      <div class="demand__top-actions">
        <NSelect
          v-model:value="appStore.activeGameRoot"
          class="demand__root"
          size="medium"
          :options="appStore.gameRoots.map((path) => ({ label: path, value: path }))"
          :placeholder="t('pages.start.noRoot')"
          :disabled="appStore.gameRoots.length === 0"
        />
        <NButton size="medium" @click="router.push('/resources/libraryDir')">
          {{ t('pages.demand.manage') }}
        </NButton>
        <NButton size="medium" :disabled="!hasRoot" @click="router.push('/resources/varfile')">
          <template #icon
            ><NIcon :size="16"><AppIcon name="export" /></NIcon
          ></template>
          {{ t('pages.demand.moveFiles') }}
        </NButton>
      </div>
      <NButton
        size="small"
        :type="envChecked && envIssues.length > 0 ? 'error' : 'default'"
        :secondary="!(envChecked && envIssues.length > 0)"
        class="demand__env"
        @click="checkEnvironment"
      >
        {{
          envChecked && envIssues.length > 0
            ? t('pages.demand.envCheckIssues', { n: envIssues.length })
            : t('pages.demand.envCheck')
        }}
      </NButton>
    </header>

    <div class="demand__body">
      <!-- 左：方案列表 -->
      <div class="demand__col demand__list-col">
        <div class="demand__card-head">
          <h2 class="demand__card-title">{{ t('pages.demand.schemeList') }}</h2>
          <span class="demand__badge">{{ t('pages.demand.autoChecked') }}</span>
          <div class="demand__card-spacer" />
          <!-- 原版卡头右侧图标按钮（自动选择 / 更多 / 备份 / 刷新） -->
          <NTooltip trigger="hover" :delay="250">
            <template #trigger>
              <NButton
                size="small"
                secondary
                class="demand__icon-btn"
                :loading="syncing"
                :aria-label="t('pages.demand.syncNow')"
                @click="syncLinks(false)"
              >
                <template #icon
                  ><NIcon :size="15"><AppIcon name="bolt" /></NIcon
                ></template>
              </NButton>
            </template>
            {{ t('pages.demand.syncNowHint') }}
          </NTooltip>
          <NPopover trigger="click" placement="bottom-end" :style="{ width: '300px' }">
            <template #trigger>
              <NButton
                size="small"
                secondary
                class="demand__icon-btn"
                :aria-label="t('pages.demand.moreActions')"
              >
                <template #icon
                  ><NIcon :size="15"><AppIcon name="more" /></NIcon
                ></template>
              </NButton>
            </template>
            <div class="demand__popover">
              <div class="demand__popover-row">
                <span class="demand__popover-label">{{ t('pages.demand.autoSync') }}</span>
                <NSwitch :value="autoSync" size="small" @update:value="updateAutoSync">
                  <template #checked>{{ t('common.on') }}</template>
                  <template #unchecked>{{ t('common.off') }}</template>
                </NSwitch>
              </div>
              <p class="demand__popover-hint">{{ t('pages.demand.autoSyncHint') }}</p>
              <div class="demand__popover-row">
                <span class="demand__popover-label">{{ t('pages.demand.splitDepend') }}</span>
                <NSwitch :value="splitDepend" size="small" @update:value="updateSplitDepend">
                  <template #checked>{{ t('common.on') }}</template>
                  <template #unchecked>{{ t('common.off') }}</template>
                </NSwitch>
              </div>
              <p class="demand__popover-hint">{{ t('pages.demand.splitDependHint') }}</p>
            </div>
          </NPopover>
          <NDropdown
            trigger="click"
            :options="[
              { label: t('pages.demand.backup.export'), key: 'export' },
              { label: t('pages.demand.backup.import'), key: 'import' }
            ]"
            @select="(key: string) => (key === 'export' ? exportBackup() : importBackup())"
          >
            <NButton
              size="small"
              secondary
              class="demand__icon-btn"
              :aria-label="t('pages.demand.backup.title')"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="cloud" /></NIcon
              ></template>
            </NButton>
          </NDropdown>
          <NButton
            size="small"
            secondary
            class="demand__icon-btn"
            :aria-label="t('common.refresh')"
            @click="reload"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="refresh" /></NIcon
            ></template>
          </NButton>
          <NTooltip trigger="hover" :delay="250">
            <template #trigger>
              <NButton
                size="small"
                secondary
                class="demand__icon-btn"
                :disabled="!hasRoot"
                :aria-label="t('pages.demand.clearLinks')"
                @click="clearLinks"
              >
                <template #icon
                  ><NIcon :size="15"><AppIcon name="close" /></NIcon
                ></template>
              </NButton>
            </template>
            {{ t('pages.demand.clearLinks') }}
          </NTooltip>
        </div>
        <div class="demand__card-body">
          <div class="demand__list-toolbar">
            <!-- 原版：时间下拉 80 + 排序箭头 28 -->
            <NSelect
              :value="sortKey"
              class="demand__sort"
              :options="[
                { label: t('pages.demand.time'), value: 'time' },
                { label: t('pages.demand.name'), value: 'name' }
              ]"
              @update:value="(v: 'time' | 'name') => (sortKey = v)"
            />
            <NButton
              class="demand__sort-dir"
              :aria-label="t('pages.demand.sortToggle')"
              @click="sortDesc = !sortDesc"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon
              ></template>
            </NButton>
            <!-- 原版：搜索输入 80 + 独立「搜索」按钮 80 -->
            <NInput
              v-model:value="keyword"
              class="demand__search"
              clearable
              :placeholder="t('pages.demand.search')"
              :input-props="{ 'aria-label': t('pages.demand.search') }"
            />
            <NButton class="demand__search-btn">
              <template #icon
                ><NIcon :size="16"><AppIcon name="search" /></NIcon
              ></template>
              {{ t('pages.demand.search') }}
            </NButton>
            <div class="demand__card-spacer" />
            <NButton size="small" type="primary" @click="showNew = true">
              <template #icon
                ><NIcon :size="15"><AppIcon name="add" /></NIcon
              ></template>
              {{ t('pages.demand.newScheme') }}
            </NButton>
          </div>

          <div class="demand__groups">
            <div
              v-for="entry in [
                { id: '', name: t('pages.demand.ungrouped', { n: ungroupedCount }) },
                ...groups
              ]"
              :key="entry.id"
              class="demand__group"
            >
              <div class="demand__group-head">
                <span class="demand__group-name">{{ entry.name }}</span>
                <label class="demand__group-check">
                  <NCheckbox
                    :checked="
                      schemesOf(entry.id).length > 0 &&
                      schemesOf(entry.id).every((s) => selected.has(s.id))
                    "
                    :disabled="schemesOf(entry.id).length === 0"
                    @update:checked="() => selectAllVisible(entry.id)"
                  />
                  <span>{{ t('pages.demand.selectAll') }}</span>
                </label>
                <NButton
                  size="tiny"
                  quaternary
                  class="demand__group-clear"
                  :disabled="schemesOf(entry.id).every((s) => !selected.has(s.id))"
                  :aria-label="t('pages.demand.clearSelection')"
                  @click="clearGroupSelection(entry.id)"
                >
                  <template #icon
                    ><NIcon :size="14"><AppIcon name="close" /></NIcon
                  ></template>
                </NButton>
                <div class="demand__group-spacer" />
                <NButton size="small" @click="openNewInGroup(entry.id)">
                  <template #icon
                    ><NIcon :size="14"><AppIcon name="add" /></NIcon
                  ></template>
                  {{ t('pages.demand.scheme') }}
                </NButton>
                <NButton size="small" @click="toggleGroup(entry.id)">
                  {{ t('pages.demand.collapse') }}
                </NButton>
              </div>
              <div v-if="!collapsed.has(entry.id)" class="demand__group-body">
                <p v-if="schemesOf(entry.id).length === 0" class="demand__group-empty">
                  {{ t('pages.demand.emptyGroup') }}
                </p>
                <button
                  v-for="scheme in schemesOf(entry.id)"
                  :key="scheme.id"
                  type="button"
                  class="demand__scheme"
                  :class="{ 'demand__scheme--active': selected.has(scheme.id) }"
                  :aria-pressed="selected.has(scheme.id)"
                  @click="toggleScheme(scheme.id)"
                >
                  <span class="demand__scheme-name">{{ scheme.name }}</span>
                  <span class="demand__scheme-count vt-num">
                    {{ t('pages.demand.packageCount', { n: scheme.varNames.length }) }}
                  </span>
                  <span class="demand__scheme-time vt-num">{{ formatDate(scheme.createdAt) }}</span>
                  <NButton
                    size="tiny"
                    quaternary
                    class="demand__scheme-edit"
                    :aria-label="t('pages.demand.pickPackages')"
                    @click.stop="openPackages(scheme)"
                  >
                    <template #icon
                      ><NIcon :size="13"><AppIcon name="add" /></NIcon
                    ></template>
                  </NButton>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 右：已选方案 -->
      <div class="demand__col demand__picked-col">
        <div class="demand__card-head">
          <h2 class="demand__card-title">
            {{ t('pages.demand.selectedSchemes', { n: selectedSchemes.length }) }}
          </h2>
          <span class="demand__badge demand__badge--ok">{{ t('pages.demand.autoSynced') }}</span>
        </div>
        <div class="demand__card-body">
          <!-- 原版：生成链接（主色，带链接图标）+ 更多 … 右端「全部取消」 -->
          <div class="demand__picked-actions">
            <NButton
              size="small"
              type="primary"
              :disabled="selectedSchemes.length === 0"
              :loading="generating"
              @click="generateLink"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="link" /></NIcon
              ></template>
              {{ t('pages.demand.generateLink') }}
            </NButton>
            <NButton
              size="small"
              secondary
              class="demand__icon-btn"
              :aria-label="t('pages.demand.moreActions')"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="more" /></NIcon
              ></template>
            </NButton>
            <div class="demand__card-spacer" />
            <NButton size="small" :disabled="selectedSchemes.length === 0" @click="clearAll">
              {{ t('pages.demand.clearAll') }}
            </NButton>
          </div>

          <div v-if="selectedSchemes.length > 0" class="demand__picked-list">
            <div v-for="scheme in selectedSchemes" :key="scheme.id" class="demand__picked-row">
              <span class="demand__picked-name">{{ scheme.name }}</span>
              <NButton size="tiny" quaternary @click="toggleScheme(scheme.id)">×</NButton>
            </div>
          </div>

          <Panel v-else flush class="demand__picked-empty">
            <p class="demand__picked-hint">{{ t('pages.demand.pickLeft') }}</p>
          </Panel>

          <div v-if="envChecked && envIssues.length > 0" class="demand__env-list">
            <p v-for="issue in envIssues" :key="issue" class="demand__env-item">{{ issue }}</p>
            <p class="demand__env-note">{{ t('pages.demand.env.adminHint') }}</p>
          </div>
        </div>
      </div>
    </div>

    <NModal
      v-model:show="showNew"
      preset="card"
      :title="t('pages.demand.newScheme')"
      style="width: 420px"
    >
      <div class="demand__modal-body">
        <NInput
          v-model:value="newName"
          :placeholder="t('pages.collection.namePlaceholder')"
          size="small"
        />
        <NSelect v-model:value="newGroupId" size="small" :options="groupOptions" />
      </div>
      <template #footer>
        <div class="demand__modal-footer">
          <NButton size="small" @click="showNew = false">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" :disabled="!newName.trim()" @click="createScheme">
            {{ t('common.confirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 方案包成员：勾选的包会在「生成链接」时软链进 AddonPackages -->
    <NModal
      v-model:show="showPackages"
      preset="card"
      :title="t('pages.demand.pickPackagesTitle', { name: packageTarget?.name ?? '' })"
      style="width: 560px"
    >
      <div class="demand__modal-body">
        <NInput
          v-model:value="packageKeyword"
          size="small"
          clearable
          :placeholder="t('common.search')"
        />
        <p v-if="packagesLoading" class="demand__modal-hint">{{ t('common.loading') }}</p>
        <p v-else-if="packageOptions.length === 0" class="demand__modal-hint">
          {{ t('pages.demand.noPackages') }}
        </p>
        <div v-else class="demand__package-list">
          <NCheckbox
            v-for="option in packageOptions"
            :key="option.value"
            :checked="packageTarget?.varNames.includes(option.value) ?? false"
            class="demand__package-item"
            @update:checked="(on: boolean) => togglePackage(option.value, on)"
          >
            {{ option.label }}
          </NCheckbox>
        </div>
      </div>
      <template #footer>
        <div class="demand__modal-footer">
          <NButton size="small" @click="showPackages = false">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" @click="savePackages">
            {{ t('common.confirm') }}
          </NButton>
        </div>
      </template>
    </NModal>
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

/* 标题行：标题 + 根下拉/管理/转移文件 ······ 环境检查（原版 flex-row-space-between） */
.demand__top {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
}

.demand__top-actions {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.demand__root {
  width: 200px;
}

.demand__env {
  flex: none;
  margin-left: auto;
}

/* 主体：原版 n-grid 653 : 315（gap 24） */
.demand__body {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 653fr) minmax(240px, 315fr);
  gap: 24px;
  min-height: 0;
}

/* 两列都是扁平容器：列头（18/400）在卡外，下面才是卡片（原版实测） */
.demand__col {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}

.demand__card-title {
  margin: 0;
  font-size: 18px;
  font-weight: 400;
  line-height: 29px;
  color: var(--vt-text-primary);
}

.demand__card-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-height: 0;
}

/* 列表卡（原版 653 宽：卡内 padding 16，工具行 → 分组行） */
.demand__list-col > .demand__card-body > Panel,
.demand__list-col > .demand__card-body > .panel {
  flex: none;
}

/* 列表工具条：时间 + 搜索（右对齐 254px）+ 新建方案/分组 */
.demand__list-toolbar {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  height: 34px;
}

.demand__sort-label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.demand__sort {
  width: 80px;
}

.demand__sort-dir {
  width: 28px;
}

.demand__search {
  width: 80px;
  margin-left: auto;
}

.demand__search-btn {
  width: 80px;
}

/* Naive 的边框画在 `.n-input__border` 上；深色主题下需要确认对比度 */
.demand__search :deep(.n-input__border) {
  border: 1px solid var(--vt-divider);
}

/* 分组 = 一张卡（原版 653×102：头行 16 内距 + 空态行），未分组永远存在 */
.demand__groups {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-2);
  min-height: 0;
  overflow: auto;
}

.demand__group {
  padding: 12px 16px 16px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-md);
}

.demand__group-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  height: 28px;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.demand__group-name {
  margin-right: 8px;
}

.demand__group-check {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  padding: 0 8px;
  height: 28px;
  color: var(--vt-text-primary);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.demand__group-clear {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.demand__group-spacer {
  flex: 1;
}

.demand__group-body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  padding-top: 12px;
}

.demand__group-empty {
  margin: 0;
  padding: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

/* 方案行：整行可点，选中主色描边 */
.demand__scheme {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-2) var(--vt-space-3);
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.demand__scheme:hover {
  border-color: var(--vt-border-strong);
}

.demand__scheme--active {
  border-color: var(--vt-primary);
  background: color-mix(in srgb, var(--vt-primary) 12%, transparent);
}

.demand__scheme-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.demand__scheme-time {
  flex: none;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

/* 方案行的包数徽章（原版方案行右侧带包数） */
.demand__scheme-count {
  flex: none;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.demand__scheme-edit {
  flex: none;
}

/* 「更多」浮层：两个开关 + 说明（原版 n-popover 300px） */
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
  font-size: 14px;
  font-weight: 600;
  color: var(--vt-text-primary);
}

.demand__popover-hint {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--vt-text-tertiary);
  word-break: break-word;
}

/* 包选择弹窗：可滚动的勾选列表 */
.demand__package-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 360px;
  overflow: auto;
}

.demand__package-item {
  padding: 2px 0;
}

.demand__modal-hint {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.demand__picked-actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
}

.demand__picked-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.demand__picked-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-1) var(--vt-space-2);
  font-size: var(--vt-font-size-base);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.demand__picked-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版空态：315 宽卡内居中一行灰字 */
/* 右栏空态卡（原版 315×64：内容「在左侧选择方案」14px 灰） */
.demand__picked-empty {
  flex: none;
  padding: 20px 0;
  text-align: center;
}

.demand__picked-hint {
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

.demand__env-list {
  margin-top: auto;
  padding-top: var(--vt-space-3);
  border-top: 1px solid var(--vt-divider);
}

.demand__env-item {
  margin: 0 0 var(--vt-space-1);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-warning);
}

.demand__env-note {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.demand__modal-body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.demand__modal-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

/* ── 原版按需启动页（U27/U29） ── */
.demand__card-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  height: 29px;
  padding: 0;
}

.demand__card-spacer {
  flex: 1;
}

/* 「已自动检查失效引用 / 已自动同步」徽章：浅底小字 */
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
  width: 38px;
}

/* 搜索 208 + 46 连体 */
.demand__search {
  display: flex;
  width: 254px;
}

.demand__search-btn {
  flex: none;
  width: 80px;
}
</style>
