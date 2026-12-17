<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NButtonGroup,
  NCheckbox,
  NIcon,
  NInput,
  NInputGroup,
  NModal,
  NPagination,
  NSelect,
  useMessage
} from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import PresetSelectModal from '../preset/PresetSelectModal.vue'
import { api } from '../../api'
import {
  loadCollections,
  queryPackageDependencies,
  queryPackages,
  resolvePresetVarNames,
  type CollectionView,
  type PackageRecord
} from '../../db/repositories'
import { formatBytes } from '../../utils/format'
import { mapConcurrent } from '../../utils/concurrency'
import { joinRoot } from '../../utils/path'
import { expandDependencyFiles } from '../../utils/var-filter'

/**
 * 「选择 VAR 文件」弹窗（原版 `VarFilesSelectModal`，1.2.2 实测 1066×646）。
 *
 * 结构与实测一致：头部 标题 + 「已选择 N 个文件」+ 取消/保存选择；
 * 工具行 搜索 / 筛选合集 / 高级筛选 / 从预设选择 ··· 信息视图；
 * 次行 全选 / 反选 / 清空 / 查看已选 + 带上依赖；
 * 主体 左「资源库目录」树（220）+ 右侧卡片网格 + 分页。
 */

const props = withDefaults(
  defineProps<{ show: boolean; root: string; initial?: readonly string[] }>(),
  { initial: () => [] }
)
const emit = defineEmits<{
  'update:show': [value: boolean]
  confirm: [varNames: string[]]
}>()

const { t } = useI18n()
const message = useMessage()

const PAGE_SIZE = 20
const packages = ref<PackageRecord[]>([])
const collections = ref<CollectionView[]>([])
const loading = ref(false)
const keyword = ref('')
const dirFilter = ref('')
const page = ref(1)
const selected = ref<Set<string>>(new Set())
const withDependencies = ref(false)
const view = ref<'info' | 'image'>('info')
const collectionFilter = ref<string[]>([])
const showAdvanced = ref(false)
const showPresets = ref(false)
const viewSelected = ref(false)

const favoriteNames = ref<Set<string>>(new Set())
const hiddenNames = ref<Set<string>>(new Set())
const categories = ref<string[]>([])
const excludeCategories = ref<string[]>([])
const favoriteFilter = ref<'all' | 'favorite' | 'notFavorite'>('all')
const hiddenFilter = ref<'all' | 'hidden' | 'visible'>('all')
const statusFilter = ref<'all' | 'normal' | 'abnormal'>('all')

const CATEGORIES = ['looks', 'clothes', 'hair', 'scene', 'plugin', 'pose', 'assets', 'other']

const addonDir = computed(() =>
  props.root ? joinRoot(props.root, 'AddonPackages').replace(/\\/g, '/') : ''
)

const prefsDir = computed(() => (props.root ? joinRoot(props.root, 'AddonPackagesFilePrefs') : ''))

function relDir(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/')
  const base = addonDir.value
  if (!base || !norm.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return ''
  const rest = norm.slice(base.length + 1)
  const index = rest.lastIndexOf('/')
  return index === -1 ? '' : rest.slice(0, index)
}

/** 左树首个层级 + 每层包数（原版树节点右侧计数）。 */
const tree = computed(() => {
  const counts = new Map<string, number>()
  for (const pkg of packages.value) {
    const top = relDir(pkg.filePath).split('/')[0]
    if (top) counts.set(top, (counts.get(top) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
    .map(([name, count]) => ({ name, count }))
})

const collectionMembers = computed<Set<string> | null>(() => {
  if (collectionFilter.value.length === 0) return null
  const out = new Set<string>()
  for (const id of collectionFilter.value) {
    const found = collections.value.find((item) => item.id === id)
    for (const item of found?.items ?? []) out.add(item)
  }
  return out
})

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const members = collectionMembers.value
  return packages.value.filter((pkg) => {
    if (dirFilter.value) {
      const dir = relDir(pkg.filePath)
      if (dir !== dirFilter.value && !dir.startsWith(`${dirFilter.value}/`)) return false
    }
    if (members && !members.has(pkg.fileName)) return false
    if (q && !pkg.fileName.toLowerCase().includes(q)) return false
    if (categories.value.length > 0 && !categories.value.includes(pkg.category)) return false
    if (excludeCategories.value.length > 0 && excludeCategories.value.includes(pkg.category)) {
      return false
    }
    if (favoriteFilter.value === 'favorite' && !favoriteNames.value.has(pkg.fileName)) return false
    if (favoriteFilter.value === 'notFavorite' && favoriteNames.value.has(pkg.fileName))
      return false
    if (hiddenFilter.value === 'hidden' && !hiddenNames.value.has(pkg.fileName)) return false
    if (hiddenFilter.value === 'visible' && hiddenNames.value.has(pkg.fileName)) return false
    if (statusFilter.value === 'normal' && pkg.parsingStatus !== 'Normal') return false
    if (statusFilter.value === 'abnormal' && pkg.parsingStatus === 'Normal') return false
    return true
  })
})

const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)))
const paged = computed(() =>
  filtered.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE)
)

const selectedList = computed(() => [...selected.value])

const collectionOptions = computed(() =>
  collections.value.map((item) => ({
    label: `${item.name}（${item.items.length}）`,
    value: item.id
  }))
)

const categoryOptions = computed(() =>
  CATEGORIES.map((value) => ({ label: t(`pages.varfile.categories.${value}`), value }))
)

const favoriteOptions = computed(() => [
  { label: t('pages.demand.editor.all'), value: 'all' },
  { label: t('pages.demand.editor.favoriteOnly'), value: 'favorite' },
  { label: t('pages.demand.editor.notFavorite'), value: 'notFavorite' }
])
const hiddenOptions = computed(() => [
  { label: t('pages.demand.editor.all'), value: 'all' },
  { label: t('pages.demand.editor.hiddenOnly'), value: 'hidden' },
  { label: t('pages.demand.editor.visibleOnly'), value: 'visible' }
])
const statusOptions = computed(() => [
  { label: t('pages.demand.editor.all'), value: 'all' },
  { label: t('pages.demand.editor.normalOnly'), value: 'normal' },
  { label: t('pages.demand.editor.abnormalOnly'), value: 'abnormal' }
])

const thumbs = new Map<string, string>()
const thumbVersion = ref(0)
const pending = new Set<string>()

function thumbOf(filePath: string): string | undefined {
  void thumbVersion.value
  return thumbs.get(filePath)
}

async function loadThumbs(list: readonly PackageRecord[]): Promise<void> {
  const want = list.filter((pkg) => !thumbs.has(pkg.filePath) && !pending.has(pkg.filePath))
  if (want.length === 0) return
  for (const pkg of want) pending.add(pkg.filePath)
  await mapConcurrent(want, 4, async (pkg) => {
    try {
      const res = (await api.var.thumbnail(pkg.filePath)) as { base64: string; mime: string } | null
      if (res) {
        thumbs.set(pkg.filePath, `data:${res.mime};base64,${res.base64}`)
        thumbVersion.value += 1
      }
    } catch {
      // 单张失败保留占位
    } finally {
      pending.delete(pkg.filePath)
    }
  })
}

watch([paged], () => void loadThumbs(paged.value), { immediate: true })

watch(
  () => props.show,
  (show) => {
    if (!show) return
    keyword.value = ''
    dirFilter.value = ''
    page.value = 1
    selected.value = new Set(props.initial ?? [])
    withDependencies.value = false
    collectionFilter.value = []
    categories.value = []
    excludeCategories.value = []
    favoriteFilter.value = 'all'
    hiddenFilter.value = 'all'
    statusFilter.value = 'all'
    viewSelected.value = false
    void reload()
  }
)

watch(
  [
    keyword,
    dirFilter,
    collectionFilter,
    categories,
    excludeCategories,
    favoriteFilter,
    hiddenFilter,
    statusFilter
  ],
  () => {
    page.value = 1
  }
)

async function reload(): Promise<void> {
  if (!props.root) {
    packages.value = []
    return
  }
  loading.value = true
  try {
    const [rows, collectionData, prefs] = await Promise.all([
      queryPackages(props.root, { requiredBy: false }),
      loadCollections().catch(() => ({ groups: [], collections: [] })),
      prefsDir.value
        ? (api.pref.allList(prefsDir.value) as Promise<{ fileName: string }[]>).catch(() => [])
        : Promise.resolve([] as { fileName: string }[])
    ])
    packages.value = rows
    collections.value = collectionData.collections
    const favorites = new Set<string>()
    const hidden = new Set<string>()
    for (const entry of prefs) {
      const lower = entry.fileName.toLowerCase()
      if (lower.endsWith('.fav')) favorites.add(entry.fileName.slice(0, -4))
      else if (lower.endsWith('.hide')) hidden.add(entry.fileName.slice(0, -5))
    }
    favoriteNames.value = favorites
    hiddenNames.value = hidden
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

function toggle(fileName: string, on: boolean): void {
  const next = new Set(selected.value)
  if (on) next.add(fileName)
  else next.delete(fileName)
  selected.value = next
}

function selectAll(): void {
  selected.value = new Set([...selected.value, ...filtered.value.map((pkg) => pkg.fileName)])
}

function invert(): void {
  const next = new Set(selected.value)
  for (const pkg of filtered.value) {
    if (next.has(pkg.fileName)) next.delete(pkg.fileName)
    else next.add(pkg.fileName)
  }
  selected.value = next
}

function clearSelection(): void {
  selected.value = new Set()
}

async function applyPreset(paths: string[]): Promise<void> {
  try {
    const names = await resolvePresetVarNames(props.root, paths)
    if (names.length === 0) {
      message.warning(t('pages.demand.editor.presetNoMatch'))
      return
    }
    selected.value = new Set([...selected.value, ...names])
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function confirm(): Promise<void> {
  if (selected.value.size === 0) {
    message.warning(t('pages.demand.editor.nothingSelected'))
    return
  }
  let files = [...selected.value]
  if (withDependencies.value) {
    const expanded = await expandDependencyFiles(files, packages.value, queryPackageDependencies)
    files = expanded.files
  }
  emit('confirm', files)
  emit('update:show', false)
}

function close(): void {
  emit('update:show', false)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="demand-picker"
    :closable="false"
    :style="{ width: 'min(1066px, calc(100vw - 40px))' }"
    @update:show="emit('update:show', $event)"
  >
    <template #header>
      <div class="demand-picker__head">
        <span class="demand-picker__title">{{ t('pages.demand.editor.pickerTitle') }}</span>
        <div class="demand-picker__head-extra">
          <span class="demand-picker__count">
            {{ t('pages.demand.editor.pickerSelected', { n: selected.size }) }}
          </span>
          <NButton @click="close">{{ t('pages.demand.editor.cancel') }}</NButton>
          <NButton type="primary" @click="confirm">
            {{ t('pages.demand.editor.saveSelection') }}
          </NButton>
        </div>
      </div>
    </template>

    <div class="demand-picker__toolbar">
      <NInputGroup class="demand-picker__search">
        <NInput
          v-model:value="keyword"
          :placeholder="t('pages.demand.editor.pickerSearch')"
          clearable
          @keydown.enter="page = 1"
        />
        <NButton :aria-label="t('pages.demand.search')" @click="page = 1">
          <template #icon
            ><NIcon :size="16"><AppIcon name="search" /></NIcon
          ></template>
        </NButton>
      </NInputGroup>
      <NSelect
        v-model:value="collectionFilter"
        multiple
        clearable
        max-tag-count="responsive"
        class="demand-picker__collections"
        :options="collectionOptions"
        :placeholder="t('pages.varfile.filterCollection')"
      />
      <NButton @click="showAdvanced = true">{{ t('pages.varfile.advancedFilter') }}</NButton>
      <NButton @click="showPresets = true">
        <template #icon
          ><NIcon :size="15"><AppIcon name="presetDots" /></NIcon
        ></template>
        {{ t('pages.varfile.fromPreset') }}
      </NButton>
      <div class="demand-picker__spacer" />
      <NButtonGroup>
        <NButton
          :type="view === 'info' ? 'primary' : 'default'"
          :secondary="view === 'info'"
          @click="view = 'info'"
        >
          {{ t('pages.varfile.views.info') }}
        </NButton>
        <NButton
          :type="view === 'image' ? 'primary' : 'default'"
          :secondary="view === 'image'"
          @click="view = 'image'"
        >
          {{ t('pages.varfile.views.image') }}
        </NButton>
      </NButtonGroup>
    </div>

    <div class="demand-picker__toolbar demand-picker__toolbar--second">
      <NButtonGroup>
        <NButton @click="selectAll">
          <template #icon
            ><NIcon :size="15"><AppIcon name="selectCircle" /></NIcon
          ></template>
          {{ t('common.selectAll') }}
        </NButton>
        <NButton @click="invert">
          <template #icon
            ><NIcon :size="15"><AppIcon name="invert" /></NIcon
          ></template>
          {{ t('pages.varfile.invert') }}
        </NButton>
        <NButton @click="clearSelection">{{ t('pages.varfile.selection.clear') }}</NButton>
      </NButtonGroup>
      <NButton
        v-if="selected.size > 0"
        type="primary"
        secondary
        @click="viewSelected = !viewSelected"
      >
        {{ t('pages.varfile.selection.viewSelected', { n: selected.size }) }}
      </NButton>
      <div class="demand-picker__spacer" />
      <NCheckbox v-model:checked="withDependencies">
        {{ t('pages.download.picker.withDependencies') }}
      </NCheckbox>
    </div>

    <div class="demand-picker__body">
      <aside class="demand-picker__tree">
        <p class="demand-picker__tree-title">{{ t('pages.varfile.dirTree') }}</p>
        <button
          type="button"
          class="demand-picker__tree-item"
          :class="{ 'demand-picker__tree-item--active': dirFilter === '' }"
          @click="dirFilter = ''"
        >
          {{ t('pages.demand.drawer.allDirs') }}
        </button>
        <button
          v-for="node in tree"
          :key="node.name"
          type="button"
          class="demand-picker__tree-item"
          :class="{ 'demand-picker__tree-item--active': dirFilter === node.name }"
          :title="node.name"
          @click="dirFilter = node.name"
        >
          <span class="demand-picker__tree-name">{{ node.name }}</span>
          <span class="demand-picker__tree-count vt-num">{{ node.count }}</span>
        </button>
      </aside>

      <div class="demand-picker__main">
        <div v-if="viewSelected && selectedList.length > 0" class="demand-picker__selected">
          <p
            v-for="name in selectedList"
            :key="name"
            class="demand-picker__picked-row"
            :title="name"
          >
            {{ name }}
          </p>
        </div>
        <p v-if="loading" class="demand-picker__empty">{{ t('common.loading') }}</p>
        <p v-else-if="paged.length === 0" class="demand-picker__empty">
          {{ t('pages.download.picker.noFiles') }}
        </p>
        <div
          v-else
          class="demand-picker__grid"
          :class="{ 'demand-picker__grid--info': view === 'info' }"
        >
          <article
            v-for="pkg in paged"
            :key="pkg.fileName"
            class="demand-picker__card"
            :class="{ 'demand-picker__card--active': selected.has(pkg.fileName) }"
            :title="pkg.fileName"
            @click="toggle(pkg.fileName, !selected.has(pkg.fileName))"
          >
            <span class="demand-picker__check">
              <NCheckbox
                :checked="selected.has(pkg.fileName)"
                :aria-label="pkg.fileName"
                @click.stop
                @update:checked="(on: boolean) => toggle(pkg.fileName, on)"
              />
            </span>
            <div class="demand-picker__thumb">
              <img
                v-if="thumbOf(pkg.filePath)"
                :src="thumbOf(pkg.filePath)"
                :alt="pkg.packageName"
                loading="lazy"
              />
              <NIcon v-else :size="20"><AppIcon name="cube" /></NIcon>
            </div>
            <div class="demand-picker__name">
              <span class="demand-picker__creator">{{ pkg.creator }}.</span>{{ pkg.packageName
              }}<span class="demand-picker__version">.{{ pkg.version }}</span>
            </div>
            <dl v-if="view === 'info'" class="demand-picker__meta">
              <div>
                <dt>{{ t('pages.varfile.columns.dependenciesCount') }}</dt>
                <dd>{{ pkg.dependenciesCount ?? 0 }}</dd>
              </div>
              <div>
                <dt>{{ t('pages.varfile.size') }}</dt>
                <dd>{{ formatBytes(pkg.size) }}</dd>
              </div>
            </dl>
          </article>
        </div>
        <NPagination
          v-if="pageCount > 1"
          v-model:page="page"
          class="demand-picker__pagination"
          :page-count="pageCount"
          :page-slot="7"
        />
      </div>
    </div>

    <!-- 高级筛选：筛选/排除类型 + 用户偏好 + 文件状态 -->
    <NModal
      v-model:show="showAdvanced"
      preset="card"
      :title="t('pages.demand.editor.advancedTitle')"
      style="width: 520px"
    >
      <div class="demand-picker__advanced">
        <div class="demand-picker__field">
          <span class="demand-picker__label">{{ t('pages.demand.editor.filterType') }}</span>
          <NSelect v-model:value="categories" multiple :options="categoryOptions" />
        </div>
        <div class="demand-picker__field">
          <span class="demand-picker__label">{{ t('pages.demand.editor.excludeType') }}</span>
          <NSelect v-model:value="excludeCategories" multiple :options="categoryOptions" />
        </div>
        <p class="demand-picker__label">{{ t('pages.demand.editor.userPreference') }}</p>
        <div class="demand-picker__field">
          <span>{{ t('pages.demand.editor.favorite') }}</span>
          <NSelect v-model:value="favoriteFilter" :options="favoriteOptions" />
        </div>
        <div class="demand-picker__field">
          <span>{{ t('pages.demand.editor.hidden') }}</span>
          <NSelect v-model:value="hiddenFilter" :options="hiddenOptions" />
        </div>
        <div class="demand-picker__field">
          <span>{{ t('pages.demand.editor.fileStatus') }}</span>
          <NSelect v-model:value="statusFilter" :options="statusOptions" />
        </div>
      </div>
    </NModal>

    <PresetSelectModal v-model:show="showPresets" @confirm="applyPreset" />
  </NModal>
</template>

<style scoped>
.demand-picker__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.demand-picker__title {
  font-size: 18px;
  font-weight: 500;
}

.demand-picker__head-extra {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.demand-picker__count {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.demand-picker__toolbar {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  margin-bottom: var(--vt-space-3);
}

.demand-picker__toolbar--second {
  margin-bottom: var(--vt-space-3);
}

.demand-picker__search {
  width: 260px;
}

.demand-picker__collections {
  width: 220px;
}

.demand-picker__spacer {
  flex: 1;
}

.demand-picker__body {
  display: flex;
  gap: var(--vt-space-3);
  height: min(520px, calc(100vh - 300px));
  min-height: 260px;
}

.demand-picker__tree {
  display: flex;
  flex: none;
  flex-direction: column;
  width: 220px;
  padding: 12px;
  overflow: auto;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-md);
}

.demand-picker__tree-title {
  margin: 0 0 8px;
  font-size: var(--vt-font-size-base);
  font-weight: 500;
}

.demand-picker__tree-item {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 4px 6px;
  overflow: hidden;
  font: inherit;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
}

.demand-picker__tree-item:hover {
  background: var(--vt-bg-hover);
}

.demand-picker__tree-item--active {
  color: var(--vt-primary-text);
  background: var(--vt-primary-soft);
}

.demand-picker__tree-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.demand-picker__tree-count {
  flex: none;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.demand-picker__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.demand-picker__empty {
  display: grid;
  flex: 1;
  place-items: center;
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

.demand-picker__grid {
  display: grid;
  flex: 1;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--vt-space-2);
  align-content: start;
  min-height: 0;
  overflow: auto;
}

.demand-picker__card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.demand-picker__card--active {
  border-color: var(--vt-primary);
  box-shadow: 0 0 0 1px var(--vt-primary) inset;
}

.demand-picker__check {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 1;
  display: grid;
  place-items: center;
  padding: 2px;
  background: var(--vt-bg-card);
  border-radius: var(--vt-radius-sm);
}

.demand-picker__thumb {
  display: grid;
  flex: none;
  place-items: center;
  height: 120px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-sunken);
}

.demand-picker__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.demand-picker__name {
  padding: 4px 8px;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.demand-picker__version,
.demand-picker__creator {
  color: var(--vt-text-tertiary);
}

.demand-picker__meta {
  display: flex;
  gap: 12px;
  margin: 0;
  padding: 0 8px 6px;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
}

.demand-picker__meta div {
  display: flex;
  gap: 4px;
}

.demand-picker__meta dt,
.demand-picker__meta dd {
  margin: 0;
}

.demand-picker__pagination {
  flex: none;
  align-self: flex-end;
  margin-top: var(--vt-space-2);
}

.demand-picker__advanced {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.demand-picker__field {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  font-size: var(--vt-font-size-base);
}

.demand-picker__field :deep(.n-select) {
  width: 240px;
}

.demand-picker__label {
  margin: 0;
  font-size: var(--vt-font-size-base);
  font-weight: 500;
  color: var(--vt-text-secondary);
}

.demand-picker__selected {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 2px;
  max-height: 120px;
  margin-bottom: var(--vt-space-2);
  padding: 6px 8px;
  overflow: auto;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
}

.demand-picker__picked-row {
  margin: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
