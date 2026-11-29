<script setup lang="ts">
import { NSkeleton } from 'naive-ui'

/**
 * 骨架屏：对齐 vambox 1.2.2 实测的加载占位体系
 * （tabs 34px / panel 48px 头部 / 卡片 150px 缩略图 / 表格行）。
 *
 * 原版用骨架屏而非转圈，页面首屏不闪烁、布局不跳动。
 */
withDefaults(
  defineProps<{
    /** 骨架形态 */
    variant?: 'tabs' | 'panel' | 'grid' | 'rows' | 'card'
    /** grid/rows 的重复数量 */
    count?: number
  }>(),
  { variant: 'rows', count: 6 }
)
</script>

<template>
  <!-- 标签条骨架：高 34px，活动项下方 2px 主色条 -->
  <div v-if="variant === 'tabs'" class="vt-skeleton vt-skeleton--tabs">
    <div
      v-for="i in 3"
      :key="i"
      class="vt-skeleton__tab"
      :class="{ 'vt-skeleton__tab--active': i === 1 }"
    >
      <NSkeleton text style="width: 64px" />
    </div>
  </div>

  <!-- 面板骨架：48px 头部 + 内容区 -->
  <div v-else-if="variant === 'panel'" class="vt-skeleton vt-skeleton--panel">
    <div class="vt-skeleton__panel-head">
      <NSkeleton text style="width: 120px" />
      <NSkeleton text style="width: 56px" />
    </div>
    <div class="vt-skeleton__panel-body">
      <NSkeleton text :repeat="3" />
    </div>
  </div>

  <!-- 卡片网格骨架：130px 缩略图 + 两行文字 -->
  <div v-else-if="variant === 'grid'" class="vt-skeleton vt-skeleton--grid">
    <div v-for="i in count" :key="i" class="vt-skeleton__grid-card">
      <NSkeleton height="150px" :sharp="false" />
      <div class="vt-skeleton__grid-meta">
        <NSkeleton text style="width: 70%" />
        <NSkeleton text style="width: 45%" />
      </div>
    </div>
  </div>

  <!-- 表格行骨架 -->
  <div v-else-if="variant === 'rows'" class="vt-skeleton vt-skeleton--rows">
    <div v-for="i in count" :key="i" class="vt-skeleton__row">
      <NSkeleton text style="width: 100%" />
    </div>
  </div>

  <!-- 单卡片骨架 -->
  <div v-else class="vt-skeleton vt-skeleton--card">
    <NSkeleton height="140px" :sharp="false" />
  </div>
</template>

<style scoped>
.vt-skeleton {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  width: 100%;
}

/* tabs：与原版 tabs-skeleton 同高，活动项 2px 下划线 */
.vt-skeleton--tabs {
  flex-direction: row;
  gap: var(--vt-space-6);
  align-items: flex-end;
  height: 34px;
  border-bottom: 1px solid var(--vt-divider);
}

.vt-skeleton__tab {
  position: relative;
  display: flex;
  align-items: flex-start;
  height: 34px;
  padding: 8px 0;
}

.vt-skeleton__tab--active::after {
  position: absolute;
  right: 0;
  bottom: -1px;
  left: 0;
  height: 2px;
  border-radius: var(--vt-radius-xs);
  background: var(--vt-primary);
  opacity: 0.35;
  content: '';
}

/* panel：48px 头部 + 内边距 12px 的内容 */
.vt-skeleton--panel {
  overflow: hidden;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.vt-skeleton__panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  box-sizing: border-box;
  min-height: 48px;
  padding: var(--vt-space-2) var(--vt-space-3);
  border-bottom: 1px solid var(--vt-divider);
}

.vt-skeleton__panel-body {
  padding: var(--vt-space-3);
}

/* grid：原版 clothing-grid 规格 auto-fit minmax(130px,1fr)、gap 12px */
.vt-skeleton--grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: var(--vt-space-3);
}

.vt-skeleton__grid-card {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  overflow: hidden;
  border-radius: var(--vt-radius-lg);
}

.vt-skeleton__grid-meta {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  padding: 0 var(--vt-space-2) var(--vt-space-2);
}

.vt-skeleton--rows {
  gap: var(--vt-space-2);
}

.vt-skeleton__row {
  padding: var(--vt-space-2) var(--vt-space-3);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}
</style>
