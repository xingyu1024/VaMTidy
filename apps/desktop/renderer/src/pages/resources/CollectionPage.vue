<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NDropdown,
  NIcon,
  NInput,
  NModal,
  NSelect,
  NTag,
  useMessage
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import CollectionDetail from '../../components/collection/CollectionDetail.vue'
import {
  addFilenamesToCollections,
  loadCollections,
  removeFilenameFromCollection,
  saveCollections,
  type CollectionGroupView,
  type CollectionView
} from '../../db/repositories'
import {
  BackupFormatError,
  parseCollectionBackup,
  serializeCollectionBackup
} from '../../utils/backup'
import { api } from '../../api'

/**
 * 合集标注（对齐 1.2.2 collection 页实测版式，U19）。
 *
 * 原版结构（CDP 实测 1200×800）：
 * - 工具栏卡 992×106：行1 搜索(208+46 连体) / 排序下拉 / 升序降序 / 视图切换 /
 *   备份还原 / 新建(80)；行2 全选(80) / 反选(80) / 清空(46) …… 批量修改分组(111) / 批量删除(83)
 * - 分组卡纵向堆叠，每张卡自带标题行「名称（N）」+ 右侧动作（新建合集 / 编辑 / 删除 / 折叠）；
 *   内容区 6 列网格，卡片 150×188：封面 148×148（圆角 6）+ 左上勾选 + 类型标签 +
 *   右上「···」（编辑信息 / 设置缩略图）+ 右下圆形计数徽章 + 底部名称条 38 高
 * - 列表视图：名称 / 描述 / 类型 / VAR 数量 / 更新时间 五列
 * - 点卡片进入合集详情（面包屑「全部合集 > 名称」）：头卡（返回 / 缩略图 / 名称 + 类型标签 /
 *   描述 / 「N 个 VAR · 创建于 日期」/ 独占模式开关 / 编辑信息）+ 工具卡 + 结果区
 *
 * 数据仍走 `CollectionDatabase`（与 1.2.2 同库同表）。首启按原版种子：分组
 * 「系统内置」（source=system）与「示例合集」（source=user），系统内置含三个合集——
 * S/A 级精选（dynamic，评分 ≥7）、最近发布（dynamic，30 天内新增）、收藏夹（manual）；
 * 示例合集含常用外观 / 待体验 / 常用场景三个手动合集（2026-12-02 实测 IDB）。
 */

const { t } = useI18n()
const message = useMessage()
const router = useRouter()

const groups = ref<CollectionGroupView[]>([])
const collections = ref<CollectionView[]>([])
const selected = ref<Set<string>>(new Set())
const collapsed = ref<Set<string>>(new Set())
const loading = ref(false)

const keyword = ref('')
type SortKey = 'updatedAt' | 'createdAt' | 'name'
const sortKey = ref<SortKey>('updatedAt')
const sortDesc = ref(true)
/** 视图：图片（网格 6 列）/ 列表（五列表格）。 */
const view = ref<'grid' | 'list'>('grid')

/** 当前打开的合集（详情子视图）；null 表示分组总览。 */
const activeId = ref<string | null>(null)

const showEdit = ref(false)
const editTarget = ref<CollectionView | null>(null)
const editName = ref('')
const editDescription = ref('')
const editGroup = ref('')
const editType = ref<'manual' | 'dynamic'>('manual')
const editExclusive = ref(false)

const showBatchMove = ref(false)
const batchTarget = ref('')

const showNewGroup = ref(false)
const newGroupName = ref('')

/** 新建合集弹窗（原版：名称 / 描述 / 所属分组 / 动态合集开关）。 */
const showCreate = ref(false)
const createGroupId = ref('')
const createName = ref('')
const createDescription = ref('')
const createDynamic = ref(false)

const showBackup = ref(false)

import { SEED_SYS_GROUP, seedCollectionsIfEmpty } from '../../utils/collectionSeed'

const activeCollection = computed(
  () => collections.value.find((item) => item.id === activeId.value) ?? null
)

function groupCollections(groupId: string): CollectionView[] {
  const q = keyword.value.trim().toLowerCase()
  const list = collections.value.filter((item) => item.groupId === groupId)
  const filtered = q ? list.filter((item) => item.name.toLowerCase().includes(q)) : list
  const dir = sortDesc.value ? -1 : 1
  return [...filtered].sort((a, b) => {
    switch (sortKey.value) {
      case 'name':
        return a.name.localeCompare(b.name, 'zh-CN') * dir
      case 'createdAt':
        return ((a.createdAt ?? 0) - (b.createdAt ?? 0)) * dir
      case 'updatedAt':
      default:
        return (a.updatedAt - b.updatedAt) * dir
    }
  })
}

const sortOptions = computed(() => [
  { label: t('pages.collection.sortUpdated'), value: 'updatedAt' },
  { label: t('pages.collection.sortCreated'), value: 'createdAt' },
  { label: t('pages.collection.sortName'), value: 'name' }
])

const groupOptions = computed(() =>
  groups.value.map((group) => ({ label: group.name, value: group.id }))
)

function isCollapsed(groupId: string): boolean {
  return collapsed.value.has(groupId)
}

function toggleCollapse(groupId: string): void {
  const next = new Set(collapsed.value)
  if (next.has(groupId)) next.delete(groupId)
  else next.add(groupId)
  collapsed.value = next
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const data = await loadCollections()
    groups.value = data.groups
    collections.value = data.collections
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
  if (groups.value.length === 0) {
    await seedDefaults()
  }
}

async function seedDefaults(): Promise<void> {
  await seedCollectionsIfEmpty(t)
  const data = await loadCollections()
  groups.value = data.groups
  collections.value = data.collections
}

async function persist(): Promise<void> {
  try {
    await saveCollections(groups.value, collections.value)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

onMounted(() => void load())

// ── 选择 ───────────────────────────────────────────────────────────

function toggleSelect(id: string): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

/** 原版「全选」按当前可见（搜索过滤后）合集勾选；系统内置合集不可选。 */
function selectAll(): void {
  selected.value = new Set(
    collections.value.filter((item) => !isSystem(item)).map((item) => item.id)
  )
}

function invertSelection(): void {
  const next = new Set<string>()
  for (const item of collections.value) {
    if (isSystem(item)) continue
    if (!selected.value.has(item.id)) next.add(item.id)
  }
  selected.value = next
}

function clearSelection(): void {
  selected.value = new Set()
}

// ── 合集增删改 ─────────────────────────────────────────────────────

function openCreate(groupId: string): void {
  createGroupId.value = groupId || groups.value[0]?.id || ''
  createName.value = ''
  createDescription.value = ''
  createDynamic.value = false
  showCreate.value = true
}

async function createCollection(): Promise<void> {
  const name = createName.value.trim()
  if (!name) return
  const id = `c-${Date.now()}`
  collections.value.push({
    id,
    name,
    groupId: createGroupId.value,
    items: [],
    updatedAt: Date.now(),
    createdAt: Date.now(),
    description: createDescription.value.trim(),
    type: createDynamic.value ? 'dynamic' : 'manual',
    customThumbnail: null
  })
  showCreate.value = false
  await persist()
  message.success(t('pages.collection.created'))
}

function openEdit(collection: CollectionView): void {
  editTarget.value = collection
  editName.value = collection.name
  editDescription.value = collection.description ?? ''
  editGroup.value = collection.groupId
  editType.value = collection.type === 'dynamic' ? 'dynamic' : 'manual'
  editExclusive.value = Boolean(collection.exclusive)
  showEdit.value = true
}

async function saveEdit(): Promise<void> {
  const target = editTarget.value
  if (!target) return
  const name = editName.value.trim()
  if (!name) return
  target.name = name
  target.description = editDescription.value.trim()
  target.groupId = editGroup.value
  target.type = editType.value
  target.exclusive = editExclusive.value
  target.updatedAt = Date.now()
  showEdit.value = false
  await persist()
  message.success(t('pages.collection.saved'))
}

async function deleteCollection(collection: CollectionView): Promise<void> {
  if (isSystem(collection)) return
  collections.value = collections.value.filter((item) => item.id !== collection.id)
  selected.value.delete(collection.id)
  await persist()
  message.success(t('pages.collection.deleted'))
}

async function createGroup(): Promise<void> {
  const name = newGroupName.value.trim()
  if (!name) return
  groups.value.push({ id: `g-${Date.now()}`, name, builtin: false })
  newGroupName.value = ''
  showNewGroup.value = false
  await persist()
}

async function removeGroup(group: CollectionGroupView): Promise<void> {
  if (group.builtin) return
  const fallback = groups.value.find((item) => !item.builtin)?.id ?? groups.value[0]?.id ?? ''
  for (const item of collections.value) if (item.groupId === group.id) item.groupId = fallback
  groups.value = groups.value.filter((item) => item.id !== group.id)
  await persist()
}

// ── 批量操作 ───────────────────────────────────────────────────────

function openBatchMove(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.collection.selectFirst'))
    return
  }
  batchTarget.value = groups.value[0]?.id ?? ''
  showBatchMove.value = true
}

async function applyBatchMove(): Promise<void> {
  for (const item of collections.value) {
    if (!selected.value.has(item.id) || isSystem(item)) continue
    item.groupId = batchTarget.value
    item.updatedAt = Date.now()
  }
  selected.value = new Set()
  showBatchMove.value = false
  await persist()
  message.success(t('pages.collection.moved'))
}

async function batchDelete(): Promise<void> {
  if (selected.value.size === 0) return
  // 系统内置合集永不被批量删除：即便选择集里混入了旧状态也在此兜底
  collections.value = collections.value.filter(
    (item) => !selected.value.has(item.id) || isSystem(item)
  )
  selected.value = new Set()
  await persist()
  message.success(t('pages.collection.deleted'))
}

// ── 备份 / 还原（原版「备份还原」弹窗三项：备份 / 恢复 / 从按需启动导入）──

/**
 * 「从按需启动备份」卡片里的跳转：先关弹窗再导航。
 *
 * 原本写成模板内联 `@click="showBackup = false; router.push(...)"`，
 * Prettier 拆成多行时丢掉了分号（Vue 模板内联表达式不会自动补），
 * 编译直接报 `Unexpected token`。抽成方法既能被格式化，也更好测。
 */
function closeBackupAndGoDemand(): void {
  showBackup.value = false
  void router.push('/launch/demand')
}

async function exportBackup(): Promise<void> {
  try {
    const content = serializeCollectionBackup(groups.value, collections.value)
    const saved = await api.path.saveTextFile('VaMTidy-合集备份.json', content)
    showBackup.value = false
    if (saved) message.success(t('pages.collection.backup.exported', { path: saved }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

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
    showBackup.value = false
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

// ── 详情子视图 ─────────────────────────────────────────────────────

function openDetail(collection: CollectionView): void {
  activeId.value = collection.id
  selected.value = new Set()
}

function backToOverview(): void {
  activeId.value = null
}

async function removeMember(filename: string): Promise<void> {
  const current = activeCollection.value
  if (!current) return
  try {
    await removeFilenameFromCollection(current.id, filename)
    current.items = current.items.filter((item) => item !== filename)
    message.success(t('pages.collection.removed'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function addMembers(filenames: string[]): Promise<void> {
  const current = activeCollection.value
  if (!current || filenames.length === 0) return
  try {
    const result = await addFilenamesToCollections([current.id], filenames)
    await load()
    message.success(t('pages.collection.addedCount', { n: result.added }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 系统内置合集（原版 source=system：卡头「系统」标签 + 🔒，不可编辑/删除/勾选）。 */
function isSystem(collection: CollectionView): boolean {
  return collection.groupId === SEED_SYS_GROUP
}

function collectionTypeLabel(collection: CollectionView): string {
  return collection.type === 'dynamic'
    ? t('pages.collection.typeDynamic')
    : t('pages.collection.typeManual')
}
</script>

<template>
  <section class="collection-page">
    <PageTitle :title="t('pages.collection.title')" />

    <!-- 详情子视图：面包屑「全部合集 > 名称」 -->
    <template v-if="activeCollection">
      <nav class="collection-page__breadcrumb" :aria-label="t('pages.collection.allCollections')">
        <button type="button" class="collection-page__crumb" @click="backToOverview">
          {{ t('pages.collection.allCollections') }}
        </button>
        <span class="collection-page__crumb-sep">/</span>
        <span class="collection-page__crumb collection-page__crumb--current">
          {{ activeCollection.name }}
        </span>
      </nav>

      <CollectionDetail
        :collection="activeCollection"
        :type-label="collectionTypeLabel(activeCollection)"
        @back="backToOverview"
        @edit="openEdit(activeCollection)"
        @remove-member="removeMember"
        @add-members="addMembers"
      />
    </template>

    <!-- 总览：工具栏 + 分组卡堆叠 -->
    <template v-else>
      <nav class="collection-page__breadcrumb" :aria-label="t('pages.collection.allCollections')">
        <span class="collection-page__crumb collection-page__crumb--current">
          {{ t('pages.collection.allCollections') }}
        </span>
      </nav>

      <Panel class="collection-page__toolbar">
        <div class="collection-page__toolbar-inner">
          <div class="collection-page__toolbar-row">
            <!-- 原版：208px 输入框 + 46px 方形搜索按钮 -->
            <div class="collection-page__search">
              <NInput
                v-model:value="keyword"
                :placeholder="t('pages.collection.searchPlaceholder')"
                :input-props="{ 'aria-label': t('pages.collection.searchPlaceholder') }"
                clearable
              />
              <NButton class="collection-page__search-btn" :aria-label="t('common.search')">
                <template #icon
                  ><NIcon :size="16"><AppIcon name="search" /></NIcon
                ></template>
              </NButton>
            </div>

            <div class="collection-page__toolbar-spacer" />

            <NSelect
              v-model:value="sortKey"
              class="collection-page__sort"
              :options="sortOptions"
              :aria-label="t('pages.collection.sortLabel')"
            />
            <NButton secondary class="collection-page__dir-btn" @click="sortDesc = !sortDesc">
              <template #icon>
                <NIcon :size="15"><AppIcon :name="sortDesc ? 'sortDesc' : 'sortAsc'" /></NIcon>
              </template>
              {{ sortDesc ? t('pages.collection.sortDesc') : t('pages.collection.sortAsc') }}
            </NButton>

            <!-- 视图切换：原版为两段图标，选中项带文字 + 薄荷底 -->
            <div
              class="collection-page__views"
              role="group"
              :aria-label="t('pages.collection.viewLabel')"
            >
              <button
                type="button"
                class="collection-page__view-btn"
                :class="{ 'collection-page__view-btn--active': view === 'grid' }"
                :aria-pressed="view === 'grid'"
                :aria-label="t('pages.collection.imageView')"
                @click="view = 'grid'"
              >
                <NIcon :size="15"><AppIcon name="grid" /></NIcon>
                <span v-if="view === 'grid'">{{ t('pages.collection.imageView') }}</span>
              </button>
              <button
                type="button"
                class="collection-page__view-btn"
                :class="{ 'collection-page__view-btn--active': view === 'list' }"
                :aria-pressed="view === 'list'"
                :aria-label="t('pages.collection.tableView')"
                @click="view = 'list'"
              >
                <NIcon :size="15"><AppIcon name="list" /></NIcon>
                <span v-if="view === 'list'">{{ t('pages.collection.tableView') }}</span>
              </button>
            </div>

            <NButton
              secondary
              class="collection-page__icon-btn"
              :aria-label="t('pages.collection.backup.title')"
              @click="showBackup = true"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="cloud" /></NIcon
              ></template>
            </NButton>

            <NDropdown
              trigger="click"
              :options="[
                { label: t('pages.collection.create'), key: 'collection' },
                { label: t('pages.collection.newGroup'), key: 'group' }
              ]"
              @select="
                (key: string) => (key === 'collection' ? openCreate('') : (showNewGroup = true))
              "
            >
              <NButton type="primary">
                <template #icon
                  ><NIcon :size="15"><AppIcon name="add" /></NIcon
                ></template>
                {{ t('pages.collection.create') }}
              </NButton>
            </NDropdown>
          </div>

          <div class="collection-page__toolbar-row">
            <NButton :disabled="collections.length === 0" @click="selectAll">
              {{ t('common.selectAll') }}
            </NButton>
            <NButton :disabled="collections.length === 0" @click="invertSelection">
              {{ t('pages.collection.invert') }}
            </NButton>
            <NButton
              secondary
              class="collection-page__icon-btn"
              :disabled="selected.size === 0"
              :aria-label="t('pages.collection.clearSelection')"
              @click="clearSelection"
            >
              <template #icon
                ><NIcon :size="15"><AppIcon name="close" /></NIcon
              ></template>
            </NButton>
            <span v-if="selected.size > 0" class="collection-page__selected vt-num">
              {{ t('pages.collection.selectedCount', { n: selected.size }) }}
            </span>

            <div class="collection-page__toolbar-spacer" />

            <NButton secondary :disabled="selected.size === 0" @click="openBatchMove">
              {{ t('pages.collection.batchMove') }}
            </NButton>
            <NButton secondary :disabled="selected.size === 0" @click="batchDelete">
              {{ t('pages.collection.batchDelete') }}
            </NButton>
          </div>
        </div>
      </Panel>

      <!-- 分组卡堆叠（原版：每组一张卡，标题行 + 6 列网格 / 五列列表） -->
      <div class="collection-page__groups">
        <Panel v-for="group in groups" :key="group.id" class="collection-group">
          <div class="collection-group__head">
            <span class="collection-group__title">
              {{ group.name }}（{{ groupCollections(group.id).length }}）
            </span>
            <div class="collection-group__actions">
              <template v-if="!group.builtin">
                <NButton size="small" @click="openCreate(group.id)">
                  {{ t('pages.collection.createShort') }}
                </NButton>
                <NButton size="small" @click="removeGroup(group)">
                  {{ t('common.delete') }}
                </NButton>
              </template>
              <NButton size="small" @click="toggleCollapse(group.id)">
                {{
                  isCollapsed(group.id)
                    ? t('pages.collection.expand')
                    : t('pages.collection.collapse')
                }}
              </NButton>
            </div>
          </div>

          <div v-if="!isCollapsed(group.id)" class="collection-group__body">
            <!-- 图片视图：原版 6 列网格，卡片 150×188 -->
            <div
              v-if="view === 'grid' && groupCollections(group.id).length > 0"
              class="collection-grid"
            >
              <article
                v-for="item in groupCollections(group.id)"
                :key="item.id"
                class="collection-card"
                :class="{ 'collection-card--selected': selected.has(item.id) }"
                role="button"
                tabindex="0"
                @click="openDetail(item)"
                @keydown.enter="openDetail(item)"
              >
                <div class="collection-card__cover">
                  <div class="collection-card__thumb">
                    <img
                      v-if="item.customThumbnail"
                      :src="item.customThumbnail"
                      :alt="item.name"
                      class="collection-card__thumb-img"
                    />
                    <span v-else class="collection-card__placeholder">
                      <NIcon :size="28"><AppIcon name="collection" /></NIcon>
                    </span>
                  </div>
                  <span class="collection-card__checkbox" @click.stop>
                    <NCheckbox
                      v-if="!isSystem(item)"
                      :checked="selected.has(item.id)"
                      :aria-label="item.name"
                      @update:checked="toggleSelect(item.id)"
                    />
                    <NIcon v-else :size="16" class="collection-card__lock"
                      ><AppIcon name="lock"
                    /></NIcon>
                  </span>
                  <NTag size="small" :bordered="false" class="collection-card__type">
                    {{ isSystem(item) ? t('pages.collection.sysTag') : collectionTypeLabel(item) }}
                  </NTag>
                  <NDropdown
                    v-if="!isSystem(item)"
                    trigger="click"
                    :options="[
                      { label: t('pages.collection.editInfo'), key: 'edit' },
                      { label: t('pages.collection.setThumbnail'), key: 'thumb' },
                      { label: t('common.delete'), key: 'delete' }
                    ]"
                    @select="
                      (key: string) => (key === 'delete' ? deleteCollection(item) : openEdit(item))
                    "
                  >
                    <button
                      type="button"
                      class="collection-card__more"
                      :aria-label="t('common.more')"
                      @click.stop
                    >
                      <NIcon :size="15"><AppIcon name="more" /></NIcon>
                    </button>
                  </NDropdown>
                  <span class="collection-card__badge vt-num">{{
                    item.type === 'dynamic' && item.items.length === 0
                      ? t('pages.collection.waiting')
                      : item.items.length
                  }}</span>
                </div>
                <div class="collection-card__footer">
                  <span class="collection-card__name" :title="item.name">{{ item.name }}</span>
                </div>
              </article>
            </div>

            <!-- 列表视图：名称 / 描述 / 类型 / VAR 数量 / 更新时间 -->
            <table v-else-if="groupCollections(group.id).length > 0" class="collection-table">
              <thead>
                <tr>
                  <th class="collection-table__check" />
                  <th>{{ t('pages.collection.columns.name') }}</th>
                  <th>{{ t('pages.collection.columns.description') }}</th>
                  <th class="collection-table__type">{{ t('pages.collection.columns.type') }}</th>
                  <th class="collection-table__num">{{ t('pages.collection.columns.count') }}</th>
                  <th class="collection-table__time">
                    {{ t('pages.collection.columns.updatedAt') }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="item in groupCollections(group.id)"
                  :key="item.id"
                  class="collection-table__row"
                  @click="openDetail(item)"
                >
                  <td class="collection-table__check" @click.stop>
                    <NCheckbox
                      :checked="selected.has(item.id)"
                      :aria-label="item.name"
                      @update:checked="toggleSelect(item.id)"
                    />
                  </td>
                  <td class="collection-table__name">{{ item.name }}</td>
                  <td class="collection-table__desc">{{ item.description || '—' }}</td>
                  <td class="collection-table__type">
                    <NTag size="small" :bordered="false">{{ collectionTypeLabel(item) }}</NTag>
                  </td>
                  <td class="collection-table__num vt-num">{{ item.items.length }}</td>
                  <td class="collection-table__time vt-num">
                    {{ new Date(item.updatedAt).toLocaleString('zh-CN') }}
                  </td>
                </tr>
              </tbody>
            </table>

            <div v-else class="collection-group__empty">
              {{ t('pages.collection.groupEmpty') }}
            </div>
          </div>
        </Panel>
      </div>
    </template>

    <!-- 新建合集：名称 / 描述 / 所属分组 / 动态合集 -->
    <NModal
      v-model:show="showCreate"
      preset="card"
      :title="t('pages.collection.create')"
      style="width: 520px"
    >
      <div class="collection-form">
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.name') }}</span>
          <NInput
            v-model:value="createName"
            :placeholder="t('pages.collection.form.namePlaceholder')"
            :maxlength="50"
            show-count
          />
        </label>
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.description') }}</span>
          <NInput
            v-model:value="createDescription"
            type="textarea"
            :rows="3"
            :placeholder="t('pages.collection.form.descriptionPlaceholder')"
            :maxlength="200"
            show-count
          />
        </label>
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.group') }}</span>
          <NSelect v-model:value="createGroupId" :options="groupOptions" />
        </label>
        <label class="collection-form__switch">
          <NCheckbox v-model:checked="createDynamic">
            {{ t('pages.collection.form.dynamic') }}
          </NCheckbox>
          <span class="collection-form__hint">{{ t('pages.collection.form.dynamicHint') }}</span>
        </label>
      </div>
      <template #footer>
        <div class="collection-form__footer">
          <NButton @click="showCreate = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :disabled="!createName.trim()" @click="createCollection">
            {{ t('common.create') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 编辑信息（原版卡片「···」→ 编辑信息） -->
    <NModal
      v-model:show="showEdit"
      preset="card"
      :title="t('pages.collection.editInfo')"
      style="width: 520px"
    >
      <div class="collection-form">
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.name') }}</span>
          <NInput v-model:value="editName" :maxlength="50" show-count />
        </label>
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.description') }}</span>
          <NInput
            v-model:value="editDescription"
            type="textarea"
            :rows="3"
            :maxlength="200"
            show-count
          />
        </label>
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.group') }}</span>
          <NSelect v-model:value="editGroup" :options="groupOptions" />
        </label>
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.type') }}</span>
          <NSelect
            v-model:value="editType"
            :options="[
              { label: t('pages.collection.typeManual'), value: 'manual' },
              { label: t('pages.collection.typeDynamic'), value: 'dynamic' }
            ]"
          />
        </label>
        <NCheckbox v-model:checked="editExclusive">
          {{ t('pages.collection.exclusive') }}
        </NCheckbox>
      </div>
      <template #footer>
        <div class="collection-form__footer">
          <NButton @click="showEdit = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :disabled="!editName.trim()" @click="saveEdit">
            {{ t('common.save') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 批量修改分组 -->
    <NModal
      v-model:show="showBatchMove"
      preset="card"
      :title="t('pages.collection.batchMoveTitle', { n: selected.size })"
      style="width: 420px"
    >
      <div class="collection-form">
        <label class="collection-form__field">
          <span class="collection-form__label">{{ t('pages.collection.form.group') }}</span>
          <NSelect v-model:value="batchTarget" :options="groupOptions" />
        </label>
      </div>
      <template #footer>
        <div class="collection-form__footer">
          <NButton @click="showBatchMove = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" @click="applyBatchMove">{{ t('common.save') }}</NButton>
        </div>
      </template>
    </NModal>

    <!-- 新建分组 / 重命名分组 -->
    <NModal
      v-model:show="showNewGroup"
      preset="card"
      :title="t('pages.collection.newGroup')"
      style="width: 380px"
    >
      <NInput
        v-model:value="newGroupName"
        :placeholder="t('pages.collection.groupNamePlaceholder')"
      />
      <template #footer>
        <div class="collection-form__footer">
          <NButton @click="showNewGroup = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :disabled="!newGroupName.trim()" @click="createGroup">
            {{ t('common.create') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 备份还原（原版「备份还原」弹窗：备份数据 / 恢复数据 / 从按需启动导入） -->
    <NModal
      v-model:show="showBackup"
      preset="card"
      :title="t('pages.collection.backup.title')"
      style="width: 560px"
    >
      <div class="collection-backup">
        <p class="collection-backup__lead">{{ t('pages.collection.backup.lead') }}</p>
        <div class="collection-backup__row">
          <div>
            <div class="collection-backup__name">{{ t('pages.collection.backup.export') }}</div>
            <div class="collection-backup__desc">{{ t('pages.collection.backup.exportHint') }}</div>
          </div>
          <NButton size="small" @click="exportBackup">
            {{ t('pages.collection.backup.exportAction') }}
          </NButton>
        </div>
        <div class="collection-backup__row">
          <div>
            <div class="collection-backup__name">{{ t('pages.collection.backup.import') }}</div>
            <div class="collection-backup__desc">{{ t('pages.collection.backup.importHint') }}</div>
          </div>
          <NButton size="small" @click="importBackup">
            {{ t('pages.collection.backup.importAction') }}
          </NButton>
        </div>
        <div class="collection-backup__row">
          <div>
            <div class="collection-backup__name">{{ t('pages.collection.backup.fromDemand') }}</div>
            <div class="collection-backup__desc">
              {{ t('pages.collection.backup.fromDemandHint') }}
            </div>
          </div>
          <NButton size="small" @click="closeBackupAndGoDemand()">
            {{ t('pages.collection.backup.fromDemandAction') }}
          </NButton>
        </div>
      </div>
    </NModal>
  </section>
</template>

<style scoped>
.collection-page {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  height: 100%;
  min-height: 0;
  overflow: auto;
}

/* 面包屑：原版 14px 次级文字，当前项加粗 */
.collection-page__breadcrumb {
  display: flex;
  flex: none;
  gap: 6px;
  align-items: center;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.collection-page__crumb {
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: none;
  border: none;
}

.collection-page__crumb--current {
  font-weight: 400;
  color: var(--vt-text-primary);
}

.collection-page__crumb-sep {
  color: var(--vt-text-tertiary);
}

/* 工具栏卡：内容 12/16，两行 34 高 */
.collection-page__toolbar {
  flex: none;
}

.collection-page__toolbar-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: 12px 16px;
}

.collection-page__toolbar-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  row-gap: var(--vt-space-2);
  align-items: center;
}

.collection-page__toolbar-spacer {
  flex: 1;
}

.collection-page__search {
  display: flex;
  flex: none;
  width: 254px;
}

.collection-page__search :deep(.n-input) {
  flex: 1;
  min-width: 0;
}

.collection-page__search :deep(.n-input .n-input__border),
.collection-page__search :deep(.n-input .n-input__state-border) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.collection-page__search-btn {
  flex: none;
  width: 46px;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.collection-page__sort {
  width: 148px;
}

.collection-page__dir-btn {
  min-width: 73px;
}

.collection-page__icon-btn {
  width: 46px;
}

.collection-page__selected {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

/* 视图分段控件（同 Var 页：一体圆角、选中薄荷底 + 主色文字） */
.collection-page__views {
  display: inline-flex;
  overflow: hidden;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.collection-page__view-btn {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  font: inherit;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  cursor: pointer;
  background: transparent;
  border: none;
  border-left: 1px solid var(--vt-border);
}

.collection-page__view-btn:first-child {
  border-left: none;
}

.collection-page__view-btn:hover {
  color: var(--vt-text-primary);
  background: var(--vt-bg-hover);
}

.collection-page__view-btn--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
}

/* 分组卡：标题行 + 内容区 16 */
.collection-page__groups {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.collection-group__head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px 0;
}

.collection-group__title {
  font-size: var(--vt-font-size-md);
  font-weight: 400;
  color: var(--vt-text-primary);
}

.collection-group__actions {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.collection-group__body {
  padding: 12px 16px 16px;
}

.collection-group__empty {
  padding: 4px 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
  opacity: 0.7;
}

/* 原版 6 列网格，gap 14/12 */
.collection-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px 12px;
}

/* 原版 collection-card：150×188，封面 148×148（圆角 6）、底部名称条 38 */
.collection-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  cursor: pointer;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: 3px;
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.collection-card:hover {
  border-color: color-mix(in srgb, var(--vt-primary) 45%, var(--vt-border));
  box-shadow: var(--vt-shadow-md);
}

.collection-card--selected {
  border-color: var(--vt-primary);
}

.collection-card__cover {
  position: relative;
  width: 100%;
  aspect-ratio: 1 / 1;
}

.collection-card__thumb {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #000;
  border-radius: 6px;
}

.collection-card__thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.collection-card__placeholder {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  color: rgb(255 255 255 / 55%);
}

.collection-card__checkbox {
  position: absolute;
  top: 8px;
  left: 8px;
}

.collection-card__lock {
  color: #fff;
}

.collection-card__type {
  position: absolute;
  top: 8px;
  left: 32px;
  border-radius: 2px;
}

.collection-card__more {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  color: #fff;
  cursor: pointer;
  background: rgb(0 0 0 / 35%);
  border: none;
  border-radius: 3px;
}

.collection-card__more:hover {
  background: rgb(0 0 0 / 55%);
}

/* 原版右下圆形徽章：主色底、白字 12、22 高 */
.collection-card__badge {
  position: absolute;
  right: 8px;
  bottom: 8px;
  min-width: 22px;
  padding: 0 7px;
  font-size: 12px;
  line-height: 22px;
  color: #fff;
  text-align: center;
  background: var(--vt-primary);
  border-radius: 11px;
}

.collection-card__footer {
  display: flex;
  align-items: center;
  height: 38px;
  padding: 0 10px;
}

.collection-card__name {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 列表视图：原版表头灰底、行高 46、分隔线 */
.collection-table {
  width: 100%;
  font-size: var(--vt-font-size-md);
  border-collapse: collapse;
}

.collection-table th {
  padding: 10px 12px;
  font-weight: 400;
  color: var(--vt-text-secondary);
  text-align: left;
  background: var(--vt-bg-elevated);
  border-bottom: 1px solid var(--vt-divider);
}

.collection-table td {
  padding: 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.collection-table__row {
  cursor: pointer;
}

.collection-table__row:hover {
  background: var(--vt-bg-hover);
}

.collection-table__check {
  width: 48px;
}

.collection-table__name {
  font-weight: 400;
}

.collection-table__desc {
  overflow: hidden;
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-table__type {
  width: 90px;
}

.collection-table__num {
  width: 110px;
  text-align: center;
}

.collection-table__time {
  width: 190px;
  color: var(--vt-text-secondary);
}

/* 表单 */
.collection-form {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.collection-form__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.collection-form__label {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.collection-form__switch {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.collection-form__hint {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.collection-form__footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

/* 备份还原弹窗 */
.collection-backup {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.collection-backup__lead {
  margin: 0;
  color: var(--vt-text-secondary);
}

.collection-backup__row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.collection-backup__name {
  font-weight: 400;
}

.collection-backup__desc {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

@media (max-width: 1100px) {
  .collection-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
