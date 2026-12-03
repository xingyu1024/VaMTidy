<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NInput,
  NModal,
  NSelect,
  useMessage,
  NDropdown,
  NIcon
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import Panel from '../../components/common/Panel.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import {
  BackupFormatError,
  parseDemandBackup,
  serializeDemandBackup
} from '../../utils/backup'
import { loadDemand, saveDemand, saveUsingPlans } from '../../db/repositories'
import { formatDate } from '../../utils/format'

/**
 * 按需启动（原版 demand = 启动方案管理器）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-30）：标题行（标题 + 库根下拉 200px +
 * 管理 + 转移文件 ······ 环境检查胶囊），主体 `653 : 315` 两栏 ——
 * 左「方案列表」卡（时间排序 + 搜索 + 新建方案/分组 + 分组树），
 * 右「已选方案（N）」卡（生成链接 / 全部取消 + 已选清单）。
 *
 * 数据层：方案与分组落 `DemandDatabase`（`demandPlanTable` / `demandGroupTable`），
 * 与 1.2.2 同库同表；此前存 localStorage 只是两坨 JSON。方案可勾选，勾选后生成按需启动链接文本
 * （`-onDemand` 参数形式），这只生成字符串，不实现游戏侧注入。
 * 环境检查调用既有 `system.checkAdmin`（本地真实探测，不伪造结论）。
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

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

const groupOptions = computed(() => [
  { label: t('pages.demand.ungrouped', { n: ungroupedCount.value }), value: '' },
  ...groups.value.map((group) => ({ label: group.name, value: group.id }))
])

const ungroupedCount = computed(
  () => schemes.value.filter((scheme) => !scheme.groupId).length
)

function schemesOf(groupId: string): Scheme[] {
  const q = keyword.value.trim().toLowerCase()
  return schemes.value
    .filter((scheme) => scheme.groupId === groupId)
    .filter((scheme) => (q ? scheme.name.toLowerCase().includes(q) : true))
    .sort((a, b) => {
      const r = sortKey.value === 'name' ? a.name.localeCompare(b.name, 'zh-CN') : a.createdAt - b.createdAt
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
    schemes.value = data.plans
    selected.value = new Set(data.usingPlanIds)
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
    schemes.value = merged.plans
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
  schemes.value = [
    ...schemes.value,
    {
      id: `scheme-${Date.now().toString(36)}`,
      name,
      groupId: newGroupId.value,
      createdAt: Date.now()
    }
  ]
  await persist()
  newName.value = ''
  newGroupId.value = ''
  showNew.value = false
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

/**
 * 生成按需启动链接。
 *
 * 原版把所选方案写成 `VaM.exe -onDemand=<方案名列表>` 形式的命令行，
 * 这里只生成这段文本供复制，不注入进程（真实启动仍走 `game.launch`）。
 */
async function generateLink(): Promise<void> {
  if (selectedSchemes.value.length === 0) return
  generating.value = true
  try {
    const names = selectedSchemes.value.map((scheme) => scheme.name).join(',')
    const text = `VaM.exe -onDemand="${names}"`
    await navigator.clipboard.writeText(text).catch(() => undefined)
    message.success(text)
  } finally {
    generating.value = false
  }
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
  if (!hasRoot.value) issues.push(t('pages.demand.env.ntfs'))
  envIssues.value = issues
  envChecked.value = true
}

onMounted(() => void load())

/** 切换库根后重新读该根的使用中方案，避免把上一个库的勾选带过来。 */
watch(
  () => appStore.activeGameRoot,
  (next, prev) => {
    if (next !== prev) void load()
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
          <template #icon><NIcon :size="16"><AppIcon name="export" /></NIcon></template>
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
          <!-- 原版卡头右侧四个图标按钮（闪电 / 更多 / 云 / 刷新 / 更多） -->
          <NButton size="small" secondary class="demand__icon-btn" :aria-label="t('pages.demand.autoSelect')">
            <template #icon><NIcon :size="15"><AppIcon name="bolt" /></NIcon></template>
          </NButton>
          <NButton size="small" secondary class="demand__icon-btn" :aria-label="t('pages.demand.moreActions')">
            <template #icon><NIcon :size="15"><AppIcon name="more" /></NIcon></template>
          </NButton>
          <NDropdown
            trigger="click"
            :options="[
              { label: t('pages.demand.backup.export'), key: 'export' },
              { label: t('pages.demand.backup.import'), key: 'import' }
            ]"
            @select="(key: string) => key === 'export' ? exportBackup() : importBackup()"
          >
            <NButton size="small" secondary class="demand__icon-btn" :aria-label="t('pages.demand.backup.title')">
              <template #icon><NIcon :size="15"><AppIcon name="cloud" /></NIcon></template>
            </NButton>
          </NDropdown>
          <NButton size="small" secondary class="demand__icon-btn" :aria-label="t('common.refresh')" @click="reload">
            <template #icon><NIcon :size="15"><AppIcon name="refresh" /></NIcon></template>
          </NButton>
          <NButton size="small" secondary class="demand__icon-btn" :aria-label="t('pages.demand.moreActions')">
            <template #icon><NIcon :size="15"><AppIcon name="more" /></NIcon></template>
          </NButton>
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
            <NButton class="demand__sort-dir" :aria-label="t('pages.demand.sortToggle')" @click="sortDesc = !sortDesc">
              <template #icon><NIcon :size="15"><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon></template>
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
              <template #icon><NIcon :size="16"><AppIcon name="search" /></NIcon></template>
              {{ t('pages.demand.search') }}
            </NButton>
            <div class="demand__card-spacer" />
            <NButton size="small" type="primary" @click="showNew = true">
              <template #icon><NIcon :size="15"><AppIcon name="add" /></NIcon></template>
              {{ t('pages.demand.newScheme') }}
            </NButton>
          </div>

          <div class="demand__groups">
            <div v-for="entry in [{ id: '', name: t('pages.demand.ungrouped', { n: ungroupedCount }) }, ...groups]" :key="entry.id" class="demand__group">
              <div class="demand__group-head">
                <span class="demand__group-name">{{ entry.name }}</span>
                <label class="demand__group-check">
                  <NCheckbox
                    :checked="schemesOf(entry.id).length > 0 && schemesOf(entry.id).every((s) => selected.has(s.id))"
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
                  <template #icon><NIcon :size="14"><AppIcon name="close" /></NIcon></template>
                </NButton>
                <div class="demand__group-spacer" />
                <NButton size="small" @click="openNewInGroup(entry.id)">
                  <template #icon><NIcon :size="14"><AppIcon name="add" /></NIcon></template>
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
                  <span class="demand__scheme-time vt-num">{{ formatDate(scheme.createdAt) }}</span>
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
            <NButton size="small" type="primary" :disabled="selectedSchemes.length === 0" :loading="generating" @click="generateLink">
              <template #icon><NIcon :size="15"><AppIcon name="link" /></NIcon></template>
              {{ t('pages.demand.generateLink') }}
            </NButton>
            <NButton size="small" secondary class="demand__icon-btn" :aria-label="t('pages.demand.moreActions')">
              <template #icon><NIcon :size="15"><AppIcon name="more" /></NIcon></template>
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

    <NModal v-model:show="showNew" preset="card" :title="t('pages.demand.newScheme')" style="width: 420px">
      <div class="demand__modal-body">
        <NInput v-model:value="newName" :placeholder="t('pages.collection.namePlaceholder')" size="small" />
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
