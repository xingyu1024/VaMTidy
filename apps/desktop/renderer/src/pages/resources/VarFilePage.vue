<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NDataTable,
  NIcon,
  NInput,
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
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import type { VarPackageInfo } from '@vamtidy/contracts'

/**
 * VAR 文件浏览。
 *
 * 视觉按 1.2.2 实测 grid-card 重做：卡片网格、圆角 4px、悬停 3D 缩放 +
 * 光泽扫过（原版 shine-sweep 0.6s）、90% 比例缩略图、名称两行截断。
 * 保留表格视图（列宽/省略/tooltip 与原版一致）。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const appStore = useAppStore()

const loading = ref(false)
const keyword = ref('')
const packages = ref<VarPackageInfo[]>([])
const view = ref<'card' | 'table'>('card')

const filtered = computed(() => {
  let list = packages.value
  if (dirFilter.value) {
    const prefix = dirFilter.value
    list = list.filter((p) => {
      const d = relDir(p.filePath)
      return d === prefix || d.startsWith(`${prefix}/`)
    })
  }
  const q = keyword.value.trim().toLowerCase()
  if (!q) return list
  return list.filter(
    (p) =>
      p.fileName.toLowerCase().includes(q) ||
      p.creator.toLowerCase().includes(q) ||
      p.packageName.toLowerCase().includes(q)
  )
})

// 左侧资源库目录树（原版 varfile 左栏）：按 AddonPackages 下相对目录聚合。
const dirFilter = ref('')
const addonDir = computed(() =>
  appStore.activeGameRoot
    ? `${appStore.activeGameRoot.replace(/[\\/]+$/, '').replace(/\\/g, '/')}/AddonPackages`
    : ''
)

function relDir(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/')
  const base = addonDir.value
  if (!base || !norm.startsWith(`${base}/`)) return ''
  const rest = norm.slice(base.length + 1)
  const idx = rest.lastIndexOf('/')
  return idx === -1 ? '' : rest.slice(0, idx)
}

interface DirNode {
  path: string
  name: string
  depth: number
  count: number
}

const dirTree = computed<DirNode[]>(() => {
  const direct = new Map<string, number>()
  for (const p of packages.value) {
    const d = relDir(p.filePath)
    direct.set(d, (direct.get(d) ?? 0) + 1)
  }
  // 累计到各级祖先
  const total = new Map<string, number>()
  for (const [d, n] of direct) {
    if (!d) continue
    const parts = d.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join('/')
      total.set(ancestor, (total.get(ancestor) ?? 0) + n)
    }
  }
  const nodes: DirNode[] = [...total.entries()]
    .map(([path, count]) => ({
      path,
      name: path.split('/').pop() ?? path,
      depth: path.split('/').length - 1,
      count
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return nodes
})

// 原版底部分页（20/页）。本仓此前一次渲染全部，补分页对齐布局。
const page = ref(1)
const pageSize = ref(20)
const paged = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch([keyword, packages, dirFilter], () => {
  page.value = 1
})

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

const columns = computed<DataTableColumns<VarPackageInfo>>(() => [
  { title: t('pages.varfile.fileName'), key: 'fileName', ellipsis: { tooltip: true } },
  { title: t('pages.varfile.creator'), key: 'creator', width: 140, ellipsis: { tooltip: true } },
  {
    title: t('pages.varfile.version'),
    key: 'version',
    width: 90,
    render: (row) => h('span', null, `${row.version}${row.isLatest ? '.latest' : ''}`)
  },
  {
    title: t('pages.varfile.size'),
    key: 'size',
    width: 100,
    render: (row) => formatBytes(row.size)
  },
  {
    title: t('pages.varfile.contentTypes'),
    key: 'contentTypes',
    width: 160,
    render: (row) =>
      row.contentTypes.length === 0
        ? null
        : h(
            'div',
            { style: 'display:flex;gap:4px;flex-wrap:wrap' },
            row.contentTypes.slice(0, 2).map((c) => h(NTag, { size: 'tiny' }, { default: () => c }))
          )
  }
])

async function scan(): Promise<void> {
  if (!appStore.activeGameRoot) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  loading.value = true
  try {
    const addonDir = `${appStore.activeGameRoot}\\AddonPackages`
    const exists = await api.fs.exists(addonDir)
    if (!exists) {
      message.warning('未找到 AddonPackages 目录')
      packages.value = []
      return
    }
    const files = (await api.fs.getAllFiles(addonDir, ['.var'])) as string[]
    // 逐包容错：单个坏包（Bad archive）不应让整页列表清空
    const described = await Promise.all(
      files.slice(0, 500).map(async (file) => {
        try {
          return (await api.var.parse(file)) as VarPackageInfo | null
        } catch {
          return null
        }
      })
    )
    packages.value = described.filter((p): p is VarPackageInfo => p !== null)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    loading.value = false
  }
}

/** 进页面就加载：原版是列表页，不该要求用户先点「刷新」。 */
onMounted(() => {
  if (appStore.activeGameRoot) void scan()
})

/** 切换库根后重新扫描，避免看到上一个库的残留结果。 */
watch(
  () => appStore.activeGameRoot,
  (next, prev) => {
    if (next && next !== prev) {
      packages.value = []
      void scan()
    }
  }
)
</script>

<template>
  <section class="var-page">
    <PageTitle :title="t('pages.varfile.title')" />

    <div class="var-page__explorer">
      <!-- 资源库目录树（原版左栏）：点击目录过滤该目录下的 VAR -->
      <Panel class="var-page__tree">
        <div class="var-page__tree-inner">
          <div class="var-page__tree-title">{{ t('pages.varfile.dirTree') }}</div>
          <button
            type="button"
            class="var-page__tree-item"
            :class="{ 'var-page__tree-item--active': dirFilter === '' }"
            @click="dirFilter = ''"
          >
            <span class="var-page__tree-label">{{ t('pages.varfile.allDirs') }}</span>
            <span class="var-page__tree-count vt-num">{{ packages.length }}</span>
          </button>
          <button
            v-for="node in dirTree"
            :key="node.path"
            type="button"
            class="var-page__tree-item"
            :class="{ 'var-page__tree-item--active': dirFilter === node.path }"
            :style="{ paddingLeft: `${10 + node.depth * 14}px` }"
            :title="node.path"
            @click="dirFilter = node.path"
          >
            <span class="var-page__tree-label">{{ node.name }}</span>
            <span class="var-page__tree-count vt-num">{{ node.count }}</span>
          </button>
        </div>
      </Panel>

      <section class="var-page__main">
    <!-- 工具栏面板：原版把搜索/视图切换/操作收在一块带边框的卡片里 -->
    <Panel class="var-page__toolbar">
      <div class="var-page__toolbar-inner">
        <NInput
          v-model:value="keyword"
          :placeholder="t('common.search')"
          :input-props="{ 'aria-label': t('common.search') }"
          clearable
          size="small"
          class="var-page__search"
        />
        <div class="var-page__toolbar-spacer" />
        <NButton
          size="small"
          secondary
          :aria-pressed="view === 'table'"
          @click="view = view === 'card' ? 'table' : 'card'"
        >
          {{ t('pages.clothing.tableView') }}
        </NButton>
        <NButton
          type="primary"
          size="small"
          :loading="loading"
          :disabled="!appStore.activeGameRoot"
          @click="scan"
        >
          {{ t('common.refresh') }}
        </NButton>
      </div>
    </Panel>

    <Panel class="var-page__body" padded>
      <!-- 首屏加载：骨架网格 -->
      <Skeleton v-if="loading && packages.length === 0" variant="grid" :count="12" />

      <template v-else-if="filtered.length > 0">
        <NDataTable
          v-if="view === 'table'"
          :columns="columns"
          :data="paged"
          :bordered="false"
          :loading="loading"
          size="small"
          :max-height="560"
          virtual-scroll
        />
        <!-- 卡片网格：原版 grid-card（圆角 4px、90% 缩略图、悬停 3D + 光泽） -->
        <div v-else class="var-grid">
          <article
            v-for="pkg in paged"
            :key="pkg.fileName"
            class="var-card"
            tabindex="0"
            :title="pkg.fileName"
          >
            <div class="var-card__thumb">
              <span class="var-card__thumb-empty">
                <NIcon size="22"><AppIcon name="cube" /></NIcon>
              </span>
              <span v-if="pkg.isLatest" class="var-card__latest">latest</span>
            </div>
            <div class="var-card__name">{{ pkg.fileName }}</div>
            <div class="var-card__meta">
              <span class="var-card__creator">{{ pkg.creator }}</span>
              <span class="var-card__size vt-num">{{ formatBytes(pkg.size) }}</span>
            </div>
          </article>
        </div>
      </template>

      <EmptyState
        v-else-if="!appStore.activeGameRoot"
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
        v-else
        :description="loading ? t('common.loading') : t('pages.varfile.empty')"
        :hint="loading ? undefined : t('pages.varfile.emptyHint')"
      >
        <template v-if="!loading" #action>
          <NButton secondary @click="scan">{{ t('common.refresh') }}</NButton>
        </template>
      </EmptyState>
    </Panel>

    <div v-if="filtered.length > 0" class="var-page__pager">
      <span class="var-page__pager-total vt-num">{{ filtered.length }}</span>
      <NPagination
        v-model:page="page"
        v-model:page-size="pageSize"
        :item-count="filtered.length"
        :page-sizes="[20, 50, 100]"
        show-size-picker
        size="small"
      />
    </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.var-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.var-page__explorer {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
}

.var-page__tree {
  flex: none;
  width: 220px;
  overflow: auto;
}

.var-page__tree-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  padding: var(--vt-space-3);
}

.var-page__tree-title {
  margin-bottom: var(--vt-space-2);
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

.var-page__tree-item {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  min-height: 30px;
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

.var-page__tree-item:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.var-page__tree-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.var-page__tree-label {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-page__tree-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.var-page__tree-item--active .var-page__tree-count {
  color: inherit;
}

.var-page__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.var-page__search {
  width: 260px;
}

.var-page__pager {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: flex-end;
}

.var-page__pager-total {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

/* 工具栏面板：内容自己给 12px 内边距（原版工具栏卡片为紧凑条） */
.var-page__toolbar {
  flex: none;
}

.var-page__toolbar-inner {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  padding: var(--vt-space-2) var(--vt-space-4);
}

.var-page__toolbar-spacer {
  flex: 1;
}

/* 内容面板：吃满剩余高度，内部滚动 */
.var-page__body {
  flex: 1;
  overflow: auto;
}

/* 原版通用卡片网格：auto-fill minmax(160px,1fr) */
.var-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: var(--vt-space-3);
}

/* 原版 grid-card：圆角 4px、悬停立体 + 光泽扫过 */
.var-card {
  position: relative;
  padding: var(--vt-space-2);
  overflow: hidden;
  text-align: center;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
  transition: transform 0.3s ease, box-shadow 0.3s ease, border-color 0.3s ease;
  transform-style: preserve-3d;
  user-select: none;
}

/* 光泽扫过：原版 ::after（105deg 白色渐变，宽 60%） */
.var-card::after {
  position: absolute;
  top: 0;
  left: -100%;
  z-index: 3;
  width: 60%;
  height: 100%;
  content: '';
  background: linear-gradient(105deg, transparent 20%, rgb(255 255 255 / 15%) 50%, transparent 80%);
  pointer-events: none;
}

.var-card:hover {
  z-index: 1;
  border-color: color-mix(in srgb, var(--vt-primary) 70%, transparent);
  box-shadow: 0 6px 24px color-mix(in srgb, var(--vt-primary) 30%, transparent);
  transform: perspective(800px) scale(1.1) rotateX(10deg);
}

.var-card:hover::after {
  animation: vt-shine-sweep var(--vt-dur-shine) ease forwards;
}

.var-card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 缩略图：padding-top 90%（原版 grid-thumb） */
.var-card__thumb {
  position: relative;
  width: 100%;
  padding-top: 90%;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm);
}

.var-card__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 40%);
}

.var-card__latest {
  position: absolute;
  top: 6px;
  right: 6px;
  padding: 0 5px;
  font-size: var(--vt-font-size-xs);
  line-height: 16px;
  color: var(--vt-primary-text);
  background: rgb(0 0 0 / 60%);
  border-radius: var(--vt-radius-sm);
}

/* 名称：两行截断（原版 grid-name） */
.var-card__name {
  display: -webkit-box;
  height: 2.8em;
  margin-top: var(--vt-space-2);
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  line-height: 1.4;
  text-align: left;
  word-break: break-all;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.var-card__meta {
  display: flex;
  gap: var(--vt-space-1);
  align-items: center;
  justify-content: space-between;
  margin-top: var(--vt-space-1);
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.var-card__creator,
.var-card__size {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .var-card {
    transition: none;
  }

  .var-card:hover {
    transform: none;
  }

  .var-card:hover::after {
    animation: none;
  }
}
</style>
