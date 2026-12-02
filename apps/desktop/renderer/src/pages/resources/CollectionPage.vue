<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NIcon, NInput, NModal, NSelect, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import {
  loadCollections,
  removeFilenameFromCollection,
  saveCollections
} from '../../db/repositories'
import {
  BackupFormatError,
  parseCollectionBackup,
  serializeCollectionBackup
} from '../../utils/backup'
import { api } from '../../api'

/**
 * 合集分组管理器（对齐 1.2.2 collection 页布局：左分组栏 + 右合集卡片 +
 * 新建合集 / 批量修改分组 / 批量删除）。
 *
 * 落盘走 `CollectionDatabase`（`collectionTable` / `collectionGroupTable` /
 * `collectionItemTable`），与 1.2.2 同库同表；此前用 localStorage 只存两坨 JSON，
 * 既无法按 varFilename 建索引，也无法表达「合集包含哪些包」的关系。
 * 原版「系统内置 S/A 级精选 / 最近发布」属会员策展分组，合规不复刻（D-24）。
 */

const { t } = useI18n()
const message = useMessage()

interface Group {
  id: string
  name: string
  builtin: boolean
}
interface Collection {
  id: string
  name: string
  groupId: string
  items: string[]
  updatedAt: number
}

const groups = ref<Group[]>([])
const collections = ref<Collection[]>([])
const activeGroup = ref('')
const selected = ref<Set<string>>(new Set())

const newName = ref('')
const showNewGroup = ref(false)
const newGroupName = ref('')
const showMove = ref(false)
const moveTarget = ref('')
const keyword = ref('')
/** 当前打开的合集详情；卡片点击进入，可查看/移除成员。 */
const detail = ref<Collection | null>(null)
/** 合集视图：网格（图片视图）/ 紧凑列表，二者都是真实渲染，不伪造控件。 */
const view = ref<'grid' | 'table'>('grid')
const sortMode = ref<'updated' | 'name'>('updated')

async function load(): Promise<void> {
  try {
    const data = await loadCollections()
    groups.value = data.groups
    collections.value = data.collections
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
  if (groups.value.length === 0) {
    groups.value = [
      { id: 'g-fav', name: t('pages.collection.builtinFav'), builtin: true },
      { id: 'g-ungrouped', name: t('pages.collection.builtinUngrouped'), builtin: true }
    ]
    await persist()
  }
  activeGroup.value = groups.value[0]?.id ?? ''
}

async function persist(): Promise<void> {
  try {
    await saveCollections(groups.value, collections.value)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/**
 * 导出合集备份（alignment-plan C2）。
 *
 * 数据在 IndexedDB，只有渲染层能读，所以由这里序列化后交给
 * `path.saveTextFile` 落盘——不需要新增 IPC 通道。
 */
async function exportBackup(): Promise<void> {
  try {
    const content = serializeCollectionBackup(groups.value, collections.value)
    const saved = await api.path.saveTextFile('VaMTidy-合集备份.json', content)
    if (saved) message.success(t('pages.collection.backup.exported', { path: saved }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 导入合集备份：按 id 合并，成员取并集（幂等，重复导入不产生重复条目）。 */
async function importBackup(): Promise<void> {
  try {
    const picked = await api.path.selectFile([{ name: 'JSON', extensions: ['json'] }])
    if (!picked) return
    const text = (await api.fs.readTextFile(picked)) as string
    const merged = parseCollectionBackup(text, {
      groups: groups.value,
      collections: collections.value
    })
    groups.value = merged.groups
    collections.value = merged.collections
    await persist()
    message.success(
      t('pages.collection.backup.imported', {
        collections: merged.collections.length,
        groups: merged.groups.length
      })
    )
  } catch (error) {
    const reason = error instanceof BackupFormatError ? error.message : String(error)
    message.error(t('pages.collection.backup.failed', { reason }))
  }
}

onMounted(() => void load())

const visibleCollections = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const list = collections.value.filter((c) => c.groupId === activeGroup.value)
  const filtered = q ? list.filter((c) => c.name.toLowerCase().includes(q)) : list
  return sortMode.value === 'name'
    ? [...filtered].sort((a, b) => a.name.localeCompare(b.name))
    : [...filtered].reverse()
})

function toggleView(): void {
  view.value = view.value === 'grid' ? 'table' : 'grid'
}

/** 原版「反选」：当前分组内未选中的合集成为选中项。 */
function invertSelection(): void {
  const next = new Set<string>()
  for (const c of visibleCollections.value) if (!selected.value.has(c.id)) next.add(c.id)
  selected.value = next
}

function groupCount(id: string): number {
  return collections.value.filter((c) => c.groupId === id).length
}

async function createCollection(): Promise<void> {
  const name = newName.value.trim()
  if (!name) return
  collections.value.push({
    id: `c-${Date.now()}`,
    name,
    groupId: activeGroup.value || groups.value[0]?.id || 'g-ungrouped',
    items: [],
    updatedAt: Date.now()
  })
  newName.value = ''
  await persist()
}

async function createGroup(): Promise<void> {
  const name = newGroupName.value.trim()
  if (!name) return
  const g = { id: `g-${Date.now()}`, name, builtin: false }
  groups.value.push(g)
  newGroupName.value = ''
  showNewGroup.value = false
  activeGroup.value = g.id
  await persist()
}

async function removeGroup(id: string): Promise<void> {
  const g = groups.value.find((x) => x.id === id)
  if (!g || g.builtin) return
  // 该组下的合集移入未分组
  const fallback = groups.value.find((x) => x.id === 'g-ungrouped')?.id ?? ''
  for (const c of collections.value) if (c.groupId === id) c.groupId = fallback
  groups.value = groups.value.filter((x) => x.id !== id)
  if (activeGroup.value === id) activeGroup.value = groups.value[0]?.id ?? ''
  await persist()
}

function toggleSelect(id: string): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

const allSelected = computed(
  () =>
    visibleCollections.value.length > 0 &&
    visibleCollections.value.every((c) => selected.value.has(c.id))
)

function toggleAll(): void {
  if (allSelected.value) selected.value = new Set()
  else selected.value = new Set(visibleCollections.value.map((c) => c.id))
}

function openDetail(item: Collection): void {
  detail.value = item
}

async function removeDetailItem(filename: string): Promise<void> {
  const current = detail.value
  if (!current) return
  try {
    await removeFilenameFromCollection(current.id, filename)
    const target = collections.value.find((item) => item.id === current.id)
    if (target) target.items = target.items.filter((item) => item !== filename)
    detail.value = target ?? null
    message.success(t('pages.collection.removed'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function batchDelete(): Promise<void> {
  if (selected.value.size === 0) return
  collections.value = collections.value.filter((c) => !selected.value.has(c.id))
  selected.value = new Set()
  await persist()
  message.success(t('pages.collection.deleted'))
}

function openMove(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.collection.selectFirst'))
    return
  }
  moveTarget.value = activeGroup.value
  showMove.value = true
}

async function applyMove(): Promise<void> {
  for (const c of collections.value) if (selected.value.has(c.id)) c.groupId = moveTarget.value
  selected.value = new Set()
  showMove.value = false
  await persist()
  message.success(t('pages.collection.moved'))
}

const moveOptions = computed(() => groups.value.map((g) => ({ label: g.name, value: g.id })))
</script>

<template>
  <section class="collection-page">
    <PageTitle :title="t('pages.collection.title')" />

    <!-- 原版面包屑：全部合集 -->
    <nav class="collection-page__breadcrumb" :aria-label="t('pages.collection.allCollections')">
      <button type="button" class="collection-page__crumb" @click="activeGroup = groups[0]?.id ?? ''">
        {{ t('pages.collection.allCollections') }}
      </button>
      <span class="collection-page__crumb-sep">/</span>
      <span class="collection-page__crumb collection-page__crumb--current">
        {{ groups.find((group) => group.id === activeGroup)?.name ?? '—' }}
      </span>
    </nav>

    <!-- 原版工具栏卡：第一行 搜索合集 / 更新时间 降序 / 图片视图；第二行 新建 / 全选 / 反选 / 批量修改分组 / 批量删除 -->
    <Panel class="collection-page__toolbar">
      <div class="collection-page__toolbar-inner">
        <div class="collection-page__toolbar-row">
          <NInput
            v-model:value="keyword"
            :placeholder="t('pages.collection.searchPlaceholder')"
            size="small"
            clearable
            class="collection-page__search"
          >
            <template #prefix><NIcon :size="16"><AppIcon name="search" /></NIcon></template>
          </NInput>
          <NSelect
            v-model:value="sortMode"
            size="small"
            class="collection-page__sort"
            :options="[
              { label: t('pages.collection.sortUpdated'), value: 'updated' },
              { label: t('pages.collection.sortName'), value: 'name' }
            ]"
          />
          <NButton size="small" secondary @click="toggleView">
            {{ view === 'grid' ? t('pages.collection.tableView') : t('pages.collection.imageView') }}
          </NButton>
        </div>

        <div class="collection-page__toolbar-row">
          <NInput
            v-model:value="newName"
            :placeholder="t('pages.collection.namePlaceholder')"
            size="small"
            class="collection-page__input"
            @keyup.enter="createCollection"
          />
          <NButton type="primary" size="small" @click="createCollection">
            {{ t('pages.collection.create') }}
          </NButton>
          <div class="collection-page__spacer" />
          <!-- 备份（alignment-plan C2）：数据在 IndexedDB，由渲染层序列化后
               交给主进程落盘/读回，不需要新增专用 IPC 通道 -->
          <NButton size="small" secondary @click="exportBackup">
            {{ t('pages.collection.backup.export') }}
          </NButton>
          <NButton size="small" secondary @click="importBackup">
            {{ t('pages.collection.backup.import') }}
          </NButton>
          <NCheckbox :checked="allSelected" @update:checked="toggleAll">
            {{ t('common.selectAll') }}
          </NCheckbox>
          <NButton size="small" :disabled="visibleCollections.length === 0" @click="invertSelection">
            {{ t('pages.collection.invert') }}
          </NButton>
          <NButton size="small" secondary :disabled="selected.size === 0" @click="openMove">
            {{ t('pages.collection.batchMove') }}
          </NButton>
          <NButton size="small" secondary :disabled="selected.size === 0" @click="batchDelete">
            {{ t('pages.collection.batchDelete') }}
          </NButton>
        </div>
      </div>
    </Panel>

    <div class="collection-page__explorer">
      <!-- 左：分组栏（原版系统内置 / 未分组 / 自定义，均可折叠） -->
      <Panel class="collection-page__groups">
        <div class="collection-page__groups-inner">
          <div class="collection-page__groups-title">{{ t('pages.collection.groups') }}</div>
          <button
            v-for="g in groups"
            :key="g.id"
            type="button"
            class="collection-page__group"
            :class="{ 'collection-page__group--active': activeGroup === g.id }"
            @click="activeGroup = g.id"
          >
            <span class="collection-page__group-name">{{ g.name }}</span>
            <span class="collection-page__group-count vt-num">{{ groupCount(g.id) }}</span>
            <span
              v-if="!g.builtin"
              class="collection-page__group-del"
              role="button"
              tabindex="0"
              :aria-label="t('common.delete')"
              @click.stop="removeGroup(g.id)"
              @keydown.enter.stop="removeGroup(g.id)"
            >
              ×
            </span>
          </button>
          <NButton size="tiny" dashed block @click="showNewGroup = true">
            {{ t('pages.collection.newGroup') }}
          </NButton>
        </div>
      </Panel>

      <!-- 右：合集卡片（原版按分组折叠展示） -->
      <section class="collection-page__main">
        <Panel class="collection-page__body" padded>
          <div
            v-if="visibleCollections.length > 0"
            :class="view === 'grid' ? 'collection-grid' : 'collection-list'"
          >
            <article
              v-for="item in visibleCollections"
              :key="item.id"
              class="collection-card"
              :class="{ 'collection-card--selected': selected.has(item.id) }"
              role="button"
              tabindex="0"
              @click="openDetail(item)"
              @keydown.enter="openDetail(item)"
            >
              <div class="collection-card__head">
                <NCheckbox
                  :checked="selected.has(item.id)"
                  @update:checked="toggleSelect(item.id)"
                  @click.stop
                />
                <span class="collection-card__icon">
                  <NIcon size="18"><AppIcon name="collection" /></NIcon>
                </span>
                <span class="collection-card__name">{{ item.name }}</span>
              </div>
              <div class="collection-card__meta">
                <span class="collection-card__count vt-num">{{ item.items.length }}</span>
                <span class="collection-card__label">{{ t('common.total', { n: item.items.length }) }}</span>
              </div>
            </article>
          </div>

          <div v-else class="collection-page__empty">
            <EmptyState
              :description="t('pages.collection.empty')"
              :hint="t('pages.collection.addItems')"
            >
              <template #action>
                <NButton size="small" secondary @click="$router.push('/resources/varfile')">
                  {{ t('pages.collection.goVarfile') }}
                </NButton>
              </template>
            </EmptyState>
          </div>
        </Panel>
      </section>
    </div>

    <!-- 新建分组 -->
    <NModal
      v-model:show="showNewGroup"
      preset="card"
      :title="t('pages.collection.newGroup')"
      style="width: 380px"
    >
      <NInput
        v-model:value="newGroupName"
        :placeholder="t('pages.collection.groupNamePlaceholder')"
        @keyup.enter="createGroup"
      />
      <template #footer>
        <div class="collection-page__modal-footer">
          <NButton size="small" @click="showNewGroup = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" size="small" @click="createGroup">{{ t('common.confirm') }}</NButton>
        </div>
      </template>
    </NModal>

    <!-- 合集详情：成员列表与移除（加入入口在 Var 文件页的批量操作） -->
    <NModal
      :show="detail !== null"
      preset="card"
      :title="detail?.name ?? ''"
      style="width: 560px"
      @update:show="(value: boolean) => { if (!value) detail = null }"
    >
      <div v-if="detail" class="collection-detail">
        <ul v-if="detail.items.length > 0" class="collection-detail__list">
          <li v-for="filename in detail.items" :key="filename" class="collection-detail__row">
            <span class="collection-detail__file">{{ filename }}</span>
            <NButton text type="error" size="tiny" @click="removeDetailItem(filename)">
              {{ t('pages.collection.removeItem') }}
            </NButton>
          </li>
        </ul>
        <EmptyState
          v-else
          :description="t('pages.collection.detailEmpty')"
          :hint="t('pages.collection.detailHint')"
        >
          <template #action>
            <NButton size="small" secondary @click="detail = null; $router.push('/resources/varfile')">
              {{ t('pages.collection.goVarfile') }}
            </NButton>
          </template>
        </EmptyState>
      </div>
      <template #footer>
        <div class="collection-page__modal-footer">
          <NButton size="small" @click="detail = null">{{ t('pages.collection.close') }}</NButton>
        </div>
      </template>
    </NModal>

    <!-- 批量修改分组 -->
    <NModal
      v-model:show="showMove"
      preset="card"
      :title="t('pages.collection.batchMove')"
      style="width: 380px"
    >
      <NSelect v-model:value="moveTarget" :options="moveOptions" />
      <template #footer>
        <div class="collection-page__modal-footer">
          <NButton size="small" @click="showMove = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" size="small" @click="applyMove">{{ t('common.confirm') }}</NButton>
        </div>
      </template>
    </NModal>
  </section>
</template>

<style scoped>
.collection-detail__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 360px;
  padding: 0;
  margin: 0;
  overflow: auto;
  list-style: none;
}

.collection-detail__row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 6px 8px;
  border-radius: var(--vt-radius-sm);
}

.collection-detail__row:hover {
  background: var(--vt-bg-hover);
}

.collection-detail__file {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.collection-page__explorer {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
}

.collection-page__groups {
  flex: none;
  width: 210px;
  overflow: auto;
}

.collection-page__groups-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  padding: var(--vt-space-3);
}

.collection-page__groups-title {
  margin-bottom: var(--vt-space-2);
  font-size: var(--vt-font-size-lg);
  font-weight: 700;
  color: var(--vt-text-primary);
}

.collection-page__group {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-height: 32px;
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

.collection-page__group:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.collection-page__group--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.collection-page__group-name {
  flex: 1;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-page__group-count {
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.collection-page__group--active .collection-page__group-count {
  color: inherit;
}

.collection-page__group-del {
  flex: none;
  color: var(--vt-text-tertiary);
  cursor: pointer;
}

.collection-page__group-del:hover {
  color: var(--vt-error);
}

.collection-page__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.collection-page__input {
  width: 220px;
}

.collection-page__toolbar {
  flex: none;
}

/* 原版工具栏卡：两行、卡内 12px 16px、行间距 12px */
.collection-page__toolbar-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
}

.collection-page__toolbar-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
}

.collection-page__search {
  width: 260px;
}

.collection-page__sort {
  width: 180px;
}

/* 原版面包屑：26px 行高、可点链接 */
.collection-page__breadcrumb {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
  min-height: 26px;
  margin-top: calc(-1 * var(--vt-space-2));
}

.collection-page__crumb {
  padding: 4px 0;
  font: inherit;
  color: var(--vt-text-secondary);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
}

.collection-page__crumb:hover {
  color: var(--vt-primary-text);
}

.collection-page__crumb--current {
  color: var(--vt-text-tertiary);
  cursor: default;
}

.collection-page__crumb-sep {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.collection-page__spacer {
  flex: 1;
}

.collection-page__body {
  flex: 1;
  overflow: auto;
}

.collection-page__empty {
  display: grid;
  place-items: center;
  min-height: 320px;
}

.collection-page__modal-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

.collection-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: var(--vt-space-3);
}

/* 紧凑列表视图：同一份数据，行式排版 */
.collection-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.collection-list .collection-card {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: var(--vt-space-4);
}

.collection-card {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.collection-card:hover {
  border-color: var(--vt-primary-text);
  box-shadow: var(--vt-shadow-md);
}

.collection-card--selected {
  border-color: var(--vt-primary);
}

.collection-card__head {
  display: flex;
  gap: var(--vt-space-2-5);
  align-items: center;
  min-width: 0;
}

.collection-card__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  border-radius: var(--vt-radius-lg);
}

.collection-card__name {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-card__meta {
  display: flex;
  gap: var(--vt-space-1);
  align-items: baseline;
}

.collection-card__count {
  font-size: var(--vt-font-size-2xl);
  font-weight: 700;
  line-height: 1;
}

.collection-card__label {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>