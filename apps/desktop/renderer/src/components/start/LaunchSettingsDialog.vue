<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NForm, NFormItem, NModal, NSelect, useMessage } from 'naive-ui'
import type { DirDetailEntry, LaunchPreference } from '@vamtidy/contracts'
import { useStartStore } from '../../stores/start'

const props = defineProps<{ show: boolean; availableFiles: DirDetailEntry[]; targetPath: string }>()
const emit = defineEmits<{ 'update:show': [value: boolean]; saved: [] }>()
const { t } = useI18n()
const startStore = useStartStore()
const message = useMessage()
const mode = ref<LaunchPreference['mode']>('auto')
const customPath = ref('')
const saving = ref(false)

watch(
  () => props.show,
  (show) => {
    if (!show) return
    const preference = startStore.currentLaunchPreference
    mode.value = preference.mode
    customPath.value = preference.customPath || props.targetPath
  }
)

async function save(): Promise<void> {
  if (mode.value === 'custom' && !customPath.value) {
    message.warning(t('pages.start.launchSettings.fileRequired'))
    return
  }
  saving.value = true
  try {
    await startStore.setLaunchPreference({ mode: mode.value, customPath: customPath.value })
    emit('saved')
    emit('update:show', false)
    message.success(t('pages.start.launchSettings.saved'))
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
    :title="t('pages.start.launchSettings.label')"
    class="launch-settings"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top">
      <NFormItem :label="t('pages.start.launchSettings.mode')">
        <NSelect
          v-model:value="mode"
          :options="[
            { label: t('pages.start.launchSettings.auto'), value: 'auto' },
            { label: t('pages.start.launchSettings.custom'), value: 'custom' }
          ]"
        />
      </NFormItem>
      <NFormItem
        v-if="mode === 'custom'"
        :label="t('pages.start.launchSettings.customPath')"
        :validation-status="customPath ? undefined : 'error'"
      >
        <NSelect
          v-model:value="customPath"
          filterable
          tag
          :placeholder="t('pages.start.launchSettings.customPlaceholder')"
          :options="availableFiles.map((file) => ({ label: file.name, value: file.path }))"
        />
      </NFormItem>
      <div class="launch-settings__preview">
        <span>{{ t('pages.start.launchSettings.preview') }}</span>
        <strong>{{
          mode === 'auto' ? targetPath : customPath || t('pages.start.launchMissing')
        }}</strong>
      </div>
    </NForm>
    <template #footer>
      <div class="launch-settings__footer">
        <NButton @click="emit('update:show', false)">{{ t('common.cancel') }}</NButton>
        <NButton type="primary" :loading="saving" @click="save">{{ t('common.save') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.launch-settings {
  width: min(560px, calc(100vw - 48px));
}

.launch-settings__preview {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: var(--vt-space-4);
  padding: var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-base);
  border-radius: var(--vt-radius-sm);
}

.launch-settings__preview strong {
  overflow-wrap: anywhere;
  color: var(--vt-text-secondary);
}

.launch-settings__footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}
</style>
