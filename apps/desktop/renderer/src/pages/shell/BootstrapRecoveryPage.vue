<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { NButton } from 'naive-ui'
import { useRouter } from 'vue-router'
import BootstrapShell from '../../components/common/BootstrapShell.vue'
import { useAppStore } from '../../stores/app'

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()

function continueToApp(): void {
  void router.replace(appStore.defaultPathFor('launch'))
}
</script>

<template>
  <BootstrapShell
    :title="t('bootstrap.recoveryTitle')"
    :hint="t('bootstrap.recoveryHint')"
    tone="warning"
    icon="refresh"
  >
    <div class="recovery-code">
      <code>index-cache: stale</code>
    </div>
    <template #actions>
      <NButton type="primary" @click="continueToApp">{{ t('bootstrap.continueAnyway') }}</NButton>
    </template>
  </BootstrapShell>
</template>

<style scoped>
/* 诊断码：等宽、凹陷底、圆角 4px（原版 darkModalBackground 同构） */
.recovery-code {
  margin-bottom: var(--vt-space-2);
  padding: var(--vt-space-2) var(--vt-space-3);
  overflow: auto;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  background: var(--vt-bg-sunken);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}
</style>
