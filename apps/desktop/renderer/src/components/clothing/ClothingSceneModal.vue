<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NModal, NTag } from 'naive-ui'
import type { SceneClothingRef } from '@vamtidy/contracts'
import { api } from '../../api'

/**
 * 场景引用检查（A7 第 4 项）。
 *
 * 选一个场景/服装预设 JSON → 主进程抽 `geometry` storables 里的服饰引用 →
 * 按 `internalId` 与库内衣饰索引比对。包路径只展示，不参与匹配：
 * 包升级后路径会变，internalId 才是身份。
 */

interface SceneMatchResult {
  matched: SceneClothingRef[]
  missing: SceneClothingRef[]
  disabled: SceneClothingRef[]
}

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>()

const { t } = useI18n()
const scenePath = ref('')
const scanning = ref(false)
const error = ref('')
const result = ref<SceneMatchResult | null>(null)

const fileName = computed(() => scenePath.value.replace(/\\/g, '/').split('/').pop() ?? '')

const totalRefs = computed(() =>
  result.value
    ? result.value.matched.length + result.value.missing.length + result.value.disabled.length
    : 0
)

const groups = computed(() => {
  if (!result.value) return []
  return [
    { key: 'matched', label: t('pages.clothing.sceneModal.matched'), items: result.value.matched },
    { key: 'missing', label: t('pages.clothing.sceneModal.missing'), items: result.value.missing },
    {
      key: 'disabled',
      label: t('pages.clothing.sceneModal.disabled'),
      items: result.value.disabled
    }
  ].filter((group) => group.items.length > 0)
})

function close(): void {
  emit('update:show', false)
}

async function pickScene(): Promise<void> {
  const picked = await api.path.selectFile([{ name: 'VaM Scene', extensions: ['json'] }])
  if (!picked) return
  scenePath.value = picked
  scanning.value = true
  error.value = ''
  result.value = null
  try {
    const refs = await api.clothing.scanForeignScene(picked)
    result.value =
      refs.length === 0
        ? { matched: [], missing: [], disabled: [] }
        : await api.clothing.matchForeignScene(refs)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    scanning.value = false
  }
}
</script>

<template>
  <NModal
    :show="props.show"
    preset="card"
    :title="t('pages.clothing.sceneModal.title')"
    style="width: 720px"
    @update:show="close"
  >
    <p class="scene-modal__desc">{{ t('pages.clothing.sceneModal.desc') }}</p>

    <div class="scene-modal__picker">
      <NButton type="primary" size="small" :loading="scanning" @click="pickScene">
        {{
          scenePath ? t('pages.clothing.sceneModal.change') : t('pages.clothing.sceneModal.pick')
        }}
      </NButton>
      <span v-if="scenePath" class="scene-modal__file" :title="scenePath">
        {{ t('pages.clothing.sceneModal.file') }}：{{ fileName }}
      </span>
    </div>

    <NAlert v-if="error" type="error" :bordered="false" class="scene-modal__error">
      {{ t('pages.clothing.sceneModal.error', { message: error }) }}
    </NAlert>

    <template v-if="result">
      <div class="scene-modal__summary">
        <NTag type="success" :bordered="false">
          {{ t('pages.clothing.sceneModal.matched') }} {{ result.matched.length }}
        </NTag>
        <NTag :type="result.missing.length > 0 ? 'warning' : 'default'" :bordered="false">
          {{ t('pages.clothing.sceneModal.missing') }} {{ result.missing.length }}
        </NTag>
        <NTag :bordered="false">
          {{ t('pages.clothing.sceneModal.disabled') }} {{ result.disabled.length }}
        </NTag>
      </div>

      <p v-if="totalRefs === 0" class="scene-modal__empty">
        {{ t('pages.clothing.sceneModal.emptyRefs') }}
      </p>

      <div v-else class="scene-modal__groups">
        <section
          v-for="group in groups"
          :key="group.key"
          class="scene-modal__group"
          :class="`scene-modal__group--${group.key}`"
        >
          <h3 class="scene-modal__group-title">
            {{ group.label }}
            <span class="scene-modal__count vt-num">{{ group.items.length }}</span>
          </h3>
          <ul class="scene-modal__list">
            <li
              v-for="ref in group.items"
              :key="`${group.key}:${ref.internalId}`"
              class="scene-modal__row"
            >
              <span class="scene-modal__id">{{ ref.internalId }}</span>
              <span class="scene-modal__path" :title="ref.packagePath">
                {{ ref.packagePath || '—' }}
              </span>
            </li>
          </ul>
        </section>
      </div>

      <p class="scene-modal__hint">{{ t('pages.clothing.sceneModal.hint') }}</p>
    </template>

    <template #footer>
      <div class="scene-modal__footer">
        <NButton size="small" @click="close">{{ t('pages.clothing.sceneModal.close') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.scene-modal__desc {
  margin: 0 0 var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  line-height: 1.6;
  color: var(--vt-text-secondary);
}

.scene-modal__picker {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.scene-modal__file {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scene-modal__error {
  margin-top: var(--vt-space-3);
}

.scene-modal__summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  margin-top: var(--vt-space-4);
}

.scene-modal__empty {
  margin: var(--vt-space-3) 0 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}

.scene-modal__groups {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  max-height: 360px;
  margin-top: var(--vt-space-3);
  overflow: auto;
}

.scene-modal__group {
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.scene-modal__group-title {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin: 0;
  padding: 9px 12px;
  font-size: var(--vt-font-size-md);
  font-weight: 400;
  border-bottom: 1px solid var(--vt-divider);
}

.scene-modal__group--matched .scene-modal__group-title {
  color: var(--vt-success);
}

.scene-modal__group--missing .scene-modal__group-title {
  color: var(--vt-warning);
}

.scene-modal__count {
  color: var(--vt-text-tertiary);
}

.scene-modal__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.scene-modal__row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: baseline;
  padding: 7px 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.scene-modal__row:last-child {
  border-bottom: none;
}

.scene-modal__id {
  flex: 1;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scene-modal__path {
  flex: 1;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scene-modal__hint {
  margin: var(--vt-space-3) 0 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.scene-modal__footer {
  display: flex;
  justify-content: flex-end;
}
</style>
