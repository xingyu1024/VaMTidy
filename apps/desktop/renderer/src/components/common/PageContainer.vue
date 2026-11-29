<script setup lang="ts">
import PageTitle from './PageTitle.vue'

defineProps<{
  title: string
  subtitle?: string
}>()
</script>

<template>
  <section class="page">
    <PageTitle :title="title" :subtitle="subtitle">
      <template v-if="$slots.actions" #actions>
        <slot name="actions" />
      </template>
    </PageTitle>
    <div class="page__body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

/* 外壳内容区不再整体滚动（见 ShellLayout），所以这里自己滚：
 * 简单页面（表单、占位页）用 PageContainer 就能正常滚动。 */
.page__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
</style>
