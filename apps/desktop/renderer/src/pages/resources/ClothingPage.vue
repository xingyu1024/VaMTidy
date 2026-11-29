<script setup lang="ts">
import { computed, h, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NDataTable,
  NIcon,
  NInput,
  NModal,
  NPagination,
  NTag,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import ClothingIndexModal from '../../components/clothing/ClothingIndexModal.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import type {
  ClothingCacheMeta,
  ClothingItem,
  ClothingPageResult,
  UnindexedClothingVar
} from '@vamtidy/contracts'

/**
 * 服饰资源工作台（原版 clothing）。
 *
 * 视觉按 1.2.2 实测重做：左侧 220px 侧栏（tree-item 34px）、右侧缩略图网格
 * auto-fit minmax(130px,1fr)、卡片 150px 黑底缩略图 + 渐变遮罩 + 来源/创建者徽章。
 * 原版整页会员制，本仓本地全量开放（D-03），不出现赞助入口。
 *
 * 数据层为服饰索引：进入页面先查索引分页；再 prepareIndex 检测未索引 VAR，
 * 有则弹「扫描到未索引的服饰 VAR」提示，逐包 parse 写索引后刷新。
 * 缩略图按需经 clothing.getThumbnail 读包内图片（base64），不解包整包。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const appStore = useAppStore()

type ViewMode = 'card' | 'table'
type GenderFilter = 'all' | 'Female' | 'Male'

const view = ref<ViewMode>('card')
const keyword = ref('')
const gender = ref<GenderFilter>('all')
const items = ref<ClothingItem[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const meta = ref<ClothingCacheMeta | null>(null)
const thumbs = reactive<Record<string, string>>({})
const selectedKeys = ref<string[]>([])

const showIndexModal = ref(false)
const unindexed = ref<UnindexedClothingVar[]>([])
const indexing = ref(false)
const indexDone = ref(0)
const checking = ref(false)

const showTagModal = ref(false)
const tagInput = ref('')

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

function itemKey(item: ClothingItem): string {
  return `${item.varPath}|${item.internalPath}`
}

const genderItems = computed(() => [
  { key: 'all' as const, label: t('pages.clothing.allClothing'), count: meta.value?.total ?? 0 },
  { key: 'Female' as const, label: 'Female', count: null },
  { key: 'Male' as const, label: 'Male', count: null }
])

async function loadThumbs(list: ClothingItem[]): Promise<void> {
  await Promise.all(
    list.map(async (item) => {
      if (!item.thumbnailPath) return
      const key = itemKey(item)
      if (thumbs[key]) return
      try {
        const res = (await api.clothing.getThumbnail(item.varPath, item.thumbnailPath)) as
          | { base64: string; mime: string }
          | null
        if (res) thumbs[key] = `data:${res.mime};base64,${res.base64}`
      } catch {
        // 单张缩略图失败不影响列表
      }
    })
  )
}

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const res = (await api.clothing.getCachePage({
      keyword: keyword.value || undefined,
      gender: gender.value === 'all' ? undefined : gender.value,
      page: page.value,
      pageSize: pageSize.value
    })) as ClothingPageResult
    items.value = res.items
    total.value = res.total
    meta.value = (await api.clothing.getCacheMeta()) as ClothingCacheMeta
    await loadThumbs(res.items)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function checkUnindexed(): Promise<void> {
  if (!hasRoot.value) return
  checking.value = true
  try {
    const list = (await api.clothing.prepareIndex(appStore.activeGameRoot)) as UnindexedClothingVar[]
    if (list.length > 0) {
      unindexed.value = list
      showIndexModal.value = true
    }
  } catch {
    // 检测失败不阻塞页面
  } finally {
    checking.value = false
  }
}

async function startIndex(paths: string[]): Promise<void> {
  indexing.value = true
  indexDone.value = 0
  for (const path of paths) {
    try {
      await api.clothing.parse(path, appStore.activeGameRoot)
    } catch {
      // 单包失败跳过，继续其余
    }
    indexDone.value += 1
  }
  indexing.value = false
  showIndexModal.value = false
  await refresh()
}

async function rescan(): Promise<void> {
  await refresh()
  await checkUnindexed()
}

function openTagModal(): void {
  tagInput.value = ''
  showTagModal.value = true
}

async function applyTags(): Promise<void> {
  const tags = tagInput.value.split(',').map((s) => s.trim()).filter(Boolean)
  for (const key of selectedKeys.value) {
    const [varPath, internalPath] = key.split('|')
    try {
      await api.clothing.saveUserTags(varPath, internalPath, tags)
    } catch {
      // 单项失败继续
    }
  }
  showTagModal.value = false
  selectedKeys.value = []
  await refresh()
}

const columns = computed<DataTableColumns<ClothingItem>>(() => [
  { type: 'selection' },
  { title: t('pages.clothing.colName'), key: 'name', ellipsis: { tooltip: true } },
  { title: t('pages.clothing.colCreator'), key: 'creator', width: 140, ellipsis: { tooltip: true } },
  { title: t('pages.clothing.colGender'), key: 'gender', width: 90 },
  {
    title: t('pages.clothing.colVar'),
    key: 'varPath',
    ellipsis: { tooltip: true },
    render: (row) => row.varPath.replace(/\\/g, '/').split('/').pop() ?? row.varPath
  },
  {
    title: t('pages.clothing.colTags'),
    key: 'userTags',
    width: 200,
    render: (row) =>
      row.userTags.length === 0
        ? '—'
        : row.userTags
            .slice(0, 3)
            .map((tag) =>
              h(NTag, { size: 'small', bordered: false, style: 'margin-right:4px' }, { default: () => tag })
            )
  }
])

function onSelectionChange(keys: (string | number)[]): void {
  selectedKeys.value = keys.map(String)
}

function clearFilters(): void {
  keyword.value = ''
  gender.value = 'all'
  page.value = 1
}

let keywordTimer: ReturnType<typeof setTimeout> | undefined
watch(keyword, () => {
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(() => {
    page.value = 1
    void refresh()
  }, 300)
})
watch([gender, page, pageSize], () => {
  void refresh()
})

onMounted(async () => {
  await refresh()
  await checkUnindexed()
})
</script>

<template>
  <div class="clothing">
    <PageTitle :title="t('pages.clothing.title')">
      <template #actions>
        <span class="clothing__meta">
          {{ t('pages.clothing.indexedVars', { n: meta?.scannedVars ?? 0 }) }}
        </span>
      </template>
    </PageTitle>

    <div class="clothing__explorer">
      <Panel class="clothing__source">
        <div class="clothing__source-inner">
          <div class="clothing__source-title">{{ t('pages.clothing.genderFilter') }}</div>
          <div class="clothing__tree">
            <button
              v-for="item in genderItems"
              :key="item.key"
              type="button"
              class="clothing__tree-item"
              :class="{ 'clothing__tree-item--active': gender === item.key }"
              @click="gender = item.key; page = 1"
            >
              <span class="clothing__tree-label">{{ item.label }}</span>
              <span v-if="item.count !== null" class="clothing__tree-count vt-num">{{ item.count }}</span>
            </button>
          </div>
        </div>
      </Panel>

      <section class="clothing__main">
        <Panel class="clothing__toolbar-panel">
          <div class="clothing__toolbar">
            <NInput
              v-model:value="keyword"
              :placeholder="t('pages.clothing.searchPlaceholder')"
              :input-props="{ 'aria-label': t('pages.clothing.searchPlaceholder') }"
              clearable
              size="small"
              class="clothing__search"
            />
            <NButton quaternary size="small" @click="clearFilters">
              {{ t('pages.clothing.clearFilters') }}
            </NButton>
            <div class="clothing__spacer" />
            <NButton
              size="small"
              secondary
              :aria-pressed="view === 'table'"
              @click="view = view === 'card' ? 'table' : 'card'"
            >
              {{ t('pages.clothing.tableView') }}
            </NButton>
            <NButton size="small" :loading="loading || checking" :disabled="!hasRoot" @click="rescan">
              {{ t('pages.clothing.checkIndex') }}
            </NButton>
          </div>
        </Panel>

        <Panel class="clothing__body" padded>
          <Skeleton v-if="loading && items.length === 0" variant="grid" :count="12" />

          <template v-else-if="items.length > 0">
            <NDataTable
              v-if="view === 'table'"
              :columns="columns"
              :data="items"
              :row-key="itemKey"
              :checked-row-keys="selectedKeys"
              size="small"
              :bordered="false"
              @update:checked-row-keys="onSelectionChange"
            />
            <div v-else class="clothing__grid">
              <article
                v-for="item in items"
                :key="itemKey(item)"
                class="clothing__card"
                tabindex="0"
                :title="item.internalPath"
              >
                <div class="clothing__thumb">
                  <img v-if="thumbs[itemKey(item)]" :src="thumbs[itemKey(item)]" :alt="item.name" loading="lazy" />
                  <span v-else class="clothing__thumb-empty">
                    <NIcon size="22"><AppIcon name="shirt" /></NIcon>
                  </span>
                  <span class="clothing__source-badge clothing__source-badge--var">VAR</span>
                  <span class="clothing__creator">{{ item.creator }}</span>
                  <span class="clothing__info">
                    <span class="clothing__name">{{ item.name }}</span>
                  </span>
                </div>
              </article>
            </div>
          </template>

          <EmptyState
            v-else-if="!hasRoot"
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
            v-else-if="total > 0"
            :description="t('pages.clothing.noMatches')"
            :hint="t('pages.clothing.noMatchesHint')"
          >
            <template #action>
              <NButton secondary @click="clearFilters">{{ t('pages.clothing.clearFilters') }}</NButton>
            </template>
          </EmptyState>

          <EmptyState
            v-else
            :description="t('pages.clothing.noClothing')"
            :hint="t('pages.clothing.noClothingHint')"
          >
            <template #action>
              <NButton :loading="loading" :disabled="!hasRoot" @click="rescan">
                {{ t('pages.clothing.checkIndex') }}
              </NButton>
            </template>
          </EmptyState>
        </Panel>

        <Panel class="clothing__footer">
          <div class="clothing__footer-inner">
            <span class="clothing__summary">
              {{
                selectedKeys.length > 0
                  ? t('pages.clothing.selected', { n: selectedKeys.length })
                  : t('pages.clothing.scannedCount', { n: total })
              }}
            </span>
            <NPagination
              v-if="total > 0"
              v-model:page="page"
              v-model:page-size="pageSize"
              :item-count="total"
              :page-sizes="[20, 50, 100]"
              show-size-picker
              size="small"
            />
            <div class="clothing__footer-actions">
              <NButton size="small" :disabled="selectedKeys.length === 0" @click="openTagModal">
                {{ t('pages.clothing.editTags') }}
              </NButton>
            </div>
          </div>
        </Panel>
      </section>
    </div>

    <ClothingIndexModal
      v-model:show="showIndexModal"
      :vars="unindexed"
      :indexing="indexing"
      :done="indexDone"
      @start="startIndex"
    />

    <NModal
      v-model:show="showTagModal"
      preset="card"
      :title="t('pages.clothing.tagModal.title')"
      style="width: 440px"
    >
      <p class="clothing__tag-hint">{{ t('pages.clothing.tagModal.hint', { n: selectedKeys.length }) }}</p>
      <NInput
        v-model:value="tagInput"
        :placeholder="t('pages.clothing.tagModal.placeholder')"
        size="small"
      />
      <template #footer>
        <div class="clothing__tag-footer">
          <NButton size="small" @click="showTagModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" size="small" @click="applyTags">{{ t('pages.clothing.tagModal.apply') }}</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.clothing {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.clothing__meta,
.clothing__summary {
  font-size: var(--vt-font-size-md);
  font-variant-numeric: tabular-nums;
  color: var(--vt-text-tertiary);
}

.clothing__explorer {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
  user-select: none;
}

.clothing__source {
  flex: none;
  width: 220px;
}

.clothing__source-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding: var(--vt-space-4);
}

.clothing__source-title {
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

.clothing__tree {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.clothing__tree-item {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
  padding: 0 10px;
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
  opacity: 0.72;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}

.clothing__tree-item:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.clothing__tree-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.clothing__tree-label {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__tree-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.clothing__tree-item--active .clothing__tree-count {
  color: inherit;
}

.clothing__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.clothing__toolbar-panel {
  flex: none;
}

.clothing__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  padding: var(--vt-space-3) var(--vt-space-4);
}

.clothing__search {
  width: 220px;
  max-width: 100%;
}

.clothing__spacer {
  flex: 1;
}

.clothing__body {
  flex: 1;
  overflow: auto;
}

.clothing__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  grid-auto-rows: min-content;
  gap: var(--vt-space-3);
  min-height: 120px;
}

.clothing__card {
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  border-radius: var(--vt-radius-lg);
  transition: box-shadow 0.25s ease, transform 0.25s ease;
}

.clothing__card:hover {
  box-shadow: var(--vt-shadow-md);
}

.clothing__card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

.clothing__thumb {
  position: relative;
  width: 100%;
  height: 150px;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-lg);
}

.clothing__thumb::after {
  position: absolute;
  inset: 0;
  content: '';
  background:
    linear-gradient(135deg, rgb(255 255 255 / 16%) 0%, transparent 46%),
    linear-gradient(315deg, rgb(8 10 20 / 22%) 0%, transparent 58%);
  mix-blend-mode: soft-light;
  opacity: 0.85;
  pointer-events: none;
}

.clothing__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.clothing__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 50%);
}

.clothing__source-badge {
  position: absolute;
  top: 6px;
  left: 8px;
  z-index: 3;
  padding: 2px 6px;
  font-size: 10px;
  font-weight: 600;
  color: #fff;
  border-radius: var(--vt-radius-sm);
}

.clothing__source-badge--var {
  background: rgb(32 128 240 / 85%);
}

.clothing__creator {
  position: absolute;
  top: 6px;
  right: 8px;
  z-index: 3;
  max-width: 80px;
  padding: 4px 8px;
  overflow: hidden;
  font-size: var(--vt-font-size-2xs);
  color: rgb(255 255 255 / 90%);
  text-overflow: ellipsis;
  white-space: nowrap;
  background: linear-gradient(rgb(0 0 0 / 70%), rgb(0 0 0 / 30%));
  border-radius: var(--vt-radius-sm);
}

.clothing__info {
  position: absolute;
  bottom: 0;
  z-index: 2;
  display: flex;
  gap: var(--vt-space-1);
  align-items: flex-end;
  justify-content: space-between;
  box-sizing: border-box;
  width: 100%;
  padding: 8px 8px 8px 12px;
  background: linear-gradient(rgb(0 0 0 / 0%), rgb(0 0 0 / 60%));
}

.clothing__name {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
  line-height: 1.2;
  color: #fff;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__footer {
  flex: none;
}

.clothing__footer-inner {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  min-height: var(--vt-footer-bar-height);
  padding: var(--vt-space-2) var(--vt-space-4);
}

.clothing__footer-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.clothing__tag-hint {
  margin: 0 0 var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.clothing__tag-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

@media (max-width: 900px) {
  .clothing__source {
    display: none;
  }
}
</style>