<script setup lang="ts">
import { NModal } from 'naive-ui'
import PresetPage from '../../pages/resources/PresetPage.vue'

/**
 * 「从预设选择」弹窗（原版 Var 页 `SelectPresetModal`）。
 *
 * 原版实测：裸 `n-modal` + `.modal-content`（80vw 内容宽、24px 内边距、无圆角），
 * 内容就是预设页的工具栏 / 类型侧栏 / 卡片网格，标题换成 18px「选择预设」，
 * 右上为「取消 / 保存选择」。这里复用 `PresetPage` 的 `select` 模式，避免两套实现。
 */

defineProps<{ show: boolean }>()
const emit = defineEmits<{
  'update:show': [value: boolean]
  confirm: [paths: string[]]
}>()

/** 原版 `.modal-content`：80vw 是内容宽（content-box），外加 24px 内边距。 */
const modalStyle = {
  width: '80vw',
  padding: '24px',
  boxSizing: 'content-box',
  borderRadius: '0',
  background: 'var(--vt-bg-card)'
} as const

function close(): void {
  emit('update:show', false)
}

function onConfirm(paths: string[]): void {
  emit('confirm', paths)
  close()
}
</script>

<template>
  <NModal
    :show="show"
    class="preset-select-modal"
    :style="modalStyle"
    @update:show="emit('update:show', $event)"
  >
    <PresetPage mode="select" @cancel="close" @confirm="onConfirm" />
  </NModal>
</template>
