<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NPopover } from 'naive-ui'

/**
 * 缺失依赖提示（O-10）。
 *
 * 原版只显示「缺 N」这一个数字，用户必须点开预设或去下载页才能知道缺什么。
 * 这里在数字上挂浮层：列出前 5 个缺失包名 + 「查看全部」，后者把完整清单
 * 交给父级（PresetPage 打开清单弹窗）。
 *
 * 用 NPopover 而不是 `title`：缺失项是多行列表，原生 tooltip 无法排版，
 * 也不能放按钮。
 */
const props = withDefaults(
  defineProps<{
    /** 缺失包名（完整清单，最多 200 条） */
    missing: string[]
    /** 总数；清单被截断时比 `missing.length` 大 */
    total: number
    /** 浮层里直接展示的条数 */
    preview?: number
    /** 触发文案；缺省显示「缺 N」 */
    label?: string
  }>(),
  { preview: 5 }
)

const emit = defineEmits<{ 'view-all': [] }>()

const { t } = useI18n()

const shown = computed(() => props.missing.slice(0, props.preview))
const hasMore = computed(() => props.total > shown.value.length)
</script>

<template>
  <NPopover trigger="hover" placement="top-start" :delay="200" :duration="100" :show-arrow="false">
    <template #trigger>
      <span class="deps-missing" tabindex="0">
        {{ label ?? t('pages.preset.depsMissing', { n: total }) }}
      </span>
    </template>

    <div class="deps-missing__pop">
      <p class="deps-missing__head">{{ t('pages.preset.missingTitle', { n: total }) }}</p>
      <ul v-if="shown.length > 0" class="deps-missing__list">
        <li v-for="name in shown" :key="name" class="deps-missing__row">{{ name }}</li>
      </ul>
      <p v-else class="deps-missing__empty">{{ t('pages.preset.missingUnknown') }}</p>
      <div v-if="hasMore" class="deps-missing__foot">
        <span class="deps-missing__more">
          {{ t('pages.preset.missingMore', { n: total - shown.length }) }}
        </span>
        <NButton size="tiny" secondary @click="emit('view-all')">
          {{ t('pages.preset.missingViewAll') }}
        </NButton>
      </div>
    </div>
  </NPopover>
</template>

<style scoped>
.deps-missing {
  color: var(--vt-warning, #d48806);
  cursor: help;
  border-bottom: 1px dotted currentcolor;
}

.deps-missing__pop {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 320px;
}

.deps-missing__head {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  font-weight: 600;
  color: var(--vt-text-primary);
}

.deps-missing__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.deps-missing__row {
  overflow: hidden;
  font-family: var(--vt-font-mono, ui-monospace, monospace);
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.deps-missing__empty {
  margin: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.deps-missing__foot {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  margin-top: 4px;
}

.deps-missing__more {
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}
</style>
