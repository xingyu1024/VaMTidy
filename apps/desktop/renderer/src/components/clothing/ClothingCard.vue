<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NIcon, NPopover, NTag } from 'naive-ui'
import type { ClothingItem } from '@vamtidy/contracts'
import AppIcon from '../common/AppIcon.vue'
import { formatBytes } from '../../utils/format'

/**
 * 服饰卡片（O-6）。
 *
 * 卡片本体与 1.2.2 实测一致：150px 黑底缩略图 + 渐变遮罩 + 来源/创建者/
 * 使用率/体积徽章 + 底部名称块。悬停 240ms 后浮层显示名称、创建者、性别、
 * 内置与用户标签、变体数——原版只有 `title` 原生提示，查看标签必须点开。
 *
 * 浮层用 NPopover 而不是自绘 absolute 层：卡片位于滚动容器内，
 * 自绘浮层会被 `overflow: auto` 裁掉；NPopover 默认挂 body。
 */
const props = defineProps<{
  item: ClothingItem
  /** data URL；缺省显示占位图标 */
  thumb?: string
  selected?: boolean
  /** 散装条目没有 VAR，来源徽章显示「本地」 */
  loose?: boolean
}>()

const emit = defineEmits<{
  toggle: []
  raw: []
  detail: []
}>()

const { t } = useI18n()

/** 标签并集：勾选「替换内置标签」后内置标签不再参与展示（与筛选同口径）。 */
const tags = computed(() => {
  const builtin = props.item.replaceBuiltInTags ? [] : props.item.builtinTags
  return [...new Set([...builtin, ...props.item.userTags])]
})

const usageText = computed(() => {
  if (typeof props.item.usageCount !== 'number') return t('pages.clothing.usageUnknown')
  return props.item.usageCount === 0
    ? t('pages.clothing.unused')
    : t('pages.clothing.used', { n: props.item.usageCount })
})
</script>

<template>
  <NPopover
    trigger="hover"
    placement="top"
    :delay="240"
    :duration="120"
    :show-arrow="false"
    class="clothing-card__popover"
  >
    <template #trigger>
      <article
        class="clothing__card"
        :class="{ 'clothing__card--selected': selected }"
        tabindex="0"
        :title="item.internalPath"
        @click="emit('toggle')"
        @keydown.enter.prevent="emit('toggle')"
        @keydown.space.prevent="emit('toggle')"
      >
        <div class="clothing__thumb">
          <img v-if="thumb" :src="thumb" :alt="item.name" loading="lazy" />
          <span v-else class="clothing__thumb-empty">
            <NIcon size="22"><AppIcon name="shirt" /></NIcon>
          </span>
          <span
            class="clothing__source-badge"
            :class="loose ? 'clothing__source-badge--custom' : 'clothing__source-badge--var'"
          >
            {{ loose ? t('pages.clothing.sourceCustomBadge') : 'VAR' }}
          </span>
          <span class="clothing__creator">{{ item.creator }}</span>
          <span
            v-if="typeof item.usageCount === 'number'"
            class="clothing__usage-badge"
            :class="{ 'clothing__usage-badge--unused': item.usageCount === 0 }"
          >
            {{ usageText }}
          </span>
          <span v-if="item.sizeBytes" class="clothing__size-badge">
            {{ formatBytes(item.sizeBytes) }}
          </span>
          <!-- D-25：跨包重复 uid 已被主进程合并为一条，这里提示「另有 N 个包」 -->
          <span v-if="(item.packageCount ?? 0) > 1" class="clothing__dup-badge">
            {{ t('pages.clothing.multiPackage', { n: item.packageCount }) }}
          </span>
          <span class="clothing__info">
            <span class="clothing__name">{{ item.name }}</span>
          </span>
          <div class="clothing__actions">
            <button
              type="button"
              class="clothing__action"
              :title="t('pages.clothing.detailButton')"
              @click.stop="emit('detail')"
            >
              {{ t('pages.clothing.detailButton') }}
            </button>
            <button
              v-if="item.vamPath"
              type="button"
              class="clothing__action"
              :title="t('pages.clothing.colRaw')"
              @click.stop="emit('raw')"
            >
              {{ t('pages.clothing.colRaw') }}
            </button>
          </div>
        </div>
      </article>
    </template>

    <!-- O-6：悬停浮层 -->
    <div class="clothing-card__hover">
      <p class="clothing-card__hover-name">{{ item.name }}</p>
      <p class="clothing-card__hover-meta">
        {{ item.creator }} · {{ item.itemType ?? item.gender }}
      </p>
      <p v-if="item.uid" class="clothing-card__hover-uid">{{ item.uid }}</p>
      <div v-if="tags.length > 0" class="clothing-card__hover-tags">
        <NTag v-for="tag in tags.slice(0, 8)" :key="tag" size="tiny" :bordered="false">
          {{ tag }}
        </NTag>
        <span v-if="tags.length > 8" class="clothing-card__hover-more">+{{ tags.length - 8 }}</span>
      </div>
      <p class="clothing-card__hover-extra">
        <span>{{ usageText }}</span>
        <span v-if="item.variants?.length">
          {{ t('pages.clothing.rawVariants', { n: item.variants.length }) }}
        </span>
        <span v-if="item.sizeBytes">{{ formatBytes(item.sizeBytes) }}</span>
      </p>
    </div>
  </NPopover>
</template>

<style scoped>
.clothing__card {
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  border-radius: var(--vt-radius-lg);
  transition:
    box-shadow 0.25s ease,
    transform 0.25s ease;
}

.clothing__card:hover {
  box-shadow: var(--vt-shadow-md);
}

.clothing__card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

.clothing__card--selected {
  outline: 2px solid var(--vt-primary);
  outline-offset: -2px;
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
  font-weight: 400;
  color: #fff;
  border-radius: var(--vt-radius-sm);
}

.clothing__source-badge--var {
  background: rgb(32 128 240 / 85%);
}

.clothing__source-badge--custom {
  background: rgb(24 160 88 / 85%);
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

/* 跨包重复徽章（D-25 聚合后提示副本数），放在体积徽章下方 */
.clothing__dup-badge {
  position: absolute;
  top: 54px;
  right: 8px;
  z-index: 3;
  padding: 2px 6px;
  font-size: 10px;
  color: #fff;
  background: rgb(255 118 146 / 78%);
  border-radius: 4px;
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

.clothing__actions {
  position: absolute;
  right: 6px;
  bottom: 30px;
  z-index: 3;
  display: flex;
  gap: 4px;
}

.clothing__action {
  padding: 1px 6px;
  border: 1px solid var(--vt-border-1);
  border-radius: 4px;
  background: color-mix(in srgb, var(--vt-bg-1) 82%, transparent);
  color: var(--vt-text-secondary);
  font-size: var(--vt-font-size-xs);
  cursor: pointer;
}

.clothing__action:hover {
  color: var(--vt-text-primary);
  border-color: var(--vt-border-2);
}

/* 悬停浮层 */
.clothing-card__hover {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 260px;
}

.clothing-card__hover-name {
  margin: 0;
  font-size: var(--vt-font-size-lg);
  font-weight: 400;
  color: var(--vt-text-primary);
}

.clothing-card__hover-meta,
.clothing-card__hover-uid {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  word-break: break-all;
}

.clothing-card__hover-uid {
  color: var(--vt-text-tertiary);
}

.clothing-card__hover-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.clothing-card__hover-more {
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.clothing-card__hover-extra {
  display: flex;
  gap: var(--vt-space-3);
  margin: 2px 0 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}
</style>
