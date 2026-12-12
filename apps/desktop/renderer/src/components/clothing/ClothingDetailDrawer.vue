<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDrawer, NDrawerContent, NIcon, NTag, useMessage } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import { api } from '../../api'
import { formatBytes } from '../../utils/format'
import type { ClothingItem } from '@vamtidy/contracts'

const props = defineProps<{
  show: boolean
  item: ClothingItem | null
  thumb?: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  raw: [item: ClothingItem]
}>()

const { t } = useI18n()
const message = useMessage()

const tags = computed(() => {
  const item = props.item
  if (!item) return []
  const builtin = item.replaceBuiltInTags ? [] : item.builtinTags
  return [...new Set([...builtin, ...item.userTags])]
})

const varFileName = computed(() => {
  const path = props.item?.varPath ?? ''
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
})

const usageText = computed(() => {
  const item = props.item
  if (!item) return '—'
  if (typeof item.usageCount !== 'number') return t('pages.clothing.usageUnknown')
  return item.usageCount === 0
    ? t('pages.clothing.unused')
    : t('pages.clothing.used', { n: item.usageCount })
})

async function openLocation(): Promise<void> {
  if (!props.item) return
  await api.path.openFileLocation(props.item.varPath).catch(() => undefined)
}

async function copyPath(): Promise<void> {
  if (!props.item) return
  try {
    await navigator.clipboard.writeText(props.item.internalPath)
    message.success(t('pages.clothing.detailCopied'))
  } catch {
    message.error(t('pages.clothing.detailCopyFailed'))
  }
}
</script>

<template>
  <NDrawer
    :show="show"
    :width="560"
    placement="right"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <NDrawerContent
      :title="t('pages.clothing.detailTitle')"
      closable
      @update:show="(value: boolean) => emit('update:show', value)"
    >
      <div v-if="item" class="clothing-detail">
        <section class="clothing-detail__head">
          <div class="clothing-detail__thumb">
            <img v-if="thumb" :src="thumb" :alt="item.name" />
            <NIcon v-else :size="26"><AppIcon name="shirt" /></NIcon>
          </div>
          <div class="clothing-detail__title">
            <p class="clothing-detail__name" :title="item.name">{{ item.name }}</p>
            <div class="clothing-detail__tags">
              <NTag size="small" :bordered="false">{{ item.itemType ?? item.category }}</NTag>
              <NTag size="small" :bordered="false" type="info">{{ item.gender }}</NTag>
              <NTag
                size="small"
                :bordered="false"
                :type="item.source === 'custom' ? 'success' : 'default'"
              >
                {{
                  item.source === 'custom'
                    ? t('pages.clothing.sourceCustomBadge')
                    : t('pages.clothing.detailSourceVar')
                }}
              </NTag>
              <NTag v-if="(item.packageCount ?? 0) > 1" size="small" :bordered="false" warning>
                {{ t('pages.clothing.multiPackage', { n: item.packageCount }) }}
              </NTag>
            </div>
          </div>
        </section>

        <section class="clothing-detail__section">
          <h4 class="clothing-detail__section-title">{{ t('pages.clothing.detailBasic') }}</h4>
          <dl class="clothing-detail__fields">
            <dt>{{ t('pages.clothing.detailCreator') }}</dt>
            <dd>{{ item.creator }}</dd>
            <dt>{{ t('pages.clothing.detailGender') }}</dt>
            <dd>{{ item.gender }}</dd>
            <dt>{{ t('pages.clothing.detailType') }}</dt>
            <dd>{{ item.category }}</dd>
            <dt>{{ t('pages.clothing.detailUid') }}</dt>
            <dd>{{ item.uid ?? '—' }}</dd>
            <dt>{{ t('pages.clothing.detailPackage') }}</dt>
            <dd class="clothing-detail__path" :title="item.varPath">{{ varFileName }}</dd>
            <dt>{{ t('pages.clothing.detailInternalPath') }}</dt>
            <dd class="clothing-detail__path" :title="item.internalPath">
              {{ item.internalPath }}
            </dd>
            <dt>{{ t('pages.clothing.detailSize') }}</dt>
            <dd class="vt-num">{{ item.sizeBytes ? formatBytes(item.sizeBytes) : '—' }}</dd>
            <dt>{{ t('pages.clothing.detailUsage') }}</dt>
            <dd>{{ usageText }}</dd>
          </dl>
        </section>

        <section class="clothing-detail__section">
          <h4 class="clothing-detail__section-title">
            {{ t('pages.clothing.detailTags', { n: tags.length }) }}
          </h4>
          <div v-if="tags.length > 0" class="clothing-detail__tag-list">
            <NTag v-for="tag in tags" :key="tag" size="small" :bordered="false">{{ tag }}</NTag>
          </div>
          <p v-else class="clothing-detail__empty">{{ t('pages.clothing.detailNoTags') }}</p>
        </section>

        <section class="clothing-detail__section">
          <h4 class="clothing-detail__section-title">
            {{ t('pages.clothing.detailVariants', { n: item.variants?.length ?? 0 }) }}
          </h4>
          <ul v-if="item.variants?.length" class="clothing-detail__variants">
            <li v-for="variant in item.variants" :key="variant.internalPath">
              <span class="clothing-detail__variant-name" :title="variant.name">
                {{ variant.name }}
              </span>
              <span class="clothing-detail__variant-path" :title="variant.internalPath">
                {{ variant.internalPath }}
              </span>
            </li>
          </ul>
          <p v-else class="clothing-detail__empty">{{ t('pages.clothing.detailNoVariants') }}</p>
        </section>

        <section v-if="(item.otherPackages?.length ?? 0) > 0" class="clothing-detail__section">
          <h4 class="clothing-detail__section-title">
            {{ t('pages.clothing.detailOtherPackages', { n: item.otherPackages?.length ?? 0 }) }}
          </h4>
          <ul class="clothing-detail__variants">
            <li v-for="name in item.otherPackages" :key="name">
              <span class="clothing-detail__variant-name" :title="name">{{ name }}</span>
            </li>
          </ul>
        </section>

        <section class="clothing-detail__actions">
          <NButton secondary @click="openLocation">
            <template #icon
              ><NIcon :size="15"><AppIcon name="folder" /></NIcon
            ></template>
            {{ t('pages.clothing.detailOpenFolder') }}
          </NButton>
          <NButton secondary @click="copyPath">{{ t('pages.clothing.detailCopyPath') }}</NButton>
          <NButton v-if="item.vamPath" secondary @click="emit('raw', item)">
            {{ t('pages.clothing.colRaw') }}
          </NButton>
        </section>
      </div>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.clothing-detail {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.clothing-detail__head {
  display: flex;
  gap: 12px;
  align-items: center;
}

.clothing-detail__thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 88px;
  height: 88px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-sunken);
  border-radius: var(--vt-radius-md);
}

.clothing-detail__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.clothing-detail__title {
  min-width: 0;
}

.clothing-detail__name {
  margin: 0 0 8px;
  overflow: hidden;
  font-size: 16px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing-detail__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.clothing-detail__section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.clothing-detail__section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
}

.clothing-detail__fields {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 8px 12px;
  margin: 0;
  font-size: 13px;
}

.clothing-detail__fields dt {
  color: var(--vt-text-tertiary);
}

.clothing-detail__fields dd {
  margin: 0;
  word-break: break-all;
}

.clothing-detail__path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing-detail__tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.clothing-detail__empty {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.clothing-detail__variants {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  padding: 0;
  margin: 0;
  overflow: auto;
  list-style: none;
}

.clothing-detail__variants li {
  display: flex;
  gap: 12px;
  justify-content: space-between;
  padding: 4px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.clothing-detail__variant-name,
.clothing-detail__variant-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing-detail__variant-path {
  color: var(--vt-text-tertiary);
}

.clothing-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
