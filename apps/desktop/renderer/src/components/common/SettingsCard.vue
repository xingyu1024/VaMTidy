<script setup lang="ts">
/**
 * 设置类卡片：对齐 vambox 1.2.2 的卡片体系
 * （卡片底、圆角 4px、头部 13px/600、内边距 16px、行间 1px 分隔）。
 *
 * 用于「设置 / 主题 / 关于 / 更新」这类表单页，替代 Naive NCard 的
 * bordered 外观（那套更像后台表格），保持与资源页同一套视觉语言。
 */
withDefaults(
  defineProps<{
    /** 卡片标题（可空） */
    title?: string
    /** 标题下方的说明 */
    hint?: string
  }>(),
  {}
)
</script>

<template>
  <section class="settings-card">
    <header v-if="title || $slots.actions" class="settings-card__head">
      <div class="settings-card__title-group">
        <h3 v-if="title" class="settings-card__title">{{ title }}</h3>
        <p v-if="hint" class="settings-card__hint">{{ hint }}</p>
      </div>
      <div v-if="$slots.actions" class="settings-card__actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="settings-card__body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.settings-card {
  overflow: hidden;
  background: var(--vt-bg-card);
  /* 原版 n-card 实测带 1px 边框 rgb(239,239,245)（深色为 divider 色）。
   * 之前只有底色没有边框，和原版比显得「平」。 */
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.settings-card__head {
  display: flex;
  gap: var(--vt-space-4);
  align-items: flex-start;
  justify-content: space-between;
  /* 原版 n-card 标题在内容流内（无分隔线、无独立标题条） */
  padding: var(--vt-space-3) var(--vt-space-4) 0;
}

.settings-card__title-group {
  min-width: 0;
}

.settings-card__title {
  margin: 0;
  /* 原版 default-font-bold fontsize-18 */
  font-size: 18px;
  font-weight: 700;
  line-height: 1.6;
  color: var(--vt-text-primary);
}

.settings-card__hint {
  margin: var(--vt-space-1) 0 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.settings-card__actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
}

.settings-card__body {
  padding: var(--vt-space-4);
}
</style>
