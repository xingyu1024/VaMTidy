<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NIcon, NInput, NModal, NPagination, useMessage } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import { api } from '../../api'
import { queryPackages, queryPackageDependencies, type PackageRecord } from '../../db/repositories'
import { LruCache } from '../../utils/lru-cache'
import { mapConcurrent } from '../../utils/concurrency'
import { expandDependencyFiles } from '../../utils/var-filter'

/**
 * 「选择 VAR 文件」弹窗（原版 VarFilesSelectModal 的紧凑版）。
 *
 * 数据来自 `PackageDatabase`（与 1.2.2 同表）；左侧按 AddonPackages 一级目录
 * 过滤，右侧 4×5 卡片网格 + 缩略图 + 勾选，支持全选 / 反选 / 带上依赖。
 * 保存时返回 `.var` 文件名，由调用方决定后续分析或下载。
 */

const props = defineProps<{ show: boolean; root: string }>()
const emit = defineEmits<{
  'update:show': [value: boolean]
  confirm: [fileNames: string[]]
}>()

const { t } = useI18n()
const message = useMessage()

const PAGE_SIZE = 20
const packages = ref<PackageRecord[]>([])
const loading = ref(false)
const keyword = ref('')
const dirFilter = ref('')
const page = ref(1)
const selected = ref<Set<string>>(new Set())
const withDependencies = ref(false)

const thumbs = new LruCache<string, string>(120)
const thumbsVersion = ref(0)
const thumbPending = new Set<string>()

function thumbOf(filePath: string): string | undefined {
  void thumbsVersion.value
  return thumbs.get(filePath)
}

async function loadThumbs(list: PackageRecord[]): Promise<void> {
  const pending = list.filter((pkg) => !thumbs.has(pkg.filePath) && !thumbPending.has(pkg.filePath))
  if (pending.length === 0) return
  for (const pkg of pending) thumbPending.add(pkg.filePath)
  await mapConcurrent(pending, 4, async (pkg) => {
    try {
      const res = (await api.var.thumbnail(pkg.filePath)) as {
        base64: string
        mime: string
      } | null
      if (res) {
        thumbs.set(pkg.filePath, `data:${res.mime};base64,${res.base64}`)
        thumbsVersion.value += 1
      }
    } catch {
      // 单张失败保留占位
    } finally {
      thumbPending.delete(pkg.filePath)
    }
  })
}

const addonDir = computed(() => `${props.root.replace(/[\\/]+$/, '')}/AddonPackages`)

function relDir(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/')
  const base = addonDir.value
  if (!base || !norm.startsWith(`${base}/`)) return ''
  const rest = norm.slice(base.length + 1)
  const index = rest.lastIndexOf('/')
  return index === -1 ? '' : rest.slice(0, index)
}

const dirs = computed(() => {
  const set = new Set<string>()
  for (const pkg of packages.value) {
    const dir = relDir(pkg.filePath)
    if (dir) set.add(dir.split('/')[0])
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
})

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return packages.value.filter((pkg) => {
    if (dirFilter.value) {
      const dir = relDir(pkg.filePath)
      if (dir !== dirFilter.value && !dir.startsWith(`${dirFilter.value}/`)) return false
    }
    if (q && !pkg.fileName.toLowerCase().includes(q)) return false
    return true
  })
})

const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)))

const paged = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE
  return filtered.value.slice(start, start + PAGE_SIZE)
})

watch(
  () => props.show,
  (show) => {
    if (!show) return
    keyword.value = ''
    dirFilter.value = ''
    page.value = 1
    selected.value = new Set()
    withDependencies.value = false
    void reload()
  }
)

watch([keyword, dirFilter], () => {
  page.value = 1
})

watch(paged, (list) => void loadThumbs(list), { immediate: true })

async function reload(): Promise<void> {
  if (!props.root) {
    packages.value = []
    return
  }
  loading.value = true
  try {
    packages.value = await queryPackages(props.root, { requiredBy: false })
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

function toggle(pkg: PackageRecord): void {
  const next = new Set(selected.value)
  if (next.has(pkg.fileName)) next.delete(pkg.fileName)
  else next.add(pkg.fileName)
  selected.value = next
}

function selectAll(): void {
  selected.value = new Set(filtered.value.map((pkg) => pkg.fileName))
}

function invert(): void {
  const next = new Set<string>()
  for (const pkg of filtered.value) if (!selected.value.has(pkg.fileName)) next.add(pkg.fileName)
  selected.value = next
}

function close(): void {
  emit('update:show', false)
}

async function confirm(): Promise<void> {
  if (selected.value.size === 0) {
    message.warning(t('pages.download.picker.nothingSelected'))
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
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="var-picker"
    style="width: min(560px, calc(100vw - 32px))"
    :closable="false"
    @update:show="emit('update:show', $event)"
  >
    <template #header>
      <div class="var-picker__head">
        <span class="var-picker__title">{{ t('pages.download.picker.varTitle') }}</span>
        <div class="var-picker__head-actions">
          <NButton size="small" @click="close">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" @click="confirm">
            {{ t('pages.download.picker.save') }}
          </NButton>
        </div>
      </div>
    </template>

    <div class="var-picker__toolbar">
      <NInput
        v-model:value="keyword"
        size="small"
        clearable
        :placeholder="t('pages.download.picker.searchVar')"
      />
      <div class="var-picker__toolbar-spacer" />
      <NButton size="small" @click="selectAll">{{ t('pages.download.picker.selectAll') }}</NButton>
      <NButton size="small" @click="invert">{{ t('pages.download.picker.invert') }}</NButton>
      <NCheckbox v-model:checked="withDependencies">
        {{ t('pages.download.picker.withDependencies') }}
      </NCheckbox>
    </div>

    <div class="var-picker__body">
      <div class="var-picker__tree">
        <button
          type="button"
          class="var-picker__tree-item"
          :class="{ 'var-picker__tree-item--active': dirFilter === '' }"
          @click="dirFilter = ''"
        >
          {{ t('pages.download.picker.allDirs') }}
        </button>
        <button
          v-for="dir in dirs"
          :key="dir"
          type="button"
          class="var-picker__tree-item"
          :class="{ 'var-picker__tree-item--active': dirFilter === dir }"
          :title="dir"
          @click="dirFilter = dir"
        >
          {{ dir }}
        </button>
      </div>

      <div class="var-picker__main">
        <div class="var-picker__summary">
          <span>{{ t('pages.download.picker.totalFiles', { n: filtered.length }) }}</span>
          <span class="var-picker__selected">
            {{ t('pages.download.picker.selectedCount', { n: selected.size }) }}
          </span>
        </div>

        <div v-if="loading" class="var-picker__empty">{{ t('common.loading') }}</div>
        <div v-else-if="paged.length === 0" class="var-picker__empty">
          {{ t('pages.download.picker.noFiles') }}
        </div>
        <div v-else class="var-picker__grid">
          <article
            v-for="pkg in paged"
            :key="pkg.fileName"
            class="var-picker__card"
            :class="{ 'var-picker__card--active': selected.has(pkg.fileName) }"
            :title="pkg.fileName"
            @click="toggle(pkg)"
          >
            <span class="var-picker__check">
              <NCheckbox
                :checked="selected.has(pkg.fileName)"
                @click.stop
                @update:checked="toggle(pkg)"
              />
            </span>
            <div class="var-picker__thumb">
              <img
                v-if="thumbOf(pkg.filePath)"
                :src="thumbOf(pkg.filePath)"
                :alt="pkg.packageName"
                loading="lazy"
              />
              <NIcon v-else :size="20"><AppIcon name="cube" /></NIcon>
            </div>
            <div class="var-picker__name">{{ pkg.fileName }}</div>
          </article>
        </div>

        <NPagination
          v-if="pageCount > 1"
          v-model:page="page"
          size="small"
          :page-count="pageCount"
          class="var-picker__pagination"
        />
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.var-picker__toolbar :deep(.n-input__border) {
  border: 1px solid var(--vt-border);
}

.var-picker__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.var-picker__title {
  font-size: 16px;
}

.var-picker__head-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.var-picker__toolbar {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-bottom: var(--vt-space-3);
}

.var-picker__toolbar :deep(.n-input) {
  width: 180px;
}

.var-picker__toolbar-spacer {
  flex: 1;
}

.var-picker__body {
  display: flex;
  gap: var(--vt-space-2);
  height: min(480px, 62vh);
  min-height: 0;
}

.var-picker__tree {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 2px;
  width: 118px;
  padding-right: var(--vt-space-2);
  overflow: auto;
  border-right: 1px solid var(--vt-divider);
}

.var-picker__tree-item {
  padding: 4px 6px;
  overflow: hidden;
  font: inherit;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
}

.var-picker__tree-item:hover {
  background: var(--vt-bg-hover);
}

.var-picker__tree-item--active {
  color: var(--vt-primary-text);
  background: var(--vt-primary-soft);
}

.var-picker__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.var-picker__summary {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--vt-space-2);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.var-picker__selected {
  color: var(--vt-primary-text);
}

.var-picker__empty {
  display: grid;
  flex: 1;
  place-items: center;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.var-picker__grid {
  display: grid;
  flex: 1;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--vt-space-2);
  align-content: start;
  min-height: 0;
  overflow: auto;
}

.var-picker__card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.var-picker__card--active {
  border-color: var(--vt-primary);
  box-shadow: 0 0 0 1px var(--vt-primary) inset;
}

.var-picker__check {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  background: var(--vt-bg-card);
  border-radius: var(--vt-radius-sm);
}

.var-picker__thumb {
  display: grid;
  flex: none;
  place-items: center;
  height: 62px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-sunken);
}

.var-picker__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.var-picker__name {
  display: -webkit-box;
  padding: 4px 6px;
  overflow: hidden;
  font-size: var(--vt-font-size-xs);
  line-height: 1.35;
  word-break: break-all;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.var-picker__pagination {
  flex: none;
  justify-content: center;
  padding-top: var(--vt-space-2);
}
</style>
