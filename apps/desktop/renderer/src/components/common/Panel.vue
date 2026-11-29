<script setup lang="ts">
/**
 * 内容面板：把一块区域收进带边框的卡片里。
 *
 * vambox 1.2.2 的页面几乎都是「卡片叠卡片」：
 * 工具栏一块、结果区一块、侧栏一块，每块都是 `n-card`（白底 + 1px 边框
 * `rgb(239,239,245)` / 深色 `rgba(255,255,255,.09)` + 圆角 4px）。
 * 本仓之前把控件直接摊在页面背景上，观感「散」，不像原版成块的版面。
 *
 * 用法：
 *   <Panel>            → 无内边距的裸面板（自己控制 padding）
 *   <Panel padded>     → 16px 内边距
 *   <Panel title="…">  → 带标题条（标题条下分隔线）
 */
withDefaults(
  defineProps<{
    /** 面板标题（可空） */
    title?: string
    /** 内边距：false 时由内容自己控制（工具栏类通常用 12px） */
    padded?: boolean
    /** 无边框（用于嵌在别的面板里的次级块） */
    flush?: boolean
  }>(),
  { padded: false, flush: false }
)
</script>

<template>
  <section class="panel" :class="{ 'panel--flush': flush }">
    <header v-if="title || $slots.actions" class="panel__head">
      <h3 v-if="title" class="panel__title">{{ title }}</h3>
      <slot name="title" />
      <div v-if="$slots.actions" class="panel__actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="panel__body" :class="{ 'panel__body--padded': padded }">
      <slot />
    </div>
  </section>
</template>

<style scoped>
/* 原版 n-card 实测：白底、1px 边框 rgb(239,239,245)、圆角 4px */
.panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.panel--flush {
  background: transparent;
  border: 0;
  border-radius: 0;
}

.panel__head {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-3) var(--vt-space-4);
  border-bottom: 1px solid var(--vt-divider);
}

.panel__title {
  margin: 0;
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

.panel__actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
}

.panel__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.panel__body--padded {
  padding: var(--vt-space-4);
}
</style>
