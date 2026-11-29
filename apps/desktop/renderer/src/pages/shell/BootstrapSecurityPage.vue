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
    :title="t('bootstrap.securityTitle')"
    :hint="t('bootstrap.securityHint')"
    tone="error"
    icon="symlink"
  >
    <template #actions>
      <NButton type="primary" @click="continueToApp">{{ t('bootstrap.continueAnyway') }}</NButton>
    </template>
  </BootstrapShell>
</template>
