<script setup lang="ts">
import { computed, h, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NAlert,
  NButton,
  NCheckbox,
  NDataTable,
  NDrawer,
  NDrawerContent,
  NIcon,
  NInput,
  NModal,
  NPagination,
  NSpin,
  NTag,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import ClothingIndexModal from '../../components/clothing/ClothingIndexModal.vue'
import ClothingInsightsPanel from '../../components/clothing/ClothingInsightsPanel.vue'
import ClothingSceneModal from '../../components/clothing/ClothingSceneModal.vue'
import ClothingVariantsPanel from '../../components/clothing/ClothingVariantsPanel.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import type {
  ClothingCacheMeta,
  ClothingInsights,
  ClothingItem,
  ClothingPageResult,
  UnindexedClothingVar
} from '@vamtidy/contracts'
import { formatBytes } from '../../utils/format'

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
type UsageFilter = 'all' | 'used' | 'unused'
type TabKey = 'all' | 'byVar' | 'variants' | 'duplicates' | 'presets' | 'texture' | 'size'

const view = ref<ViewMode>('card')
/** 原版两个标签页：所有服饰 / 按Var查看（后者按所属 VAR 聚合展示）。 */
const activeTab = ref<TabKey>('all')
const keyword = ref('')
const gender = ref<GenderFilter>('all')
const usageFilter = ref<UsageFilter>('all')
const items = ref<ClothingItem[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const meta = ref<ClothingCacheMeta | null>(null)
const thumbs = reactive<Record<string, string>>({})
const selectedKeys = ref<string[]>([])
const insights = ref<ClothingInsights | null>(null)
const insightsLoading = ref(false)

/**
 * 「原文」抽屉：只读展示包内 `.vam` 的原始 JSON。
 *
 * 数据走 `var.readText`（按条目读，不解整个包）。没有 `vamPath` 的条目
 * ——纯贴图目录、`.vam` 解析失败——按钮禁用并给 tooltip，不伪造内容。
 */
const showRaw = ref(false)
const rawLoading = ref(false)
const rawText = ref('')
const rawTruncated = ref(false)
const rawByteLength = ref(0)
const rawItem = ref<ClothingItem | null>(null)

async function openRaw(item: ClothingItem): Promise<void> {
  if (!item.vamPath) return
  rawItem.value = item
  showRaw.value = true
  rawLoading.value = true
  rawText.value = ''
  rawTruncated.value = false
  try {
    const result = (await api.var.readText(item.varPath, item.vamPath)) as {
      text: string
      truncated: boolean
      byteLength: number
    }
    rawText.value = result.text
    rawTruncated.value = result.truncated
    rawByteLength.value = result.byteLength
  } catch (error) {
    rawText.value = ''
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    rawLoading.value = false
  }
}

const showIndexModal = ref(false)
const showSceneModal = ref(false)
const unindexed = ref<UnindexedClothingVar[]>([])
const indexing = ref(false)
const indexDone = ref(0)
const checking = ref(false)

const showTagModal = ref(false)
const tagInput = ref('')
const replaceBuiltInTags = ref(false)

/** 标签筛选（原版「标签筛选」卡：部位 + 种类复选框，多选取并集）。 */
const showTagFilter = ref(true)
const activeTags = ref<Set<string>>(new Set())
const partTagOptions = ['arms', 'feet', 'full body', 'hands', 'head', 'hip', 'legs', 'neck', 'torso']
const kindTagOptions = [
  'accessory', 'bodysuit', 'bottom', 'bra', 'dress', 'gloves', 'hair', 'jacket',
  'pants', 'shirt', 'shoes', 'shorts', 'skirt', 'socks', 'stockings', 'sweater', 'top', 'underwear'
]

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

function itemKey(item: ClothingItem): string {
  // 同目录可有多份 .vam（C-1），目录 internalPath 不足以区分；优先用 .vam 路径。
  return `${item.varPath}|${item.vamPath ?? item.internalPath}`
}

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
      root: hasRoot.value ? appStore.activeGameRoot : undefined,
      usage: usageFilter.value === 'all' ? undefined : usageFilter.value,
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

const isInsightsTab = computed(
  () => activeTab.value !== 'all' && activeTab.value !== 'byVar' && activeTab.value !== 'variants'
)
const isVariantTab = computed(() => activeTab.value === 'variants')
const isSpecialTab = computed(() => isInsightsTab.value || isVariantTab.value)

const insightsMode = computed<'duplicates' | 'texture' | 'presets' | 'size'>(() =>
  activeTab.value === 'duplicates' ||
  activeTab.value === 'texture' ||
  activeTab.value === 'presets' ||
  activeTab.value === 'size'
    ? activeTab.value
    : 'duplicates'
)

async function loadInsights(): Promise<void> {
  if (!hasRoot.value) {
    insights.value = null
    return
  }
  insightsLoading.value = true
  try {
    insights.value = (await api.clothing.getInsights(
      appStore.activeGameRoot
    )) as ClothingInsights
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    insightsLoading.value = false
  }
}

function openTextureMatch(name: string): void {
  activeTab.value = 'all'
  sourceFilter.value = 'all'
  usageFilter.value = 'all'
  keyword.value = name
  page.value = 1
  void refresh()
}

function usageLabel(item: ClothingItem): string {
  if (typeof item.usageCount !== 'number') return t('pages.clothing.usageUnknown')
  return item.usageCount === 0
    ? t('pages.clothing.unused')
    : t('pages.clothing.used', { n: item.usageCount })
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
  insights.value = null
  await refresh()
}

async function rescan(): Promise<void> {
  insights.value = null
  await refresh()
  await checkUnindexed()
  if (isInsightsTab.value) await loadInsights()
}

function openTagModal(): void {
  tagInput.value = ''
  replaceBuiltInTags.value = false
  showTagModal.value = true
}

async function applyTags(): Promise<void> {
  if (!hasRoot.value) {
    message.warning(t('pages.clothing.tagModal.noRoot'))
    return
  }
  const tags = tagInput.value.split(',').map((s) => s.trim()).filter(Boolean)
  let saved = 0
  let failed = 0
  for (const key of selectedKeys.value) {
    const splitAt = key.indexOf('|')
    if (splitAt < 0) {
      failed += 1
      continue
    }
    const varPath = key.slice(0, splitAt)
    const internalPath = key.slice(splitAt + 1)
    try {
      const ok = await api.clothing.saveUserTags(
        appStore.activeGameRoot,
        varPath,
        internalPath,
        tags,
        replaceBuiltInTags.value
      )
      if (ok) saved += 1
      else failed += 1
    } catch {
      failed += 1
    }
  }
  showTagModal.value = false
  selectedKeys.value = []
  await refresh()
  if (failed > 0) {
    message.warning(
      saved > 0
        ? t('pages.clothing.tagModal.partialFailed', { n: failed })
        : t('pages.clothing.tagModal.allFailed', { n: failed })
    )
  } else {
    message.success(t('pages.clothing.tagModal.saved', { n: saved }))
  }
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
    title: t('pages.clothing.colUsage'),
    key: 'usage',
    width: 110,
    render: (row) => usageLabel(row)
  },
  {
    title: t('pages.clothing.colSize'),
    key: 'sizeBytes',
    width: 100,
    render: (row) => formatBytes(row.sizeBytes ?? 0)
  },
  {
    title: t('pages.clothing.colRaw'),
    key: 'raw',
    width: 78,
    render: (row) =>
      h(
        NButton,
        {
          size: 'tiny',
          text: true,
          disabled: !row.vamPath,
          onClick: () => void openRaw(row)
        },
        { default: () => t('pages.clothing.colRaw') }
      )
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

function toggleTag(tag: string): void {
  const next = new Set(activeTags.value)
  if (next.has(tag)) next.delete(tag)
  else next.add(tag)
  activeTags.value = next
  page.value = 1
}

function clearFilters(): void {
  keyword.value = ''
  gender.value = 'all'
  usageFilter.value = 'all'
  activeTags.value = new Set()
  page.value = 1
}

/** 标签筛选在渲染层做并集过滤（索引层只支持单 tag 参数，避免重复 IPC）。 */
const visibleItems = computed(() => {
  if (activeTags.value.size === 0) return items.value
  const tags = activeTags.value
  return items.value.filter((item) => {
    const builtinTags = item.replaceBuiltInTags ? [] : item.builtinTags
    return builtinTags.some((tag) => tags.has(tag)) || item.userTags.some((tag) => tags.has(tag))
  })
})

/**
 * 服饰来源树（原版 sidebar-card「服饰来源」）。
 *
 * 原版是四层树：`[全部服饰] → 资源库中的服饰 → AddonPackages` 与
 * `游戏目录中的服饰 → VaM`。这里用同一组节点做扁平树，节点点击即按来源过滤
 * （AddonPackages / Custom），计数取当前页真实条目，不伪造数字。
 */
type SourceKey = 'all' | 'library' | 'game'

const sourceFilter = ref<SourceKey>('all')

function inLibrary(item: ClothingItem): boolean {
  return item.varPath.toLowerCase().includes('addonpackages')
}

function inGameDir(item: ClothingItem): boolean {
  return !inLibrary(item)
}

const sourceCounts = computed(() => {
  const list = visibleItems.value
  return {
    all: list.length,
    library: list.filter(inLibrary).length,
    game: list.filter(inGameDir).length
  }
})

const sourceTree = computed(() => {
  const counts = sourceCounts.value
  return [
    { key: 'all' as const, label: t('pages.clothing.sourceAll', { n: counts.all }), depth: 0 },
    { key: 'library' as const, label: t('pages.clothing.sourceLibrary', { n: counts.library }), depth: 1 },
    { key: 'game' as const, label: t('pages.clothing.sourceGame', { n: counts.game }), depth: 1 }
  ]
})

/** 来源过滤后的条目（树节点点击 → 列表/网格立即变化）。 */
const sourcedItems = computed(() => {
  if (sourceFilter.value === 'library') return visibleItems.value.filter(inLibrary)
  if (sourceFilter.value === 'game') return visibleItems.value.filter(inGameDir)
  return visibleItems.value
})

/** 按 VAR 查看用的分组（基于来源过滤后的条目）。 */
const varGroups = computed(() => {
  const map = new Map<string, ClothingItem[]>()
  for (const item of sourcedItems.value) {
    const list = map.get(item.varPath)
    if (list) list.push(item)
    else map.set(item.varPath, [item])
  }
  return [...map.entries()].map(([varPath, list]) => ({
    varPath,
    fileName: varPath.replace(/\\/g, '/').split('/').pop() ?? varPath,
    items: list
  }))
})

const tabs = computed(() => [
  { key: 'all', label: t('pages.clothing.tabs.all') },
  { key: 'byVar', label: t('pages.clothing.tabs.byVar') },
  { key: 'variants', label: t('pages.clothing.tabs.variants') },
  { key: 'duplicates', label: t('pages.clothing.tabs.duplicates') },
  { key: 'presets', label: t('pages.clothing.tabs.presets') },
  { key: 'texture', label: t('pages.clothing.tabs.texture') },
  { key: 'size', label: t('pages.clothing.tabs.size') }
])

let keywordTimer: ReturnType<typeof setTimeout> | undefined
watch(keyword, () => {
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(() => {
    page.value = 1
    void refresh()
  }, 300)
})
watch([gender, page, pageSize, usageFilter], () => {
  void refresh()
})

watch(activeTab, (tab) => {
  if (tab === 'variants') return
  if (tab === 'duplicates' || tab === 'presets' || tab === 'texture' || tab === 'size') {
    if (!insights.value && !insightsLoading.value) void loadInsights()
  } else {
    void refresh()
  }
})

onMounted(async () => {
  await refresh()
  await checkUnindexed()
})
</script>

<template>
  <div class="clothing">
    <PageTitle :title="t('pages.clothing.title')" />

    <!-- 原版两个标签页：所有服饰 / 按Var查看 -->
    <TagTabs v-model:value="activeTab" :items="tabs" class="clothing__tabs" />

    <!-- 原版常驻提醒：功能未完成 + 建议入口 -->
    <NAlert type="info" :bordered="true" class="clothing__warn">
      {{ t('pages.clothing.warn') }}
    </NAlert>

    <!-- 原版工具行：scan-all 靠右；第二行为搜索 + 两个下拉（全部 / 部位）。
         `.clothing__toolbar` 是自绘工具行钩子（既有 E2E 依赖），仍承载
         扫描与视图切换按钮；无库根时按钮禁用，但工具行本身保留。 -->
    <div class="clothing__toolbar">
      <NButton size="medium" :loading="loading || checking" :disabled="!hasRoot" class="clothing__scan-all" @click="rescan">
        {{ t('pages.clothing.scanAll') }}
      </NButton>
      <NButton size="medium" :loading="loading || checking" :disabled="!hasRoot" @click="rescan">
        {{ t('pages.clothing.checkIndex') }}
      </NButton>
      <NButton size="medium" :disabled="!hasRoot" @click="showSceneModal = true">
        {{ t('pages.clothing.sceneCheck') }}
      </NButton>
      <NButton
        size="medium"
        secondary
        :aria-pressed="view === 'table'"
        @click="view = view === 'table' ? 'card' : 'table'"
      >
        {{ t('pages.clothing.tableView') }}
      </NButton>
    </div>

    <div v-if="hasRoot && !isSpecialTab" class="clothing__filters">
      <NInput
        v-model:value="keyword"
        :placeholder="t('pages.clothing.searchPlaceholder')"
        :input-props="{ 'aria-label': t('pages.clothing.searchPlaceholder') }"
        clearable
        size="medium"
        class="clothing__search"
      />
      <NSelect
        :value="sourceFilter"
        size="medium"
        class="clothing__filter-select"
        :options="[
          { label: t('pages.clothing.allGender'), value: 'all' },
          { label: t('pages.clothing.sourceLibrary', { n: sourceCounts.library }), value: 'library' },
          { label: t('pages.clothing.sourceGame', { n: sourceCounts.game }), value: 'game' }
        ]"
        @update:value="(value: SourceKey) => (sourceFilter = value)"
      />
      <NSelect
        :value="gender"
        size="medium"
        class="clothing__filter-select clothing__filter-select--wide"
        :options="[
          { label: t('pages.clothing.allGender'), value: 'all' },
          { label: 'Female', value: 'Female' },
          { label: 'Male', value: 'Male' }
        ]"
        @update:value="(value: GenderFilter) => { gender = value; page = 1 }"
      />
      <NSelect
        :value="usageFilter"
        size="medium"
        class="clothing__filter-select"
        :options="[
          { label: t('pages.clothing.allUsage'), value: 'all' },
          { label: t('pages.clothing.usageUsedFilter'), value: 'used' },
          { label: t('pages.clothing.usageUnusedFilter'), value: 'unused' }
        ]"
        @update:value="(value: UsageFilter) => { usageFilter = value; page = 1 }"
      />
    </div>

    <!-- 原版「标签筛选」卡：部位 / 种类两组复选框 + 已选计数 + 清除 + 展开开关 -->
    <Panel v-if="hasRoot && !isSpecialTab" class="clothing__tag-card">
      <div class="clothing__tag-head">
        <h2 class="clothing__tag-title">{{ t('pages.clothing.tagFilterTitle') }}</h2>
        <div class="clothing__tag-head-actions">
          <span class="clothing__tag-count">{{ t('pages.clothing.selectedTags', { n: activeTags.size }) }}</span>
          <NButton size="medium" :disabled="activeTags.size === 0" @click="activeTags = new Set()">
            {{ t('pages.clothing.clearAllFilters') }}
          </NButton>
          <NButton size="medium" @click="showTagFilter = !showTagFilter">
            {{ showTagFilter ? t('pages.clothing.collapseTags') : t('pages.clothing.expandTags') }}
          </NButton>
        </div>
      </div>
      <div v-if="showTagFilter" class="clothing__tag-body">
        <p class="clothing__tag-label clothing__tag-label--strong">{{ t('pages.clothing.partTagsLabel') }}</p>
        <div class="clothing__tag-group">
          <NCheckbox
            v-for="tag in partTagOptions"
            :key="tag"
            :checked="activeTags.has(tag)"
            :label="tag"
            @update:checked="toggleTag(tag)"
          />
        </div>
        <p class="clothing__tag-label">{{ t('pages.clothing.kindTagsLabel') }}</p>
        <div class="clothing__tag-group">
          <NCheckbox
            v-for="tag in kindTagOptions"
            :key="tag"
            :checked="activeTags.has(tag)"
            :label="tag"
            @update:checked="toggleTag(tag)"
          />
        </div>
      </div>
    </Panel>

    <div class="clothing__explorer">
      <Panel v-if="!isSpecialTab" class="clothing__source" :title="t('pages.clothing.genderFilter')">
        <div class="clothing__tree">
          <!-- 原版 sidebar-card：header 12/16 + content 无内边距的 n-tree（行内自带 12px） -->
          <button
            v-for="node in sourceTree"
            :key="node.key"
            type="button"
            class="clothing__tree-item"
            :class="{ 'clothing__tree-item--active': node.key === sourceFilter }"
            :style="{ paddingLeft: `${10 + node.depth * 16}px` }"
            @click="sourceFilter = node.key"
          >
            <span class="clothing__tree-label">{{ node.label }}</span>
          </button>
        </div>
      </Panel>

      <section class="clothing__main">

        <Panel class="clothing__body" padded>
          <ClothingVariantsPanel v-if="isVariantTab" />

          <ClothingInsightsPanel
            v-else-if="isInsightsTab"
            :mode="insightsMode"
            :insights="insights"
            :loading="insightsLoading"
            @open-match="openTextureMatch"
          />

          <Skeleton v-else-if="loading && items.length === 0" variant="grid" :count="12" />

          <template v-else-if="sourcedItems.length > 0">
            <NDataTable
              v-if="view === 'table'"
              :columns="columns"
              :data="sourcedItems"
              :row-key="itemKey"
              :checked-row-keys="selectedKeys"
              size="small"
              :bordered="false"
              @update:checked-row-keys="onSelectionChange"
            />
            <!-- 按Var查看：同一 VAR 合并为一个分组块（原版第二标签页） -->
            <div v-else-if="activeTab === 'byVar'" class="clothing__var-list">
              <section v-for="group in varGroups" :key="group.varPath" class="clothing__var-group">
                <header class="clothing__var-head">
                  <span class="clothing__var-name" :title="group.varPath">{{ group.fileName }}</span>
                  <span class="clothing__var-count vt-num">{{ group.items.length }}</span>
                </header>
                <div class="clothing__grid">
                  <article
                    v-for="item in group.items"
                    :key="itemKey(item)"
                    class="clothing__card"
                    :class="{ 'clothing__card--selected': selectedKeys.includes(itemKey(item)) }"
                    tabindex="0"
                    :title="item.internalPath"
                    @click="onSelectionChange(selectedKeys.includes(itemKey(item)) ? selectedKeys.filter((key) => key !== itemKey(item)) : [...selectedKeys, itemKey(item)])"
                  >
                    <div class="clothing__thumb">
                      <img v-if="thumbs[itemKey(item)]" :src="thumbs[itemKey(item)]" :alt="item.name" loading="lazy" />
                      <span v-else class="clothing__thumb-empty">
                        <NIcon size="22"><AppIcon name="shirt" /></NIcon>
                      </span>
                      <span class="clothing__source-badge clothing__source-badge--var">VAR</span>
                      <span class="clothing__creator">{{ item.creator }}</span>
                      <span
                        v-if="typeof item.usageCount === 'number'"
                        class="clothing__usage-badge"
                        :class="{ 'clothing__usage-badge--unused': item.usageCount === 0 }"
                      >
                        {{ usageLabel(item) }}
                      </span>
                      <span v-if="item.sizeBytes" class="clothing__size-badge">
                        {{ formatBytes(item.sizeBytes) }}
                      </span>
                      <span class="clothing__info">
                        <span class="clothing__name">{{ item.name }}</span>
                      </span>
                      <button
                        v-if="item.vamPath"
                        type="button"
                        class="clothing__raw"
                        :title="t('pages.clothing.colRaw')"
                        @click.stop="void openRaw(item)"
                      >
                        {{ t('pages.clothing.colRaw') }}
                      </button>
                    </div>
                  </article>
                </div>
              </section>
            </div>
            <div v-else class="clothing__grid">
              <article
                v-for="item in sourcedItems"
                :key="itemKey(item)"
                class="clothing__card"
                :class="{ 'clothing__card--selected': selectedKeys.includes(itemKey(item)) }"
                tabindex="0"
                :title="item.internalPath"
                @click="onSelectionChange(selectedKeys.includes(itemKey(item)) ? selectedKeys.filter((key) => key !== itemKey(item)) : [...selectedKeys, itemKey(item)])"
              >
                <div class="clothing__thumb">
                  <img v-if="thumbs[itemKey(item)]" :src="thumbs[itemKey(item)]" :alt="item.name" loading="lazy" />
                  <span v-else class="clothing__thumb-empty">
                    <NIcon size="22"><AppIcon name="shirt" /></NIcon>
                  </span>
                  <span class="clothing__source-badge clothing__source-badge--var">VAR</span>
                  <span class="clothing__creator">{{ item.creator }}</span>
                      <span
                        v-if="typeof item.usageCount === 'number'"
                        class="clothing__usage-badge"
                        :class="{ 'clothing__usage-badge--unused': item.usageCount === 0 }"
                      >
                        {{ usageLabel(item) }}
                      </span>
                      <span v-if="item.sizeBytes" class="clothing__size-badge">
                        {{ formatBytes(item.sizeBytes) }}
                      </span>
                  <span class="clothing__info">
                    <span class="clothing__name">{{ item.name }}</span>
                  </span>
                  <button
                    v-if="item.vamPath"
                    type="button"
                    class="clothing__raw"
                    :title="t('pages.clothing.colRaw')"
                    @click.stop="void openRaw(item)"
                  >
                    {{ t('pages.clothing.colRaw') }}
                  </button>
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

        <Panel v-if="!isSpecialTab" class="clothing__footer">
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

    <ClothingSceneModal v-model:show="showSceneModal" />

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
      <NCheckbox v-model:checked="replaceBuiltInTags" class="clothing__tag-replace">
        {{ t('pages.clothing.tagModal.replaceBuiltIn') }}
      </NCheckbox>
      <p class="clothing__tag-subhint">{{ t('pages.clothing.tagModal.replaceBuiltInHint') }}</p>
      <template #footer>
        <div class="clothing__tag-footer">
          <NButton size="small" @click="showTagModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" size="small" @click="applyTags">{{ t('pages.clothing.tagModal.apply') }}</NButton>
        </div>
      </template>
    </NModal>

    <!-- 原文抽屉：只读，等宽字体，过长只显示前 1 MB -->
    <NDrawer v-model:show="showRaw" :width="560" placement="right">
      <NDrawerContent :title="t('pages.clothing.rawTitle')" closable>
        <template #header>
          <div class="clothing__raw-head">
            <span>{{ t('pages.clothing.rawTitle') }}</span>
            <span v-if="rawItem" class="clothing__raw-sub">
              {{ rawItem.uid ?? rawItem.name }} · {{ rawItem.gender }}
            </span>
          </div>
        </template>
        <div v-if="rawItem" class="clothing__raw-meta">
          <div>{{ t('pages.clothing.rawVam') }}：{{ rawItem.vamPath }}</div>
          <div>{{ t('pages.clothing.rawBytes', { n: rawByteLength }) }}</div>
          <!-- 变体（C-2）：<vam 主干>_<变体名>.vap，实测命名约定 -->
          <div v-if="rawItem.variants?.length" class="clothing__raw-variants">
            <span>{{ t('pages.clothing.rawVariants', { n: rawItem.variants.length }) }}</span>
            <span class="clothing__raw-variant-list">
              <NTag
                v-for="variant in rawItem.variants.slice(0, 24)"
                :key="variant.internalPath"
                size="small"
                :bordered="false"
              >
                {{ variant.name }}
              </NTag>
              <span v-if="rawItem.variants.length > 24" class="clothing__raw-more">
                +{{ rawItem.variants.length - 24 }}
              </span>
            </span>
          </div>
          <div v-if="rawTruncated" class="clothing__raw-warn">
            {{ t('pages.clothing.rawTruncated') }}
          </div>
        </div>
        <NSpin :show="rawLoading">
          <pre class="clothing__raw-pre">{{ rawText }}</pre>
        </NSpin>
      </NDrawerContent>
    </NDrawer>
  </div>
</template>

<style scoped>
.clothing {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
  /* 原版 clothing 页内容高于视口（1165 > 720）时整页滚动；
     这里让页面自身滚动，而不是把 explorer 压扁。 */
  overflow-y: auto;
}

.clothing__raw {
  position: absolute;
  right: 6px;
  bottom: 30px;
  z-index: 3;
  padding: 1px 6px;
  border: 1px solid var(--vt-border-1);
  border-radius: 4px;
  background: color-mix(in srgb, var(--vt-bg-1) 82%, transparent);
  color: var(--vt-text-secondary);
  font-size: var(--vt-font-size-xs);
  cursor: pointer;
}

.clothing__raw:hover {
  color: var(--vt-text-primary);
  border-color: var(--vt-border-2);
}

.clothing__raw-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.clothing__raw-sub {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.clothing__raw-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  word-break: break-all;
}

.clothing__raw-variants {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.clothing__raw-variant-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.clothing__raw-more {
  font-size: var(--vt-font-size-sm);
}

.clothing__raw-warn {
  color: var(--vt-warning, #d48806);
}

.clothing__raw-pre {
  margin: 0;
  padding: var(--vt-space-3);
  border: 1px solid var(--vt-border-1);
  border-radius: 6px;
  background: var(--vt-bg-2);
  color: var(--vt-text-primary);
  font-family: var(--vt-font-mono, ui-monospace, monospace);
  font-size: var(--vt-font-size-sm);
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
}

.clothing__meta,
.clothing__summary {
  font-size: var(--vt-font-size-md);
  font-variant-numeric: tabular-nums;
  color: var(--vt-text-tertiary);
}

.clothing__explorer {
  display: flex;
  flex: 1 0 520px;
  gap: var(--vt-space-3);
  min-height: 0;
  user-select: none;
}

.clothing__source {
  flex: none;
  width: 220px;
}

.clothing__source-title {
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

.clothing__tree {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-1);
  min-height: 0;
  padding: 0 var(--vt-space-2) var(--vt-space-2);
  overflow: auto;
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

.clothing__tabs {
  flex: none;
}

/* 原版 n-alert：13px 13px 13px 44px 内边距、48px 高 */
.clothing__warn {
  flex: none;
}

/* 工具行：「扫描全部服装」等按钮靠右（原版 flex 行 992 宽下右对齐） */
.clothing__toolbar {
  display: flex;
  flex: none;
  gap: 12px;
  justify-content: flex-end;
}

/* 搜索 + 两个下拉（300 / 100 / 150，gap 12） */
.clothing__filters {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
}

.clothing__search {
  width: 300px;
  max-width: 100%;
}

.clothing__filter-select {
  width: 200px;
}

.clothing__filter-select--wide {
  width: 150px;
}

/* 标签筛选卡：header 12px 16px + content 0 16px 12px */
.clothing__tag-card {
  flex: none;
}

.clothing__tag-head {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}

.clothing__tag-title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  color: var(--vt-text-primary);
}

.clothing__tag-head-actions {
  display: flex;
  gap: 12px;
  align-items: center;
}

.clothing__tag-count {
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.clothing__tag-body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: 0 16px 12px;
}

.clothing__tag-label {
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.clothing__tag-label--strong {
  font-weight: 500;
  color: var(--vt-text-primary);
}

.clothing__tag-group {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 12px;
}

/* 按Var查看：VAR 分组块 */
.clothing__var-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
}

.clothing__var-group {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.clothing__var-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding-bottom: var(--vt-space-1);
  border-bottom: 1px solid var(--vt-divider);
}

.clothing__var-name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__var-count {
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.clothing__card--selected {
  outline: 2px solid var(--vt-primary);
  outline-offset: -2px;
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

.clothing__usage-badge,
.clothing__size-badge {
  position: absolute;
  top: 30px;
  z-index: 3;
  padding: 2px 6px;
  font-size: 10px;
  color: #fff;
  background: rgb(15 18 28 / 72%);
  border-radius: 4px;
}

.clothing__usage-badge {
  left: 8px;
}

.clothing__size-badge {
  right: 8px;
}

.clothing__usage-badge--unused {
  color: #ffd591;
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

.clothing__tag-replace {
  margin-top: var(--vt-space-3);
}

.clothing__tag-subhint {
  margin: 4px 0 0;
  color: var(--vt-text-tertiary);
  font-size: var(--vt-font-size-sm);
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