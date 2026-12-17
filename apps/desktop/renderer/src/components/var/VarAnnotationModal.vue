<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NInput, NModal, NRate, NTag, useMessage } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import { loadTagDefinitions, loadVarAnnotation, saveVarAnnotation } from '../../db/repositories'

/**
 * VAR 标注详情弹窗（原版 `VarAnnotationModal`）。
 *
 * 从 VAR 详情抽屉「合集标注」卡的「编辑」进入：评分（1–5 星，落
 * `varAnnotationTable.rating`，统计页按 10 分制分档）、标签（登记到
 * `tagDefinitionTable`，统计页标签排行读取）与描述（最多 500 字）。
 */
const props = defineProps<{
  show: boolean
  filename: string
  packageName?: string
  thumbnail?: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  saved: []
}>()

const { t } = useI18n()
const message = useMessage()

const loading = ref(false)
const saving = ref(false)
const rating = ref<number | undefined>(undefined)
const tags = ref<string[]>([])
const description = ref('')
const tagInput = ref('')
const knownTags = ref<string[]>([])

const suggestions = computed(() => {
  const selected = new Set(tags.value.map((tag) => tag.toLowerCase()))
  return knownTags.value.filter((name) => !selected.has(name.toLowerCase()))
})

watch(
  () => [props.show, props.filename] as const,
  ([show, filename]) => {
    if (!show || !filename) return
    void load(filename)
  },
  { immediate: true }
)

async function load(filename: string): Promise<void> {
  loading.value = true
  try {
    const [annotation, definitions] = await Promise.all([
      loadVarAnnotation(filename),
      loadTagDefinitions().catch(() => [])
    ])
    if (props.filename !== filename) return
    rating.value = annotation.rating > 0 ? annotation.rating : undefined
    tags.value = [...annotation.tags]
    description.value = annotation.description
    tagInput.value = ''
    knownTags.value = definitions.map((item) => item.name)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (props.filename === filename) loading.value = false
  }
}

function addTagName(raw: string): void {
  const name = raw.trim()
  if (!name) return
  if (tags.value.some((tag) => tag.toLowerCase() === name.toLowerCase())) return
  tags.value = [...tags.value, name]
}

function commitTagInput(): void {
  addTagName(tagInput.value)
  tagInput.value = ''
}

function removeTag(name: string): void {
  tags.value = tags.value.filter((tag) => tag !== name)
}

async function save(): Promise<void> {
  if (!props.filename || saving.value) return
  if (tagInput.value.trim()) commitTagInput()
  saving.value = true
  try {
    const saved = await saveVarAnnotation(props.filename, {
      rating: rating.value ?? 0,
      tags: tags.value,
      description: description.value
    })
    rating.value = saved.rating > 0 ? saved.rating : undefined
    tags.value = [...saved.tags]
    description.value = saved.description
    message.success(t('pages.varfile.annotationSaved'))
    emit('saved')
    emit('update:show', false)
  } catch (error) {
    message.error(
      `${t('pages.varfile.annotationSaveFailed')}：${
        error instanceof Error ? error.message : String(error)
      }`
    )
  } finally {
    saving.value = false
  }
}

function close(): void {
  emit('update:show', false)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.varfile.annotationTitle')"
    style="width: min(92vw, 640px)"
    :mask-closable="true"
    @update:show="emit('update:show', $event)"
  >
    <div class="var-annotation">
      <div class="var-annotation__head">
        <span class="var-annotation__thumb">
          <img v-if="thumbnail" :src="thumbnail" :alt="packageName ?? filename" />
          <NIcon v-else :size="28"><AppIcon name="cube" /></NIcon>
        </span>
        <span class="var-annotation__name" :title="filename">{{
          filename.replace(/\.var$/i, '')
        }}</span>
      </div>

      <div class="var-annotation__field">
        <span class="var-annotation__label">{{ t('pages.varfile.annotationRating') }}</span>
        <div class="var-annotation__rating">
          <NRate v-model:value="rating" :count="5" clearable :disabled="loading" />
          <span class="var-annotation__rating-value">
            {{ rating ? `${rating} / 5` : '—' }}
          </span>
        </div>
      </div>

      <div class="var-annotation__field">
        <span class="var-annotation__label">{{ t('pages.varfile.annotationTags') }}</span>
        <div v-if="tags.length > 0" class="var-annotation__tags">
          <NTag
            v-for="tag in tags"
            :key="tag"
            closable
            round
            size="small"
            :title="t('pages.varfile.annotationRemoveTag')"
            @close="removeTag(tag)"
          >
            {{ tag }}
          </NTag>
        </div>
        <p v-else class="var-annotation__hint">
          {{ t('pages.varfile.annotationEmptyHint') }}
        </p>
        <div class="var-annotation__tag-row">
          <NInput
            v-model:value="tagInput"
            :placeholder="t('pages.varfile.annotationTagPlaceholder')"
            :maxlength="24"
            clearable
            @keydown.enter.prevent="commitTagInput"
          />
          <NButton secondary :disabled="!tagInput.trim()" @click="commitTagInput">
            {{ t('pages.varfile.annotationAddTag') }}
          </NButton>
        </div>
        <div v-if="suggestions.length > 0" class="var-annotation__suggestions">
          <span class="var-annotation__sublabel">
            {{ t('pages.varfile.annotationQuickTags') }}
          </span>
          <NTag
            v-for="tag in suggestions"
            :key="tag"
            size="small"
            round
            :bordered="false"
            class="var-annotation__suggestion"
            @click="addTagName(tag)"
          >
            + {{ tag }}
          </NTag>
        </div>
      </div>

      <div class="var-annotation__field">
        <span class="var-annotation__label">{{ t('pages.varfile.annotationDescription') }}</span>
        <NInput
          v-model:value="description"
          type="textarea"
          :maxlength="500"
          show-count
          :autosize="{ minRows: 4, maxRows: 10 }"
          :placeholder="t('pages.varfile.annotationDescriptionPlaceholder')"
        />
      </div>
    </div>

    <template #footer>
      <div class="var-annotation__footer">
        <NButton secondary :disabled="saving" @click="close">{{ t('common.cancel') }}</NButton>
        <NButton type="primary" :loading="saving" :disabled="loading" @click="save">
          {{ t('common.save') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.var-annotation {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
}

.var-annotation__head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.var-annotation__thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 56px;
  height: 56px;
  overflow: hidden;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.var-annotation__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.var-annotation__name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-annotation__field {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.var-annotation__label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.var-annotation__rating {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.var-annotation__rating-value {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.var-annotation__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
}

.var-annotation__tag-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.var-annotation__suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
}

.var-annotation__sublabel,
.var-annotation__hint {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.var-annotation__suggestion {
  cursor: pointer;
}

.var-annotation__footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}
</style>
