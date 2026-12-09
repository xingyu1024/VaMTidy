<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NIcon, NInput, NTag } from 'naive-ui'
import Panel from '../common/Panel.vue'
import EmptyState from '../common/EmptyState.vue'
import AppIcon from '../common/AppIcon.vue'
import type { CollectionView } from '../../db/repositories'
import { formatDate } from '../../utils/format'

/**
 * 合集详情子视图（对齐 1.2.2 实测版式，U19）。
 *
 * 原版结构（1200×800）：
 * - 头卡 992×99：左「返回」按钮（80×34）；缩略图 60×60 圆角 6（黑底）；
 *   名称 20px/600 + 两个类型标签（系统 / 动态）；描述 14px 次级；
 *   「N 个 VAR · 创建于 日期」13px 三级；右端「独占模式」开关 + 「编辑信息」按钮
 * - 工具卡 992×106：行1 搜索(208+46 连体) / 右端「N 条」+ 视图分段 + 视图切换；
 *   行2 全选 / 反选 / 清空 …… 右端 批量标签 / 批量评分 / 批量移除
 * - 结果区：空态居中（图标 + 说明），有成员时按图片/列表视图渲染 VAR 卡片
 *
 * 成员是 VAR 文件名（与 Var 页「加入合集」同一套 `varFilename`），
 * 卡片/行只展示文件名与移除入口——不在详情里再解析包元数据，
 * 避免与 Var 页的索引缓存重复。
 */

const props = defineProps<{
  collection: CollectionView
  typeLabel: string
}>()

const emit = defineEmits<{
  back: []
  edit: []
  removeMember: [filename: string]
  addMembers: [filenames: string[]]
}>()

const { t } = useI18n()

const keyword = ref('')
const view = ref<'grid' | 'list'>('grid')
const selected = ref<Set<string>>(new Set())
const adding = ref(false)
const newMember = ref('')

const members = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const list = props.collection.items
  return q ? list.filter((name) => name.toLowerCase().includes(q)) : list
})

const createdLabel = computed(() =>
  formatDate(props.collection.createdAt ?? props.collection.updatedAt)
)

watch(
  () => props.collection.id,
  () => {
    selected.value = new Set()
    keyword.value = ''
    adding.value = false
  }
)

function toggleSelect(filename: string): void {
  const next = new Set(selected.value)
  if (next.has(filename)) next.delete(filename)
  else next.add(filename)
  selected.value = next
}

function selectAll(): void {
  selected.value = new Set(members.value)
}

function invertSelection(): void {
  const next = new Set<string>()
  for (const name of members.value) if (!selected.value.has(name)) next.add(name)
  selected.value = next
}

function removeSelected(): void {
  for (const name of selected.value) emit('removeMember', name)
  selected.value = new Set()
}

function submitMember(): void {
  const name = newMember.value.trim()
  if (!name) return
  emit('addMembers', [name])
  newMember.value = ''
  adding.value = false
}
</script>

<template>
  <div class="collection-detail-view">
    <!-- 头卡：返回 / 缩略图 / 名称 + 类型标签 / 描述 / 计数与创建时间 / 独占模式 + 编辑信息 -->
    <Panel class="collection-detail__head">
      <div class="collection-detail__head-inner">
        <NButton class="collection-detail__back" @click="emit('back')">
          <template #icon
            ><NIcon :size="15"><AppIcon name="back" /></NIcon
          ></template>
          {{ t('pages.collection.back') }}
        </NButton>

        <div class="collection-detail__thumb">
          <img
            v-if="collection.customThumbnail"
            :src="collection.customThumbnail"
            :alt="collection.name"
            class="collection-detail__thumb-img"
          />
          <span v-else class="collection-detail__thumb-empty">
            <NIcon :size="26"><AppIcon name="collection" /></NIcon>
          </span>
        </div>

        <div class="collection-detail__meta">
          <div class="collection-detail__title-row">
            <h2 class="collection-detail__title">{{ collection.name }}</h2>
            <NTag size="small" :bordered="false">{{ t('pages.collection.sourceSystem') }}</NTag>
            <NTag size="small" :bordered="false" type="info">{{ typeLabel }}</NTag>
          </div>
          <p class="collection-detail__desc">{{ collection.description || '—' }}</p>
          <p class="collection-detail__count vt-num">
            {{
              t('pages.collection.detailMeta', { n: collection.items.length, date: createdLabel })
            }}
          </p>
        </div>

        <div class="collection-detail__head-actions">
          <span class="collection-detail__exclusive">{{ t('pages.collection.exclusive') }}</span>
          <span
            class="collection-detail__switch"
            :class="{ 'collection-detail__switch--on': collection.exclusive }"
          />
          <NButton secondary @click="emit('edit')">
            <template #icon
              ><NIcon :size="15"><AppIcon name="edit" /></NIcon
            ></template>
            {{ t('pages.collection.editInfo') }}
          </NButton>
        </div>
      </div>
    </Panel>

    <!-- 工具卡 -->
    <Panel class="collection-detail__toolbar">
      <div class="collection-detail__toolbar-inner">
        <div class="collection-detail__toolbar-row">
          <div class="collection-detail__search">
            <NInput
              v-model:value="keyword"
              :placeholder="t('pages.collection.detailSearchPlaceholder')"
              :input-props="{ 'aria-label': t('pages.collection.detailSearchPlaceholder') }"
              clearable
            />
            <NButton class="collection-detail__search-btn" :aria-label="t('common.search')">
              <template #icon
                ><NIcon :size="16"><AppIcon name="search" /></NIcon
              ></template>
            </NButton>
          </div>

          <div class="collection-detail__toolbar-spacer" />

          <span class="collection-detail__total vt-num">
            {{ t('pages.collection.detailCount', { n: members.length }) }}
          </span>
          <div
            class="collection-detail__views"
            role="group"
            :aria-label="t('pages.collection.viewLabel')"
          >
            <button
              type="button"
              class="collection-detail__view-btn"
              :class="{ 'collection-detail__view-btn--active': view === 'grid' }"
              :aria-pressed="view === 'grid'"
              :aria-label="t('pages.collection.imageView')"
              @click="view = 'grid'"
            >
              <NIcon :size="15"><AppIcon name="grid" /></NIcon>
              <span v-if="view === 'grid'">{{ t('pages.collection.imageView') }}</span>
            </button>
            <button
              type="button"
              class="collection-detail__view-btn"
              :class="{ 'collection-detail__view-btn--active': view === 'list' }"
              :aria-pressed="view === 'list'"
              :aria-label="t('pages.collection.tableView')"
              @click="view = 'list'"
            >
              <NIcon :size="15"><AppIcon name="list" /></NIcon>
              <span v-if="view === 'list'">{{ t('pages.collection.tableView') }}</span>
            </button>
          </div>
        </div>

        <div class="collection-detail__toolbar-row">
          <NButton :disabled="members.length === 0" @click="selectAll">
            {{ t('common.selectAll') }}
          </NButton>
          <NButton :disabled="members.length === 0" @click="invertSelection">
            {{ t('pages.collection.invert') }}
          </NButton>
          <NButton
            secondary
            class="collection-detail__icon-btn"
            :disabled="selected.size === 0"
            :aria-label="t('pages.collection.clearSelection')"
            @click="selected = new Set()"
          >
            <template #icon
              ><NIcon :size="15"><AppIcon name="close" /></NIcon
            ></template>
          </NButton>

          <div class="collection-detail__toolbar-spacer" />

          <NButton secondary @click="adding = !adding">
            <template #icon
              ><NIcon :size="15"><AppIcon name="add" /></NIcon
            ></template>
            {{ t('pages.collection.addMember') }}
          </NButton>
          <NButton secondary :disabled="selected.size === 0" @click="removeSelected">
            {{ t('pages.collection.batchRemove') }}
          </NButton>
        </div>

        <div v-if="adding" class="collection-detail__add-row">
          <NInput
            v-model:value="newMember"
            :placeholder="t('pages.collection.addMemberPlaceholder')"
            @keyup.enter="submitMember"
          />
          <NButton type="primary" :disabled="!newMember.trim()" @click="submitMember">
            {{ t('common.confirm') }}
          </NButton>
          <NButton secondary @click="adding = false">{{ t('common.cancel') }}</NButton>
        </div>
      </div>
    </Panel>

    <!-- 结果区 -->
    <Panel class="collection-detail__body" padded>
      <template v-if="members.length > 0">
        <div v-if="view === 'grid'" class="collection-detail__grid">
          <article
            v-for="filename in members"
            :key="filename"
            class="collection-detail__card"
            :class="{ 'collection-detail__card--selected': selected.has(filename) }"
            :title="filename"
          >
            <span class="collection-detail__card-check" @click.stop>
              <NCheckbox
                :checked="selected.has(filename)"
                :aria-label="filename"
                @update:checked="toggleSelect(filename)"
              />
            </span>
            <span class="collection-detail__card-name">{{ filename }}</span>
            <NButton
              text
              type="error"
              size="tiny"
              class="collection-detail__card-remove"
              @click="emit('removeMember', filename)"
            >
              {{ t('pages.collection.removeItem') }}
            </NButton>
          </article>
        </div>

        <table v-else class="collection-detail__table">
          <thead>
            <tr>
              <th class="collection-detail__check-col" />
              <th>{{ t('pages.collection.memberFile') }}</th>
              <th class="collection-detail__action-col">{{ t('common.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="filename in members" :key="filename">
              <td class="collection-detail__check-col">
                <NCheckbox
                  :checked="selected.has(filename)"
                  :aria-label="filename"
                  @update:checked="toggleSelect(filename)"
                />
              </td>
              <td class="collection-detail__file">{{ filename }}</td>
              <td class="collection-detail__action-col">
                <NButton text type="error" size="tiny" @click="emit('removeMember', filename)">
                  {{ t('pages.collection.removeItem') }}
                </NButton>
              </td>
            </tr>
          </tbody>
        </table>
      </template>

      <div v-else class="collection-detail__empty">
        <EmptyState
          :description="t('pages.collection.detailEmpty')"
          :hint="t('pages.collection.detailHint')"
        >
          <template #action>
            <NButton size="small" secondary @click="adding = true">
              {{ t('pages.collection.addMember') }}
            </NButton>
          </template>
        </EmptyState>
      </div>
    </Panel>
  </div>
</template>

<style scoped>
.collection-detail-view {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-height: 0;
}

/* 头卡：内容 12/16，单行 60 高元素 */
.collection-detail__head-inner {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 12px 16px;
}

.collection-detail__back {
  flex: none;
  min-width: 80px;
}

.collection-detail__thumb {
  flex: none;
  width: 60px;
  height: 60px;
  overflow: hidden;
  background: #000;
  border-radius: 6px;
}

.collection-detail__thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.collection-detail__thumb-empty {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  color: rgb(255 255 255 / 55%);
}

.collection-detail__meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.collection-detail__title-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.collection-detail__title {
  margin: 0;
  font-size: 20px;
  font-weight: 400;
  line-height: 1.4;
}

.collection-detail__desc {
  margin: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-detail__count {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.collection-detail__head-actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
}

.collection-detail__exclusive {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

/* 独占模式开关（原版 n-switch，只读展示当前值） */
.collection-detail__switch {
  position: relative;
  width: 34px;
  height: 18px;
  background: var(--vt-border);
  border-radius: 9px;
  transition: background-color 0.2s ease;
}

.collection-detail__switch::after {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  content: '';
  background: #fff;
  border-radius: 50%;
  transition: transform 0.2s ease;
}

.collection-detail__switch--on {
  background: var(--vt-primary);
}

.collection-detail__switch--on::after {
  transform: translateX(16px);
}

/* 工具卡：两行 34 + 12 间距 */
.collection-detail__toolbar-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: 12px 16px;
}

.collection-detail__toolbar-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.collection-detail__toolbar-spacer {
  flex: 1;
}

.collection-detail__search {
  display: flex;
  flex: none;
  width: 254px;
}

.collection-detail__search :deep(.n-input) {
  flex: 1;
  min-width: 0;
}

.collection-detail__search :deep(.n-input .n-input__border),
.collection-detail__search :deep(.n-input .n-input__state-border) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.collection-detail__search-btn {
  flex: none;
  width: 46px;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.collection-detail__icon-btn {
  width: 46px;
}

.collection-detail__total {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.collection-detail__views {
  display: inline-flex;
  overflow: hidden;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.collection-detail__view-btn {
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

.collection-detail__view-btn:first-child {
  border-left: none;
}

.collection-detail__view-btn--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
}

.collection-detail__add-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

/* 成员网格：沿用 Var 页的 5 列密度 */
.collection-detail__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
}

.collection-detail__card {
  position: relative;
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 10px 12px 10px 34px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.collection-detail__card--selected {
  border-color: var(--vt-primary);
}

.collection-detail__card-check {
  position: absolute;
  top: 50%;
  left: 10px;
  transform: translateY(-50%);
}

.collection-detail__card-name {
  flex: 1;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-detail__card-remove {
  flex: none;
}

.collection-detail__table {
  width: 100%;
  font-size: var(--vt-font-size-md);
  border-collapse: collapse;
}

.collection-detail__table th {
  padding: 10px 12px;
  font-weight: 400;
  color: var(--vt-text-secondary);
  text-align: left;
  background: var(--vt-bg-elevated);
  border-bottom: 1px solid var(--vt-divider);
}

.collection-detail__table td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.collection-detail__check-col {
  width: 48px;
}

.collection-detail__action-col {
  width: 110px;
  text-align: right;
}

.collection-detail__file {
  word-break: break-all;
}

.collection-detail__empty {
  display: grid;
  flex: 1;
  place-items: center;
  padding: 48px 0;
}
</style>
