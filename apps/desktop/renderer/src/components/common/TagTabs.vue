<script setup lang="ts">
/**
 * 下划线标签页：对齐 vambox 1.2.2 实测的 `preview-tab` 规格
 * （padding 10px 14px、2px 主色下划线、非活动 text-3、活动 600 字重）。
 *
 * 用自绘 button 而不是 NTabs：原版这套标签是「一排可横滚的文字标签」，
 * 没有 Naive 的卡片/分段外观，自绘能与原版逐像素对齐。
 */
withDefaults(
  defineProps<{
    /** 标签项 */
    items: { key: string; label: string; count?: number }[]
    /** 当前选中 key */
    value: string
  }>(),
  {}
)

defineEmits<{ 'update:value': [key: string] }>()
</script>

<template>
  <div class="tag-tabs" role="tablist">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      role="tab"
      class="tag-tabs__item"
      :class="{ 'tag-tabs__item--active': item.key === value }"
      :aria-selected="item.key === value"
      @click="$emit('update:value', item.key)"
    >
      <span>{{ item.label }}</span>
      <span v-if="typeof item.count === 'number'" class="tag-tabs__count vt-num">{{
        item.count
      }}</span>
    </button>
  </div>
</template>

<style scoped>
.tag-tabs {
  display: flex;
  gap: var(--vt-space-1);
  overflow-x: auto;
  border-bottom: 1px solid var(--vt-divider);
  scrollbar-width: none;
}

.tag-tabs::-webkit-scrollbar {
  height: 0;
}

.tag-tabs__item {
  display: inline-flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 10px 14px;
  font: inherit;
  color: var(--vt-text-tertiary);
  white-space: nowrap;
  appearance: none;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  transition:
    color 0.15s ease,
    border-color 0.15s ease;
}

.tag-tabs__item:hover {
  color: var(--vt-text-secondary);
}

.tag-tabs__item--active {
  color: var(--vt-primary-text);
  border-bottom-color: var(--vt-primary-text);
  font-weight: 400;
}

.tag-tabs__count {
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.tag-tabs__item--active .tag-tabs__count {
  color: inherit;
}
</style>
