<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NCheckbox,
  NInput,
  NModal,
  NSelect,
  NSpin,
  NTag,
  useMessage
} from 'naive-ui'
import {
  addFilenamesToCollections,
  loadCollections,
  saveCollections,
  type CollectionGroupView,
  type CollectionMembershipResult,
  type CollectionView
} from '../../db/repositories'

/**
 * 「加入合集」选择器（对齐 1.2.2 Var 文件页的批量加入合集）。
 *
 * 只负责选择目标合集，写入由 `addFilenamesToCollections` 统一处理；同一批
 * 文件名对同一合集重复加入是幂等的。已包含全部所选文件的合集会被禁用，
 * 避免用户确认后得到 0 条新增却以为操作失败。
 */

const props = defineProps<{
  show: boolean
  filenames: string[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  added: [result: CollectionMembershipResult]
}>()

const { t } = useI18n()
const message = useMessage()

const groups = ref<CollectionGroupView[]>([])
const collections = ref<CollectionView[]>([])
const selected = ref<Set<string>>(new Set())
const loading = ref(false)
const saving = ref(false)

const newName = ref('')
const newGroup = ref('')
const creating = ref(false)

const visibleGroups = computed(() =>
  groups.value.filter((group) => collections.value.some((item) => item.groupId === group.id))
)

const groupOptions = computed(() =>
  groups.value.map((group) => ({ label: group.name, value: group.id }))
)

function containsAll(collection: CollectionView): boolean {
  return (
    props.filenames.length > 0 &&
    props.filenames.every((filename) => collection.items.includes(filename))
  )
}

function toggle(collection: CollectionView): void {
  if (containsAll(collection)) return
  const next = new Set(selected.value)
  if (next.has(collection.id)) next.delete(collection.id)
  else next.add(collection.id)
  selected.value = next
}

function close(): void {
  emit('update:show', false)
}

async function ensureGroups(): Promise<void> {
  if (groups.value.length > 0) return
  groups.value = [
    { id: 'g-fav', name: t('pages.collection.builtinFav'), builtin: true },
    { id: 'g-ungrouped', name: t('pages.collection.builtinUngrouped'), builtin: true }
  ]
  await saveCollections(groups.value, collections.value)
}

async function load(): Promise<void> {
  loading.value = true
  selected.value = new Set()
  newName.value = ''
  try {
    const data = await loadCollections()
    groups.value = data.groups
    collections.value = data.collections
    await ensureGroups()
    newGroup.value =
      groups.value.find((group) => group.id === 'g-ungrouped')?.id ?? groups.value[0]?.id ?? ''
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
    collections.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => props.show,
  (show) => {
    if (show) void load()
  },
  { immediate: true }
)

async function createCollection(): Promise<void> {
  const name = newName.value.trim()
  if (!name || creating.value || loading.value) return
  const groupId = newGroup.value || groups.value[0]?.id || 'g-ungrouped'
  const collection: CollectionView = {
    id: `c-${Date.now()}`,
    name,
    groupId,
    items: [],
    updatedAt: Date.now()
  }
  creating.value = true
  try {
    collections.value.push(collection)
    await saveCollections(groups.value, collections.value)
    selected.value = new Set([...selected.value, collection.id])
    newName.value = ''
    message.success(t('pages.varfile.collectionPicker.created', { name }))
  } catch (error) {
    collections.value = collections.value.filter((item) => item.id !== collection.id)
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    creating.value = false
  }
}

async function confirm(): Promise<void> {
  if (saving.value) return
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.collectionPicker.chooseFirst'))
    return
  }
  saving.value = true
  try {
    const result = await addFilenamesToCollections([...selected.value], props.filenames)
    emit('added', result)
    close()
    if (result.added > 0) {
      message.success(t('pages.varfile.collectionPicker.added', { n: result.added }))
    } else {
      message.info(t('pages.varfile.collectionPicker.alreadyIn'))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.varfile.collectionPicker.title')"
    style="width: 560px"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <div class="collection-picker">
      <p class="collection-picker__hint">
        {{ t('pages.varfile.collectionPicker.hint', { n: filenames.length }) }}
      </p>

      <div v-if="loading" class="collection-picker__loading">
        <NSpin size="small" />
      </div>

      <div v-else-if="collections.length === 0" class="collection-picker__empty">
        {{ t('pages.varfile.collectionPicker.noCollections') }}
      </div>

      <div v-else class="collection-picker__list">
        <section v-for="group in visibleGroups" :key="group.id" class="collection-picker__group">
          <div class="collection-picker__group-title">{{ group.name }}</div>
          <label
            v-for="collection in collections.filter((item) => item.groupId === group.id)"
            :key="collection.id"
            class="collection-picker__row"
            :class="{ 'collection-picker__row--disabled': containsAll(collection) }"
          >
            <NCheckbox
              :checked="selected.has(collection.id)"
              :disabled="containsAll(collection)"
              :aria-label="collection.name"
              @update:checked="toggle(collection)"
            />
            <span class="collection-picker__name">{{ collection.name }}</span>
            <span class="collection-picker__count vt-num">
              {{ t('pages.varfile.collectionPicker.memberCount', { n: collection.items.length }) }}
            </span>
            <NTag v-if="containsAll(collection)" size="tiny" :bordered="false">
              {{ t('pages.varfile.collectionPicker.alreadyContains') }}
            </NTag>
          </label>
        </section>
      </div>

      <div class="collection-picker__create">
        <NInput
          v-model:value="newName"
          size="small"
          :placeholder="t('pages.collection.namePlaceholder')"
          @keyup.enter="createCollection"
        />
        <NSelect
          v-model:value="newGroup"
          size="small"
          class="collection-picker__group-select"
          :options="groupOptions"
          :placeholder="t('pages.varfile.collectionPicker.selectGroup')"
        />
        <NButton
          size="small"
          secondary
          :loading="creating"
          :disabled="!newName.trim() || loading"
          @click="createCollection"
        >
          {{ t('pages.collection.create') }}
        </NButton>
      </div>
    </div>

    <template #footer>
      <div class="collection-picker__footer">
        <NButton size="small" @click="close">{{ t('common.cancel') }}</NButton>
        <NButton
          type="primary"
          size="small"
          :loading="saving"
          :disabled="loading || selected.size === 0"
          @click="confirm"
        >
          {{ t('common.confirm') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.collection-picker {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.collection-picker__hint {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.collection-picker__loading,
.collection-picker__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 96px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.collection-picker__list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  max-height: 280px;
  overflow: auto;
}

.collection-picker__group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.collection-picker__group-title {
  padding: 4px 8px;
  font-size: var(--vt-font-size-2xs);
  font-weight: 700;
  color: var(--vt-text-tertiary);
}

.collection-picker__row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 6px 8px;
  cursor: pointer;
  border-radius: var(--vt-radius-sm);
}

.collection-picker__row:hover {
  background: var(--vt-bg-hover);
}

.collection-picker__row--disabled {
  cursor: default;
  opacity: 0.55;
}

.collection-picker__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-picker__count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.collection-picker__create {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding-top: var(--vt-space-2);
  border-top: 1px solid var(--vt-border);
}

.collection-picker__group-select {
  flex: none;
  width: 140px;
}

.collection-picker__footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}
</style>
