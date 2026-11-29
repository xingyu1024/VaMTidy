<script setup lang="ts">
import { NEmpty } from 'naive-ui'

/**
 * 空状态：图标 + 一句「为什么空」+ 一句「下一步做什么」+ 主按钮。
 *
 * 原版空态只有「暂无数据」，用户不知道下一步（O-8）。这里强制要求
 * `description` 说明原因、`hint` 给出动作，避免不加思考地堆「暂无数据」。
 */
withDefaults(
  defineProps<{
    /** 为什么是空的 */
    description: string
    /** 下一步可以做什么（可选） */
    hint?: string
    /** 动作按钮文案（配合 #action 插槽） */
    actionText?: string
    size?: 'small' | 'medium' | 'large'
  }>(),
  { size: 'medium' }
)

defineEmits<{ action: [] }>()
</script>

<template>
  <div class="empty-state">
    <NEmpty :description="description" :size="size">
      <template #extra>
        <div class="empty-state__extra">
          <p v-if="hint" class="empty-state__hint">{{ hint }}</p>
          <slot name="action" />
        </div>
      </template>
    </NEmpty>
  </div>
</template>

<style scoped>
.empty-state {
  display: grid;
  place-items: center;
  min-height: 240px;
  /* 原版空态容器：padding 40px 20px、居中 */
  padding: 40px 20px;
}

.empty-state__extra {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  align-items: center;
}

.empty-state__hint {
  max-width: 360px;
  margin: 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.6;
  color: var(--vt-text-tertiary);
  text-align: center;
}
</style>
