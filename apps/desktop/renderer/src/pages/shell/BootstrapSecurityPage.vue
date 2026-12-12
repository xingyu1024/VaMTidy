<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { NButton } from 'naive-ui'
import BootstrapShell from '../../components/common/BootstrapShell.vue'
import { api } from '../../api'

/** 引导安全页（原版 `SecurityError`）：安全校验失败只允许关闭程序。 */
const { t } = useI18n()

function quit(): void {
  void api.app.quit()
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
      <NButton type="primary" @click="quit">{{ t('bootstrap.securityQuit') }}</NButton>
    </template>
  </BootstrapShell>
</template>
