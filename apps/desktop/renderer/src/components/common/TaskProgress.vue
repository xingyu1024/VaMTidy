<script setup lang="ts">
import { NButton, NProgress } from 'naive-ui'

/**
 * 长任务进度：已处理/总数 + 当前项 + 停止按钮。
 *
 * 原版长任务只有一个转圈，用户不知道还要多久、能否中断（O-4）。
 * 这个组件把「进度、当前在做什么、能不能停」三件事固定下来。
 */
withDefaults(
  defineProps<{
    /** 0–100，未知进度时传 null 走不确定态 */
    percent: number | null
    /** 已处理数 */
    done?: number
    /** 总数 */
    total?: number
    /** 当前正在处理的对象（文件包名等） */
    current?: string
    /** 阶段说明 */
    label?: string
    /** 是否显示停止按钮 */
    stoppable?: boolean
    /** 停止按钮文案 */
    stopText?: string
  }>(),
  { stoppable: true, stopText: '停止' }
)

defineEmits<{ stop: [] }>()
</script>

<template>
  <div class="task-progress">
    <div class="task-progress__head">
      <span class="task-progress__label">{{ label }}</span>
      <span
        v-if="typeof done === 'number' && typeof total === 'number'"
        class="task-progress__count"
      >
        {{ done }} / {{ total }}
      </span>
    </div>

    <NProgress
      type="line"
      :percentage="percent ?? 0"
      :show-indicator="false"
      :status="percent === null ? 'default' : 'success'"
      :processing="percent === null"
    />

    <div class="task-progress__foot">
      <span class="task-progress__current">{{ current }}</span>
      <NButton v-if="stoppable" size="tiny" secondary @click="$emit('stop')">{{
        stopText
      }}</NButton>
    </div>
  </div>
</template>

<style scoped>
.task-progress {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  padding: var(--vt-space-3);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-md);
}

.task-progress__head,
.task-progress__foot {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  font-size: var(--vt-font-size-sm);
}

.task-progress__label {
  color: var(--vt-text-secondary);
}

.task-progress__count {
  font-variant-numeric: tabular-nums;
  color: var(--vt-text-tertiary);
}

.task-progress__current {
  overflow: hidden;
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
