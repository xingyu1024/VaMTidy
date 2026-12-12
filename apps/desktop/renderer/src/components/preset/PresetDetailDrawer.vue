<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NCollapse,
  NCollapseItem,
  NDrawer,
  NDrawerContent,
  NIcon,
  NTag,
  useMessage
} from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import { api } from '../../api'
import { formatBytes } from '../../utils/format'

/** 抽屉只依赖展示字段，预设页与「从预设选择」弹窗都可复用。 */
export interface PresetDetailRow {
  id: string
  name: string
  category: string
  mtime: number
  size: number
  missingDeps: number
  missingList?: string[]
  dependencies?: string[]
  depError?: string
  thumbnail?: string
}

const props = defineProps<{
  show: boolean
  row: PresetDetailRow | null
  categoryLabel: string
  categoryColor: string
  /** 缺失依赖包名（补全依赖与「缺失 N 个」共用）。 */
  missing: string[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  delete: [id: string]
  'fill-deps': [id: string]
}>()

const { t } = useI18n()
const message = useMessage()

const dependencies = computed(() => props.row?.dependencies ?? [])
const created = computed(() => {
  const value = props.row?.mtime ?? 0
  if (!value) return '—'
  return new Date(value).toLocaleString()
})

async function openLocation(): Promise<void> {
  if (!props.row) return
  await api.path.openFileLocation(props.row.id).catch(() => undefined)
}

async function copyPath(): Promise<void> {
  if (!props.row) return
  try {
    await navigator.clipboard.writeText(props.row.id)
    message.success(t('pages.preset.detailCopied'))
  } catch {
    message.error(t('pages.preset.detailCopyFailed'))
  }
}

async function copyTo(): Promise<void> {
  if (!props.row) return
  const targetDir = await api.preset.copyWithDialog()
  if (!targetDir) return
  try {
    const result = await api.preset.copy(props.row.id, targetDir)
    if (result.failed > 0) message.warning(t('pages.preset.detailCopyFailed'))
    else message.success(t('pages.preset.detailCopyDone', { n: result.copied }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}
</script>

<template>
  <NDrawer
    :show="show"
    :width="480"
    placement="right"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <NDrawerContent
      :title="t('pages.preset.detailTitle')"
      closable
      @update:show="(value: boolean) => emit('update:show', value)"
    >
      <div v-if="row" class="preset-detail">
        <section class="preset-detail__head">
          <div class="preset-detail__thumb">
            <img v-if="row.thumbnail" :src="row.thumbnail" :alt="row.name" />
            <NIcon v-else :size="24"><AppIcon name="preset" /></NIcon>
          </div>
          <div class="preset-detail__title">
            <p class="preset-detail__name" :title="row.name">{{ row.name }}</p>
            <div class="preset-detail__tags">
              <NTag
                size="small"
                :bordered="false"
                :style="{ background: categoryColor, color: '#fff' }"
              >
                {{ categoryLabel }}
              </NTag>
              <NTag v-if="row.missingDeps > 0" size="small" :bordered="false" type="warning">
                {{ t('pages.preset.detailMissing', { n: row.missingDeps }) }}
              </NTag>
              <NTag v-else-if="row.depError" size="small" :bordered="false" type="warning">
                {{ t('pages.preset.depsError') }}
              </NTag>
            </div>
          </div>
        </section>

        <section class="preset-detail__section">
          <h4 class="preset-detail__section-title">{{ t('pages.preset.detailBasic') }}</h4>
          <dl class="preset-detail__fields">
            <dt>{{ t('pages.preset.detailType') }}</dt>
            <dd>{{ categoryLabel }}</dd>
            <dt>{{ t('pages.preset.detailSize') }}</dt>
            <dd class="vt-num">{{ formatBytes(row.size) }}</dd>
            <dt>{{ t('pages.preset.detailCreated') }}</dt>
            <dd class="vt-num">{{ created }}</dd>
            <dt>{{ t('pages.preset.detailPath') }}</dt>
            <dd class="preset-detail__path">
              <span :title="row.id">{{ row.id }}</span>
              <NButton size="tiny" secondary @click="copyPath">
                {{ t('pages.preset.detailCopyPath') }}
              </NButton>
            </dd>
          </dl>
        </section>

        <section class="preset-detail__section">
          <NCollapse>
            <NCollapseItem
              :title="t('pages.preset.detailDeps', { n: dependencies.length })"
              name="deps"
            >
              <div v-if="dependencies.length === 0" class="preset-detail__empty">
                {{ t('pages.preset.detailNoDeps') }}
              </div>
              <ul v-else class="preset-detail__deps">
                <li
                  v-for="name in dependencies"
                  :key="name"
                  :class="{ 'preset-detail__dep--missing': missing.includes(name) }"
                >
                  <span :title="name">{{ name }}</span>
                  <NTag v-if="missing.includes(name)" size="tiny" :bordered="false" type="warning">
                    {{ t('pages.preset.detailMissingTag') }}
                  </NTag>
                </li>
              </ul>
            </NCollapseItem>
          </NCollapse>
        </section>

        <section class="preset-detail__actions">
          <NButton secondary @click="openLocation">
            <template #icon
              ><NIcon :size="15"><AppIcon name="folder" /></NIcon
            ></template>
            {{ t('pages.preset.detailOpenFolder') }}
          </NButton>
          <NButton secondary @click="copyTo">
            <template #icon
              ><NIcon :size="15"><AppIcon name="copy" /></NIcon
            ></template>
            {{ t('pages.preset.detailCopyTo') }}
          </NButton>
          <NButton
            secondary
            :disabled="missing.length === 0"
            @click="row && emit('fill-deps', row.id)"
          >
            {{ t('pages.preset.detailFillDeps') }}
          </NButton>
          <NButton type="error" secondary @click="row && emit('delete', row.id)">
            {{ t('pages.preset.detailDelete') }}
          </NButton>
        </section>
      </div>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.preset-detail {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.preset-detail__head {
  display: flex;
  gap: 12px;
  align-items: center;
}

.preset-detail__thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 60px;
  height: 60px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-sunken);
  border-radius: var(--vt-radius-sm);
}

.preset-detail__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preset-detail__title {
  min-width: 0;
}

.preset-detail__name {
  margin: 0 0 6px;
  overflow: hidden;
  font-size: 16px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-detail__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preset-detail__section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.preset-detail__section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
}

.preset-detail__fields {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: 8px 12px;
  margin: 0;
  font-size: 13px;
}

.preset-detail__fields dt {
  color: var(--vt-text-tertiary);
}

.preset-detail__fields dd {
  margin: 0;
  word-break: break-all;
}

.preset-detail__path {
  display: flex;
  gap: 8px;
  align-items: center;
}

.preset-detail__path span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-detail__empty {
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.preset-detail__deps {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 260px;
  padding: 0;
  margin: 0;
  overflow: auto;
  list-style: none;
}

.preset-detail__deps li {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 4px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.preset-detail__deps li span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-detail__dep--missing {
  color: var(--vt-warning);
}

.preset-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
