<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NModal } from 'naive-ui'
import type { UnindexedClothingVar } from '@vamtidy/contracts'

/**
 * 「扫描到未索引的服饰 VAR」弹窗（对齐原版索引提示）。
 *
 * 列出含服饰但尚未建立索引（或索引过期）的 VAR，默认全选；
 * 「跳过」关闭不索引，「开始索引」把勾选交给父级逐包解析写索引。
 */

const props = defineProps<{
  show: boolean
  vars: UnindexedClothingVar[]
  indexing?: boolean
  done?: number
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'skip'): void
  (e: 'start', paths: string[]): void
}>()

const { t } = useI18n()
const checked = ref<Set<string>>(new Set())

watch(
  () => props.show,
  (show) => {
    if (show) checked.value = new Set(props.vars.map((v) => v.varPath))
  },
  { immediate: true }
)

const selectedPaths = computed(() => props.vars.filter((v) => checked.value.has(v.varPath)).map((v) => v.varPath))

function toggle(path: string, value: boolean): void {
  const next = new Set(checked.value)
  if (value) next.add(path)
  else next.delete(path)
  checked.value = next
}

function close(): void {
  emit('update:show', false)
}

function skip(): void {
  emit('skip')
  close()
}

function start(): void {
  emit('start', selectedPaths.value)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.clothing.indexModal.title')"
    style="width: 560px"
    :mask-closable="!indexing"
    :closable="!indexing"
    @update:show="close"
  >
    <p class="idx-modal__desc">{{ t('pages.clothing.indexModal.desc') }}</p>

    <div class="idx-modal__list">
      <label v-for="v in vars" :key="v.varPath" class="idx-modal__row">
        <NCheckbox
          :checked="checked.has(v.varPath)"
          :disabled="indexing"
          @update:checked="(val: boolean) => toggle(v.varPath, val)"
        />
        <span class="idx-modal__name" :title="v.varPath">{{ v.fileName }}</span>
      </label>
      <p v-if="vars.length === 0" class="idx-modal__empty">{{ t('pages.clothing.indexModal.empty') }}</p>
    </div>

    <template #footer>
      <div class="idx-modal__footer">
        <span v-if="indexing" class="idx-modal__progress vt-num">
          {{ t('pages.clothing.indexModal.progress', { done: done ?? 0, total: vars.length }) }}
        </span>
        <span v-else class="idx-modal__spacer" />
        <NButton size="small" :disabled="indexing" @click="skip">
          {{ t('pages.clothing.indexModal.skip') }}
        </NButton>
        <NButton
          type="primary"
          size="small"
          :loading="indexing"
          :disabled="selectedPaths.length === 0"
          @click="start"
        >
          {{ t('pages.clothing.indexModal.start') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.idx-modal__desc {
  margin: 0 0 var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  line-height: 1.6;
  color: var(--vt-text-secondary);
}

.idx-modal__list {
  display: flex;
  flex-direction: column;
  max-height: 280px;
  overflow: auto;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.idx-modal__row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 10px 14px;
  cursor: pointer;
  border-bottom: 1px solid var(--vt-divider);
}

.idx-modal__row:last-child {
  border-bottom: none;
}

.idx-modal__name {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.idx-modal__empty {
  margin: 0;
  padding: 14px;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}

.idx-modal__footer {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: flex-end;
}

.idx-modal__spacer {
  flex: 1;
}

.idx-modal__progress {
  flex: 1;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>