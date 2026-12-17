<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NAlert,
  NButton,
  NCheckbox,
  NDataTable,
  NDrawer,
  NDrawerContent,
  NInput,
  NModal,
  NPagination,
  NSpin,
  NTag,
  useMessage,
  NDropdown,
  NSelect,
  NIcon,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import ClothingIndexModal from '../../components/clothing/ClothingIndexModal.vue'
import ClothingCard from '../../components/clothing/ClothingCard.vue'
import ClothingDetailDrawer from '../../components/clothing/ClothingDetailDrawer.vue'
import ClothingInsightsPanel from '../../components/clothing/ClothingInsightsPanel.vue'
import ClothingLooseModal from '../../components/clothing/ClothingLooseModal.vue'
import ClothingSceneModal from '../../components/clothing/ClothingSceneModal.vue'
import ClothingVariantsPanel from '../../components/clothing/ClothingVariantsPanel.vue'
import { useAppStore } from '../../stores/app'
import { LruCache } from '../../utils/lru-cache'
import { mapConcurrent } from '../../utils/concurrency'
import { api } from '../../api'
import { queryClothingScanCandidates } from '../../db/repositories'
import type {
  ClothingCacheMeta,
  ClothingInsights,
  ClothingItem,
  ClothingPageResult,
  ClothingScanProgress,
  ClothingVarSummary,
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
 * 数据层为服饰索引：进入页面只读索引分页（原版同口径，不扫盘）；
 * 未索引检测由「检查索引」显式触发，候选来自 VAR 索引的 category/categoryList，
 * 批量扫描在主进程内限并发并只写一次索引。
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
// 原版默认筛「女性服装」
const gender = ref<GenderFilter>('Female')
const usageFilter = ref<UsageFilter>('all')
const items = ref<ClothingItem[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const meta = ref<ClothingCacheMeta | null>(null)
/**
 * 缩略图缓存：**定长 LRU**（性能计划 P3）。
 *
 * 原先是 `reactive<Record<string, string>>({})`，只写不删：每页 20 条，
 * base64 data URI 每条几十 KB，翻完 4k 库的分页后全部常驻渲染进程。
 * `VarFilePage` 已有同样口径的 `LruCache`，这里对齐（容量 6 页 = 120）。
 * `thumbsVersion` 只为让模板依赖变化重渲染（LRU 本身不是响应式对象）。
 */
const THUMB_CAPACITY = 120
const thumbs = new LruCache<string, string>(THUMB_CAPACITY)
const thumbsVersion = ref(0)

function thumbOf(key: string): string | undefined {
  void thumbsVersion.value
  return thumbs.get(key)
}
const selectedKeys = ref<string[]>([])
const insights = ref<ClothingInsights | null>(null)
/** 当前页涉及的包构成（§4.2）：key = varPath，由主进程随分页返回。 */
const varSummaries = ref<Record<string, ClothingVarSummary>>({})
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

/** 服装详情抽屉（原版 55vw；点卡片上的「详情」打开，勾选行为不变）。 */
const detailOpen = ref(false)
const detailItem = ref<ClothingItem | null>(null)

function openDetail(item: ClothingItem): void {
  detailItem.value = item
  detailOpen.value = true
}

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
const showLooseModal = ref(false)
const unindexed = ref<UnindexedClothingVar[]>([])
const indexing = ref(false)
const indexDone = ref(0)
const indexTotal = ref(0)
const checking = ref(false)

const showTagModal = ref(false)
const tagInput = ref('')
const replaceBuiltInTags = ref(false)

/** 标签筛选（原版「标签筛选」卡：部位 + 种类复选框，多选取并集）。 */
/** 服饰页「更多」下拉：自研动作（检查索引 / 场景引用 / 盘点散装 / 视图切换）。 */
function onMoreAction(key: string): void {
  if (key === 'check') void rescan()
  else if (key === 'scene') showSceneModal.value = true
  else if (key === 'loose') showLooseModal.value = true
  else if (key === 'view') view.value = view.value === 'table' ? 'card' : 'table'
}

const showTagFilter = ref(true)
/** 原版「原文」按钮：展示当前筛选结果的原始标签集合（部位/种类）。 */
const showRawTags = ref(false)

/** 原文行：每件服饰的名称 + 其标签（最多 200 行，避免大库撑爆弹窗）。 */
const rawTagRows = computed(() =>
  sourcedItems.value.slice(0, 200).map((item) => ({
    key: itemKey(item),
    name: item.name || item.internalPath.split('/').pop() || item.varPath,
    tags: [...item.builtinTags, ...item.userTags].filter(
      (tag, index, list) => Boolean(tag) && list.indexOf(tag) === index
    )
  }))
)
const activeTags = ref<Set<string>>(new Set())
const partTagOptions = [
  'arms',
  'feet',
  'full body',
  'hands',
  'head',
  'hip',
  'legs',
  'neck',
  'torso'
]
const kindTagOptions = [
  'accessory',
  'bodysuit',
  'bottom',
  'bra',
  'dress',
  'gloves',
  'hair',
  'jacket',
  'pants',
  'shirt',
  'shoes',
  'shorts',
  'skirt',
  'socks',
  'stockings',
  'sweater',
  'top',
  'underwear'
]

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

function itemKey(item: ClothingItem): string {
  // 同目录可有多份 .vam（C-1），目录 internalPath 不足以区分；优先用 .vam 路径。
  return `${item.varPath}|${item.vamPath ?? item.internalPath}`
}

const thumbPending = new Set<string>()

async function loadThumbs(list: ClothingItem[]): Promise<void> {
  const pending = list.filter((item) => {
    if (!item.thumbnailPath) return false
    const key = itemKey(item)
    return !thumbs.has(key) && !thumbPending.has(key)
  })
  if (pending.length === 0) return
  for (const item of pending) thumbPending.add(itemKey(item))
  // 每页最多几十张图，限并发 4 避免一次把所有包内图片 IPC 打满。
  await mapConcurrent(pending, 4, async (item) => {
    const key = itemKey(item)
    try {
      const res = (await api.clothing.getThumbnail(item.varPath, item.thumbnailPath!)) as {
        base64: string
        mime: string
      } | null
      if (res) {
        thumbs.set(key, `data:${res.mime};base64,${res.base64}`)
        thumbsVersion.value += 1
      }
    } catch {
      // 单张缩略图失败不影响列表
    } finally {
      thumbPending.delete(key)
    }
  })
}

let refreshSeq = 0

async function refresh(): Promise<void> {
  const seq = ++refreshSeq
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
    if (seq !== refreshSeq) return
    const cacheMeta = (await api.clothing.getCacheMeta()) as ClothingCacheMeta
    if (seq !== refreshSeq) return
    items.value = res.items
    total.value = res.total
    varSummaries.value = res.varSummaries ?? {}
    meta.value = cacheMeta
    await loadThumbs(res.items)
  } catch (error) {
    if (seq === refreshSeq) {
      message.error(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (seq === refreshSeq) loading.value = false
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
    insights.value = (await api.clothing.getInsights(appStore.activeGameRoot)) as ClothingInsights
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

/** 未索引检测：候选来自 VAR 索引，主进程只比对 size+mtime，不遍历磁盘。 */
async function checkUnindexed(): Promise<void> {
  if (!hasRoot.value) return
  checking.value = true
  try {
    const candidates = await queryClothingScanCandidates(appStore.activeGameRoot)
    if (candidates.length === 0) return
    const list = (await api.clothing.prepareIndex(candidates)) as UnindexedClothingVar[]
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

let stopScanProgress: (() => void) | null = null

async function startIndex(paths: string[]): Promise<void> {
  if (paths.length === 0) return
  indexing.value = true
  indexDone.value = 0
  indexTotal.value = paths.length
  stopScanProgress?.()
  stopScanProgress = api.clothing.onScanProgress((progress: ClothingScanProgress) => {
    indexDone.value = progress.done
  })
  try {
    await api.clothing.scanBatch({
      paths,
      gameRoot: appStore.activeGameRoot || undefined
    })
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    stopScanProgress?.()
    stopScanProgress = null
    indexing.value = false
  }
  showIndexModal.value = false
  insights.value = null
  await refresh()
}

/** 「更多 → 检查索引」：只列出未索引 VAR，由弹窗让用户选择。 */
async function rescan(): Promise<void> {
  insights.value = null
  await refresh()
  await checkUnindexed()
  if (isInsightsTab.value) await loadInsights()
}

/**
 * 「扫描全部服装」：原版点按钮直接开始扫描，不再先弹选择框。
 * 候选仍来自 VAR 索引（category/categoryList），不遍历磁盘。
 */
async function scanAll(): Promise<void> {
  if (!hasRoot.value || indexing.value) return
  const root = appStore.activeGameRoot
  try {
    const candidates = await queryClothingScanCandidates(root)
    const pending = (await api.clothing.prepareIndex(candidates)) as UnindexedClothingVar[]
    if (pending.length === 0) {
      message.info(t('pages.clothing.scanUpToDate'))
      await refresh()
      return
    }
    await startIndex(pending.map((row) => row.varPath))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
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
  const tags = tagInput.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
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
  {
    title: t('pages.clothing.colCreator'),
    key: 'creator',
    width: 140,
    ellipsis: { tooltip: true }
  },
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
              h(
                NTag,
                { size: 'small', bordered: false, style: 'margin-right:4px' },
                { default: () => tag }
              )
            )
  }
])

function onSelectionChange(keys: (string | number)[]): void {
  selectedKeys.value = keys.map(String)
}

/** 卡片点击切换选中（卡片组件只发事件，选择状态留在页面）。 */
function toggleItem(item: ClothingItem): void {
  const key = itemKey(item)
  selectedKeys.value = selectedKeys.value.includes(key)
    ? selectedKeys.value.filter((entry) => entry !== key)
    : [...selectedKeys.value, key]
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
    {
      key: 'library' as const,
      label: t('pages.clothing.sourceLibrary', { n: counts.library }),
      depth: 1
    },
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
    items: list,
    summary: varSummaries.value[varPath]
  }))
})

/**
 * §4.2 包内容速览文案：`103 件服饰 · 12 个变体 · 2 个材质包 · 共 45 MB`。
 *
 * 数字来自主进程按包汇总（含不在当前页的条目），所以同一包换页后数字不变；
 * 纯贴图包没有服饰条目时不显示「0 件」这一项。
 */
function varSummaryText(summary: ClothingVarSummary | undefined): string {
  if (!summary) return ''
  const parts: string[] = []
  if (summary.clothing > 0)
    parts.push(t('pages.clothing.varSummaryClothing', { n: summary.clothing }))
  if (summary.variants > 0) parts.push(t('pages.clothing.rawVariants', { n: summary.variants }))
  if (summary.textures > 0)
    parts.push(t('pages.clothing.varSummaryTextures', { n: summary.textures }))
  if (summary.sizeBytes > 0) parts.push(formatBytes(summary.sizeBytes))
  return parts.join(' · ')
}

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
  // 原版页面加载只读缓存；未索引检测不自动跑到首屏路径上。
  await refresh()
})

onUnmounted(() => {
  clearTimeout(keywordTimer)
  keywordTimer = undefined
  stopScanProgress?.()
  stopScanProgress = null
})
</script>

<template>
  <div class="clothing">
    <PageTitle :title="t('pages.clothing.title')" />

    <!-- 原版两个标签页：所有服饰 / 按Var查看 -->
    <TagTabs v-model:value="activeTab" :items="tabs" class="clothing__tabs" />

    <!-- 原版常驻提醒：功能未完成 + 建议入口 -->
    <NAlert type="warning" :bordered="true" class="clothing__warn">
      {{ t('pages.clothing.warn') }}
    </NAlert>

    <!-- 原版：扫描全部服装 位于标签行右端（与标签同一行、右对齐） -->
    <div class="clothing__scan-row">
      <div class="clothing__toolbar">
        <NSelect
          :value="usageFilter"
          class="clothing__usage-select"
          :options="[
            { label: t('pages.clothing.allUsage'), value: 'all' },
            { label: t('pages.clothing.usageUsedFilter'), value: 'used' },
            { label: t('pages.clothing.usageUnusedFilter'), value: 'unused' }
          ]"
          @update:value="
            (value: UsageFilter) => {
              usageFilter = value
              page = 1
            }
          "
        />
        <NDropdown
          trigger="click"
          :options="[
            { label: t('pages.clothing.checkIndex'), key: 'check' },
            { label: t('pages.clothing.sceneCheck'), key: 'scene' },
            { label: t('pages.clothing.loose.scan'), key: 'loose' },
            { label: t('pages.clothing.tableView'), key: 'view' }
          ]"
          @select="onMoreAction"
        >
          <NButton size="medium" secondary :disabled="!hasRoot">
            <template #icon
              ><NIcon :size="15"><AppIcon name="more" /></NIcon
            ></template>
            {{ t('common.more') }}
          </NButton>
        </NDropdown>
      </div>
      <NButton
        size="medium"
        :loading="loading || checking || indexing"
        :disabled="!hasRoot"
        class="clothing__scan-all"
        @click="scanAll"
      >
        {{
          indexing
            ? t('pages.clothing.scanProgress', { done: indexDone, total: indexTotal })
            : t('pages.clothing.scanAll')
        }}
      </NButton>
    </div>

    <!-- 原版搜索行：搜索 181 + 搜索按钮 46（连体）· 女性服装 100 · 全部 150 -->
    <div v-if="hasRoot && !isSpecialTab" class="clothing__filters">
      <div class="clothing__search">
        <NInput
          v-model:value="keyword"
          :placeholder="t('pages.clothing.searchPlaceholder')"
          :input-props="{ 'aria-label': t('pages.clothing.searchPlaceholder') }"
          clearable
        />
        <NButton class="clothing__search-btn" :aria-label="t('common.search')">
          <template #icon
            ><NIcon :size="16"><AppIcon name="search" /></NIcon
          ></template>
        </NButton>
      </div>
      <NSelect
        :value="gender"
        class="clothing__filter-select clothing__filter-select--gender"
        :options="[
          { label: t('pages.clothing.genderFemale'), value: 'Female' },
          { label: t('pages.clothing.genderMale'), value: 'Male' },
          { label: t('pages.clothing.allGender'), value: 'all' }
        ]"
        @update:value="
          (value: GenderFilter) => {
            gender = value
            page = 1
          }
        "
      />
      <NSelect
        :value="sourceFilter"
        class="clothing__filter-select clothing__filter-select--kind"
        :options="[
          { label: t('pages.clothing.allGender'), value: 'all' },
          {
            label: t('pages.clothing.sourceLibrary', { n: sourceCounts.library }),
            value: 'library'
          },
          { label: t('pages.clothing.sourceGame', { n: sourceCounts.game }), value: 'game' }
        ]"
        @update:value="(value: SourceKey) => (sourceFilter = value)"
      />
    </div>

    <!-- 原版「标签筛选」卡：部位 / 种类两组复选框 + 已选计数 + 清除 + 展开开关 -->
    <Panel v-if="hasRoot && !isSpecialTab" class="clothing__tag-card">
      <div class="clothing__tag-head">
        <h2 class="clothing__tag-title">{{ t('pages.clothing.tagFilterTitle') }}</h2>
        <div class="clothing__tag-head-actions">
          <span class="clothing__tag-count">{{
            t('pages.clothing.selectedTags', { n: activeTags.size })
          }}</span>
          <NButton size="small" :disabled="activeTags.size === 0" @click="activeTags = new Set()">
            {{ t('pages.clothing.clearAllFilters') }}
          </NButton>
          <NButton size="small" @click="showRawTags = !showRawTags">
            <template #icon
              ><NIcon :size="14"><AppIcon name="globe" /></NIcon
            ></template>
            {{ t('pages.clothing.originalText') }}
          </NButton>
        </div>
      </div>
      <div v-if="showTagFilter" class="clothing__tag-body">
        <p class="clothing__tag-label clothing__tag-label--strong">
          {{ t('pages.clothing.partTagsLabel') }}
        </p>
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
      <!-- 原版：卡底居中一行「展开标签筛选器 / 收起标签筛选器」（带下箭头） -->
      <button type="button" class="clothing__tag-toggle" @click="showTagFilter = !showTagFilter">
        <NIcon
          :size="14"
          class="clothing__tag-toggle-icon"
          :class="{ 'clothing__tag-toggle-icon--open': showTagFilter }"
        >
          <AppIcon name="caret" />
        </NIcon>
        {{ showTagFilter ? t('pages.clothing.collapseTags') : t('pages.clothing.expandTags') }}
      </button>
    </Panel>

    <div class="clothing__explorer">
      <Panel
        v-if="!isSpecialTab"
        class="clothing__source"
        :title="t('pages.clothing.genderFilter')"
      >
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
                  <span class="clothing__var-name" :title="group.varPath">{{
                    group.fileName
                  }}</span>
                  <span v-if="group.summary" class="clothing__var-summary">
                    {{ varSummaryText(group.summary) }}
                  </span>
                  <span class="clothing__var-count vt-num">{{ group.items.length }}</span>
                </header>
                <div class="clothing__grid">
                  <ClothingCard
                    v-for="item in group.items"
                    :key="itemKey(item)"
                    :item="item"
                    :thumb="thumbOf(itemKey(item))"
                    :selected="selectedKeys.includes(itemKey(item))"
                    :loose="item.source === 'custom'"
                    @toggle="toggleItem(item)"
                    @raw="void openRaw(item)"
                    @detail="openDetail(item)"
                  />
                </div>
              </section>
            </div>
            <div v-else class="clothing__grid">
              <ClothingCard
                v-for="item in sourcedItems"
                :key="itemKey(item)"
                :item="item"
                :thumb="thumbOf(itemKey(item))"
                :selected="selectedKeys.includes(itemKey(item))"
                :loose="item.source === 'custom'"
                @toggle="toggleItem(item)"
                @raw="void openRaw(item)"
                @detail="openDetail(item)"
              />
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
              <NButton secondary @click="clearFilters">{{
                t('pages.clothing.clearFilters')
              }}</NButton>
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

    <ClothingLooseModal v-model:show="showLooseModal" :game-root="appStore.activeGameRoot ?? ''" />

    <NModal
      v-model:show="showTagModal"
      preset="card"
      :title="t('pages.clothing.tagModal.title')"
      style="width: 440px"
    >
      <p class="clothing__tag-hint">
        {{ t('pages.clothing.tagModal.hint', { n: selectedKeys.length }) }}
      </p>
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
          <NButton type="primary" size="small" @click="applyTags">{{
            t('pages.clothing.tagModal.apply')
          }}</NButton>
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

    <ClothingDetailDrawer
      v-model:show="detailOpen"
      :item="detailItem"
      :thumb="detailItem ? thumbOf(itemKey(detailItem)) : undefined"
      @raw="void openRaw($event)"
    />

    <!-- 原版「原文」：列出当前筛选结果的原始标签集合 -->
    <NModal
      v-model:show="showRawTags"
      preset="card"
      :title="t('pages.clothing.rawTagsTitle')"
      style="width: 520px"
    >
      <ul v-if="rawTagRows.length > 0" class="clothing__raw-list">
        <li v-for="row in rawTagRows" :key="row.key" class="clothing__raw-row">
          <span class="clothing__raw-name" :title="row.key">{{ row.name }}</span>
          <span class="clothing__raw-tags">{{ row.tags.join(' · ') }}</span>
        </li>
      </ul>
      <p v-else class="clothing__raw-empty">{{ t('pages.clothing.rawTagsEmpty') }}</p>
      <template #footer>
        <div class="clothing__raw-footer">
          <NButton size="small" @click="showRawTags = false">{{ t('common.close') }}</NButton>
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
  /* 原版 clothing 页内容高于视口（1165 > 720）时整页滚动；
     这里让页面自身滚动，而不是把 explorer 压扁。 */
  overflow-y: auto;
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
  font-weight: 400;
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
  transition:
    opacity 0.15s ease,
    background-color 0.15s ease;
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
  flex: 1;
  gap: 12px;
  align-items: center;
  justify-content: flex-end;
}

.clothing__usage-select {
  width: 140px;
}

/* 搜索 + 两个下拉（300 / 100 / 150，gap 12） */
.clothing__filters {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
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
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__var-count {
  flex: none;
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

/* §4.2 包内容速览：贴在包名右侧，空间不足时省略而不是换行 */
.clothing__var-summary {
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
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

/* ── 原版服饰页版面（U25） ── */
.clothing__scan-row {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: flex-end;
}

/* 搜索 245 + 搜索按钮 55 连体（原版实测 300 宽） */
.clothing__search {
  display: flex;
  flex: none;
  width: 300px;
}

.clothing__search :deep(.n-input) {
  flex: 1;
  min-width: 0;
}

.clothing__search :deep(.n-input .n-input__border),
.clothing__search :deep(.n-input .n-input__state-border) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.clothing__search-btn {
  flex: none;
  width: 55px;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.clothing__filter-select--gender {
  width: 100px;
}

.clothing__filter-select--kind {
  width: 150px;
}

/* 标签卡底部居中开关（原版：一行文字 + 下箭头） */
.clothing__tag-toggle {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 10px 0 4px;
  font: inherit;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-primary);
  cursor: pointer;
  background: transparent;
  border: none;
  border-top: 1px solid var(--vt-divider);
}

.clothing__tag-toggle-icon {
  transform: rotate(90deg);
  transition: transform 0.15s ease;
}

.clothing__tag-toggle-icon--open {
  transform: rotate(-90deg);
}

/* 原文弹窗 */
.clothing__raw-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 420px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

.clothing__raw-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: baseline;
  padding-bottom: 6px;
  border-bottom: 1px dashed var(--vt-divider);
}

.clothing__raw-name {
  flex: none;
  max-width: 180px;
  overflow: hidden;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__raw-tags {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  word-break: break-all;
}

.clothing__raw-empty {
  margin: 0;
  color: var(--vt-text-tertiary);
}

.clothing__raw-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
