<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NIcon, NInput, NModal, NPagination, useMessage } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import { queryPresets } from '../../db/repositories'
import type { BasePresetRow } from '../../db/schema'
import {
  PRESET_CATEGORIES,
  presetCategoryFromPath,
  type PresetCategory
} from '../../utils/preset-dependencies'

/**
 * 「选择预设」弹窗（原版下载页 添加预设 / 从预设选择）。
 *
 * 左栏按预设类型过滤（全部 + 10 类，带计数），右栏列表 + 搜索 + 全选 / 反选，
 * 60 条/页。保存时返回预设文件路径，由调用方合并解析依赖。
 */

const props = defineProps<{ show: boolean; root: string }>()
const emit = defineEmits<{
  'update:show': [value: boolean]
  confirm: [paths: string[]]
}>()

const { t } = useI18n()
const message = useMessage()

const PAGE_SIZE = 60
const presets = ref<BasePresetRow[]>([])
const loading = ref(false)
const keyword = ref('')
const typeFilter = ref<'all' | PresetCategory>('all')
const page = ref(1)
const selected = ref<Set<string>>(new Set())

const CATEGORY_LABEL_KEY: Record<PresetCategory, string> = {
  appearance: 'catAppearance',
  clothing: 'catClothing',
  hair: 'catHair',
  pose: 'catPose',
  morphs: 'catMorphs',
  skin: 'catSkin',
  general: 'catGeneral',
  plugin: 'catPlugins',
  scenePlugin: 'catScenePlugins',
  scene: 'catScene'
}

const CATEGORY_ICON: Record<PresetCategory, string> = {
  appearance: 'person',
  clothing: 'shirt',
  hair: 'hair',
  pose: 'pose',
  morphs: 'morph',
  skin: 'skin',
  general: 'cube',
  plugin: 'plugin',
  scenePlugin: 'plugin',
  scene: 'scene'
}

function categoryOf(row: BasePresetRow): PresetCategory {
  return (row.type as PresetCategory) || presetCategoryFromPath(row.filepath)
}

function categoryLabel(category: PresetCategory): string {
  return t(`pages.preset.${CATEGORY_LABEL_KEY[category]}`)
}

const categories = computed(() => [
  {
    key: 'all' as const,
    label: t('pages.preset.typeAll'),
    count: presets.value.length,
    icon: 'grid'
  },
  ...PRESET_CATEGORIES.map((category) => ({
    key: category,
    label: categoryLabel(category),
    count: presets.value.filter((row) => categoryOf(row) === category).length,
    icon: CATEGORY_ICON[category]
  }))
])

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return presets.value.filter((row) => {
    if (typeFilter.value !== 'all' && categoryOf(row) !== typeFilter.value) return false
    if (q && !row.filename.toLowerCase().includes(q)) return false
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
    typeFilter.value = 'all'
    page.value = 1
    selected.value = new Set()
    void reload()
  }
)

watch([keyword, typeFilter], () => {
  page.value = 1
})

async function reload(): Promise<void> {
  if (!props.root) {
    presets.value = []
    return
  }
  loading.value = true
  try {
    presets.value = await queryPresets(props.root)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

function toggle(row: BasePresetRow): void {
  const next = new Set(selected.value)
  if (next.has(row.filepath)) next.delete(row.filepath)
  else next.add(row.filepath)
  selected.value = next
}

function selectAll(): void {
  selected.value = new Set(filtered.value.map((row) => row.filepath))
}

function invert(): void {
  const next = new Set<string>()
  for (const row of filtered.value) if (!selected.value.has(row.filepath)) next.add(row.filepath)
  selected.value = next
}

function close(): void {
  emit('update:show', false)
}

function confirm(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.download.picker.nothingSelected'))
    return
  }
  emit('confirm', [...selected.value])
  emit('update:show', false)
}

function formatTime(value: number): string {
  if (!value) return '—'
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="preset-picker"
    style="width: min(620px, calc(100vw - 32px))"
    :closable="false"
    @update:show="emit('update:show', $event)"
  >
    <template #header>
      <div class="preset-picker__head">
        <span class="preset-picker__title">{{ t('pages.download.picker.presetTitle') }}</span>
        <div class="preset-picker__head-actions">
          <NButton size="small" @click="close">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" @click="confirm">
            {{ t('pages.download.picker.save') }}
          </NButton>
        </div>
      </div>
    </template>

    <div class="preset-picker__toolbar">
      <NInput
        v-model:value="keyword"
        size="small"
        clearable
        :placeholder="t('pages.download.picker.searchPreset')"
      />
      <div class="preset-picker__toolbar-spacer" />
      <NButton size="small" @click="selectAll">{{ t('pages.download.picker.selectAll') }}</NButton>
      <NButton size="small" @click="invert">{{ t('pages.download.picker.invert') }}</NButton>
    </div>

    <div class="preset-picker__body">
      <div class="preset-picker__types">
        <button
          v-for="cat in categories"
          :key="cat.key"
          type="button"
          class="preset-picker__type"
          :class="{ 'preset-picker__type--active': typeFilter === cat.key }"
          @click="typeFilter = cat.key"
        >
          <NIcon :size="16"><AppIcon :name="cat.icon" /></NIcon>
          <span class="preset-picker__type-label">{{ cat.label }} ({{ cat.count }})</span>
        </button>
      </div>

      <div class="preset-picker__main">
        <div class="preset-picker__summary">
          <span>{{ t('pages.download.picker.totalPresets', { n: filtered.length }) }}</span>
          <span class="preset-picker__selected">
            {{ t('pages.download.picker.selectedCount', { n: selected.size }) }}
          </span>
        </div>

        <div v-if="loading" class="preset-picker__empty">{{ t('common.loading') }}</div>
        <div v-else-if="paged.length === 0" class="preset-picker__empty">
          {{ t('pages.download.picker.noPresets') }}
        </div>
        <div v-else class="preset-picker__list">
          <label
            v-for="row in paged"
            :key="row.filepath"
            class="preset-picker__row"
            :class="{ 'preset-picker__row--active': selected.has(row.filepath) }"
          >
            <NCheckbox :checked="selected.has(row.filepath)" @update:checked="toggle(row)" />
            <span class="preset-picker__name" :title="row.filepath">{{ row.filename }}</span>
            <span class="preset-picker__meta">{{ categoryLabel(categoryOf(row)) }}</span>
            <span class="preset-picker__meta">{{ formatTime(row.modified_at) }}</span>
          </label>
        </div>

        <NPagination
          v-if="pageCount > 1"
          v-model:page="page"
          size="small"
          :page-count="pageCount"
          class="preset-picker__pagination"
        />
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.preset-picker__toolbar :deep(.n-input__border) {
  border: 1px solid var(--vt-border);
}

.preset-picker__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.preset-picker__title {
  font-size: 16px;
}

.preset-picker__head-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.preset-picker__toolbar {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-bottom: var(--vt-space-3);
}

.preset-picker__toolbar :deep(.n-input) {
  width: 220px;
}

.preset-picker__toolbar-spacer {
  flex: 1;
}

.preset-picker__body {
  display: flex;
  gap: var(--vt-space-2);
  height: min(420px, 58vh);
  min-height: 0;
}

.preset-picker__types {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 2px;
  width: 158px;
  padding-right: var(--vt-space-2);
  overflow: auto;
  border-right: 1px solid var(--vt-divider);
}

.preset-picker__type {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 5px 6px;
  overflow: hidden;
  font: inherit;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
}

.preset-picker__type:hover {
  background: var(--vt-bg-hover);
}

.preset-picker__type--active {
  color: var(--vt-primary-text);
  background: var(--vt-primary-soft);
}

.preset-picker__type-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.preset-picker__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.preset-picker__summary {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--vt-space-2);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.preset-picker__selected {
  color: var(--vt-primary-text);
}

.preset-picker__empty {
  display: grid;
  flex: 1;
  place-items: center;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.preset-picker__list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  overflow: auto;
}

.preset-picker__row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 5px 8px;
  cursor: pointer;
  border-radius: var(--vt-radius-sm);
}

.preset-picker__row:hover {
  background: var(--vt-bg-hover);
}

.preset-picker__row--active {
  background: var(--vt-primary-soft);
}

.preset-picker__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-picker__meta {
  flex: none;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
}

.preset-picker__pagination {
  flex: none;
  justify-content: center;
  padding-top: var(--vt-space-2);
}
</style>
