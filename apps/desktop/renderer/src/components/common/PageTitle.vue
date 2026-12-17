<script setup lang="ts">
defineProps<{
  title: string
  subtitle?: string
}>()
</script>

<template>
  <div class="page-title-row">
    <h1 class="page-title">
      <!-- 原版 PageTitle 结构：.title-text 在内、.title-color 绝对定位垫在文字下方 6px。
           这里保留 h1 语义（E2E 与无障碍都按 h1 找页面标题），外观由 CSS 控制。 -->
      <span class="page-title__text">{{ title }}</span>
      <span class="page-title__marker" aria-hidden="true"></span>
    </h1>
    <div v-if="$slots.actions" class="page-title__actions">
      <slot name="actions" />
    </div>
  </div>
  <p v-if="subtitle" class="page-title__sub">{{ subtitle }}</p>
</template>

<style scoped>
/* 标题行：标题在左、动作在右（原版多数页面如此：dataStatistics / preset / preset-scan） */
.page-title-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-4);
  row-gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
}

/* 原版实测：32px ExtraBold、line-height 1.6、inline-block 收缩到文字宽度 */
.page-title {
  position: relative;
  display: inline-block;
  flex: none;
  margin: 0;
}

.page-title__text {
  position: relative;
  z-index: 2;
  display: inline-block;
  font-family: var(--vt-font-family-bold);
  font-size: var(--vt-font-size-title);
  font-weight: 400;
  line-height: 1.6;
  letter-spacing: 0.01em;
  color: var(--vt-text-primary);
}

/* 原版 .title-color：bottom 6px、height 12px、圆角 12px、opacity .75、宽度跟随文字 */
.page-title__marker {
  position: absolute;
  bottom: 6px;
  left: 0;
  z-index: 1;
  width: 100%;
  height: 12px;
  background: var(--vt-primary);
  border-radius: 12px;
  opacity: 0.75;
}

.page-title__actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
}

.page-title__sub {
  margin: calc(-1 * var(--vt-space-2)) 0 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}
</style>
