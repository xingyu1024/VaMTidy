<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NIcon, NTooltip } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import CategoryTag from './CategoryTag.vue'
import { relativeAddonPath, type MissingPackageRow } from '../../utils/missing-deps'

/**
 * 缺失依赖结果行（对齐 1.2.2 `MissingDepsListRow`，`assets/index-Bvc58wix.js`）。
 *
 * 原版结构（实测 CSS：`.missing-dep-item` flex/gap 16、`.missing-dep-severity`
 * 左 1px 分隔线 + min-width 80、计数 22px）：
 *   [勾选] [缩略图 60×60] [类型标签 + 包名 + 「详情」 | 相对路径]
 *   [右侧 severity：缺失数量 + 「个缺失依赖」+「查看详情」]
 *
 * 缩略图由页面懒加载后回填到 `row.thumbnail`；没有图时显示占位图标。
 */

const props = defineProps<{
  item: MissingPackageRow
  checked: boolean
}>()

const emit = defineEmits<{
  'toggle-checked': [value: boolean]
  'open-detail': [filePath: string]
  'open-missing-modal': [item: MissingPackageRow]
}>()

const { t } = useI18n()

/** 原版 tooltip 展示完整路径，行内显示 `AddonPackages` 之后的相对路径。 */
const relativePath = computed(() => relativeAddonPath(props.item.filePath))
</script>

<template>
  <div class="missing-dep-item">
    <NCheckbox
      size="large"
      class="missing-dep-item__check"
      :checked="checked"
      :aria-label="item.fileName"
      @update:checked="(value: boolean) => emit('toggle-checked', value)"
    />

    <span class="missing-dep-item__thumb">
      <img v-if="item.thumbnail" :src="item.thumbnail" :alt="item.fileName" loading="lazy" />
      <NIcon v-else :size="20"><AppIcon name="cube" /></NIcon>
    </span>

    <div class="missing-dep-item__main">
      <div class="missing-dep-item__title">
        <CategoryTag :category="item.category" />
        <span class="missing-dep-item__name" :title="item.fileName">{{ item.fileName }}</span>
        <NButton
          size="tiny"
          quaternary
          type="primary"
          @click.stop="emit('open-detail', item.filePath)"
        >
          {{ t('pages.download.missing.detail') }}
        </NButton>
      </div>
      <NTooltip trigger="hover" :delay="300">
        <template #trigger>
          <span class="missing-dep-item__path">{{ relativePath }}</span>
        </template>
        {{ item.filePath }}
      </NTooltip>
    </div>

    <div class="missing-dep-item__severity">
      <span class="missing-dep-item__count vt-num">{{ item.missingDeps.length }}</span>
      <span class="missing-dep-item__count-unit">{{ t('pages.download.missing.countUnit') }}</span>
      <NButton
        size="tiny"
        quaternary
        type="primary"
        class="missing-dep-item__more"
        @click="emit('open-missing-modal', item)"
      >
        {{ t('pages.download.missing.viewDetail') }}
      </NButton>
    </div>
  </div>
</template>

<style scoped>
/* 原版 `.missing-dep-item`：flex / align-items center / gap 16 / overflow hidden */
.missing-dep-item {
  display: flex;
  gap: 16px;
  align-items: center;
  overflow: hidden;
}

.missing-dep-item__check {
  flex-shrink: 0;
}

.missing-dep-item__thumb {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-elevated);
  border-radius: var(--vt-radius-sm);
}

.missing-dep-item__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.missing-dep-item__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
}

.missing-dep-item__title {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.missing-dep-item__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.missing-dep-item__path {
  display: block;
  overflow: hidden;
  font-size: 12px;
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 `.missing-dep-severity`：左分隔线、纵向居中、min-width 80 */
.missing-dep-item__severity {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: center;
  min-width: 80px;
  padding-left: 12px;
  border-left: 1px solid var(--vt-border);
}

.missing-dep-item__count {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.2;
}

.missing-dep-item__count-unit {
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.missing-dep-item__more {
  margin-top: 2px;
}
</style>
