<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NPagination, NSelect, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'

/**
 * 收藏和隐藏（读取 AddonPackagesFilePrefs 下的 .fav / .hide / .prefs）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-30）：标题行（标题 + 库根下拉 200px +
 * 管理）→「筛选收藏隐藏」多选下拉 → 结果卡（左侧「总数 N」+ 右侧分页
 * 与 60/页选择器）→ 行列表。
 *
 * 数据是真实引用文件；删除走 `fs.deleteFile`（路径经主进程 path-guard），
 * 只删引用文件不动 VAR 本体。
 */

const { t } = useI18n()
const appStore = useAppStore()
const message = useMessage()

interface PrefFile {
  filePath: string
  fileName: string
  mtime: number
  size: number
}

type PrefKind = 'fav' | 'hide' | 'pref'

const loading = ref(false)
const items = ref<PrefFile[]>([])
const kinds = ref<PrefKind[]>([])
const selected = ref<Set<string>>(new Set())
const managing = ref(false)
const page = ref(1)
const pageSize = ref(60)

const prefsDir = computed(() =>
  appStore.activeGameRoot ? `${appStore.activeGameRoot}\\AddonPackagesFilePrefs` : ''
)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

const kindOptions = computed(() => [
  { label: t('pages.favorites.favFilter'), value: 'fav' },
  { label: t('pages.favorites.hideFilter'), value: 'hide' },
  { label: t('pages.favorites.prefFilter'), value: 'pref' }
])

function kindOf(item: PrefFile): PrefKind {
  const name = item.fileName.toLowerCase()
  if (name.endsWith('.hide')) return 'hide'
  if (name.endsWith('.prefs')) return 'pref'
  return 'fav'
}

function kindLabel(kind: PrefKind): string {
  return kind === 'hide'
    ? t('pages.favorites.kindHide')
    : kind === 'pref'
      ? t('pages.favorites.kindPref')
      : t('pages.favorites.kindFav')
}

const filtered = computed(() =>
  kinds.value.length === 0 ? items.value : items.value.filter((item) => kinds.value.includes(kindOf(item)))
)

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

async function load(): Promise<void> {
  if (!prefsDir.value) return
  loading.value = true
  try {
    items.value = (await api.pref.allList(prefsDir.value)) as PrefFile[]
    page.value = 1
  } catch {
    items.value = []
  } finally {
    loading.value = false
  }
}

function toggleRow(filePath: string): void {
  const next = new Set(selected.value)
  if (next.has(filePath)) next.delete(filePath)
  else next.add(filePath)
  selected.value = next
}

/** 删除所选引用文件（只删 .fav/.hide/.prefs，不动 VAR 本体）。 */
async function deleteSelected(): Promise<void> {
  if (selected.value.size === 0) return
  const paths = [...selected.value]
  try {
    await api.fs.deleteFiles(paths)
    message.success(t('pages.favorites.deleted', { n: paths.length }))
    selected.value = new Set()
    managing.value = false
    await load()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function openPrefsDir(): Promise<void> {
  if (!prefsDir.value) return
  await api.pref.openDir(prefsDir.value).catch((error: unknown) => {
    message.error(error instanceof Error ? error.message : String(error))
  })
}

onMounted(load)
</script>

<template>
  <section class="fav">
    <header class="fav__top">
      <PageTitle :title="t('pages.favorites.title')" />
      <NSelect
        :value="appStore.activeGameRoot"
        class="fav__root"
        size="medium"
        :options="appStore.gameRoots.map((path) => ({ label: path, value: path }))"
        :placeholder="t('pages.start.noRoot')"
        :disabled="appStore.gameRoots.length === 0"
        @update:value="(path: string) => appStore.setActiveRoot(path)"
      />
      <!-- 原版「管理」= 打开 AddonPackagesFilePrefs 目录 -->
      <NButton size="medium" :disabled="!hasRoot" @click="openPrefsDir">
        {{ t('pages.favorites.manage') }}
      </NButton>
    </header>

    <!-- 原版筛选：多选下拉，占位「筛选收藏隐藏」 -->
    <div class="fav__filters">
      <NSelect
        :value="kinds"
        multiple
        size="medium"
        class="fav__filter-select"
        :options="kindOptions"
        :placeholder="t('pages.favorites.filterLabel')"
        :aria-label="t('pages.favorites.filterLabel')"
        @update:value="(value: PrefKind[]) => { kinds = value; page = 1 }"
      />
    </div>

    <Panel class="fav__card">
      <div class="fav__head">
        <span class="fav__total">{{ t('pages.favorites.total', { n: filtered.length }) }}</span>
        <div class="fav__head-actions">
          <NButton
            size="small"
            secondary
            @click="managing = !managing; selected = new Set()"
          >
            {{ t('common.selectAll') }}
          </NButton>
          <NButton
            v-if="managing || selected.size > 0"
            size="small"
            :disabled="selected.size === 0"
            @click="deleteSelected"
          >
            {{ t('common.delete') }}
          </NButton>
          <NPagination
            v-model:page="page"
            v-model:page-size="pageSize"
            :item-count="filtered.length"
            :page-sizes="[20, 60, 100]"
            show-size-picker
            size="small"
            class="fav__pager"
          />
        </div>
      </div>

      <div class="fav__body">
        <Skeleton v-if="loading && items.length === 0" variant="rows" :count="8" />

        <div v-else-if="paged.length > 0" class="fav-list">
          <div
            v-for="item in paged"
            :key="item.filePath"
            class="fav-row"
            :class="{ 'fav-row--selected': selected.has(item.filePath) }"
            :role="managing ? 'button' : undefined"
            :tabindex="managing ? 0 : undefined"
            @click="managing ? toggleRow(item.filePath) : undefined"
          >
            <span v-if="managing" class="fav-row__check" aria-hidden="true">
              {{ selected.has(item.filePath) ? '☑' : '☐' }}
            </span>
            <span class="fav-row__icon">
              <NIcon size="16"><AppIcon name="star" /></NIcon>
            </span>
            <span class="fav-row__name" :title="item.filePath">{{ item.fileName }}</span>
            <span class="fav-row__kind">{{ kindLabel(kindOf(item)) }}</span>
            <span class="fav-row__size vt-num">{{ formatBytes(item.size) }}</span>
          </div>
        </div>

        <EmptyState
          v-else
          :description="!hasRoot ? t('pages.start.noRoot') : t('pages.favorites.empty')"
          :hint="hasRoot ? t('pages.favorites.emptyHint') : t('pages.sweep.needRootHint')"
        >
          <template v-if="!hasRoot" #action>
            <NButton type="primary" @click="$router.push('/resources/libraryDir')">
              {{ t('pages.sweep.goLibrary') }}
            </NButton>
          </template>
        </EmptyState>
      </div>
    </Panel>

    <p v-if="managing" class="fav__hint">{{ t('pages.favorites.deleteHint') }}</p>
  </section>
</template>

<style scoped>
.fav {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

/* 标题行：标题 + 根下拉 200 + 管理（原版 flex-row gap-16） */
.fav__top {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
}

.fav__root {
  width: 200px;
}

/* 筛选行：200px 多选下拉 + 两个快捷筛选 */
.fav__filters {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
}

.fav__filter-select {
  width: 200px;
}

/* 结果卡：header 12px 16px（总数在左、分页在右） */
.fav__card {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.fav__head {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}

.fav__total {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.fav__head-actions {
  display: flex;
  gap: 12px;
  align-items: center;
}

.fav__body {
  flex: 1;
  min-height: 0;
  padding: 0 16px 12px;
  overflow: auto;
}

.fav-list {
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

/* 行：紧凑、底边分隔、悬停高亮 */
.fav-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 8px var(--vt-space-3);
  border-bottom: 1px solid var(--vt-divider);
  transition: background-color 0.15s ease;
}

.fav-row:last-child {
  border-bottom: none;
}

.fav-row:hover {
  background: var(--vt-bg-hover);
}

.fav-row--selected {
  background: color-mix(in srgb, var(--vt-primary) 12%, transparent);
}

.fav-row__check {
  flex: none;
  font-size: 14px;
  color: var(--vt-primary-text);
}

.fav-row__icon {
  display: flex;
  flex: none;
  align-items: center;
  color: var(--vt-primary-text);
}

.fav-row__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fav-row__kind {
  flex: none;
  padding: 1px 6px;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.fav-row__size {
  flex-shrink: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.fav__hint {
  flex: none;
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
