<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, useMessage } from 'naive-ui'
import BootstrapShell from '../../components/common/BootstrapShell.vue'
import { api } from '../../api'
import type { ReleaseInfo } from '@vamtidy/contracts'

/**
 * 引导更新页（原版 `UpdateRequired`）：当前客户端不可用 → 关闭程序 / 去下载。
 *
 * 本仓没有服务端下发的最低版本，只在路由直达时展示；「去下载」拉取
 * 最新 release 并打开其页面（出站仍过白名单）。
 */

const { t } = useI18n()
const message = useMessage()
const opening = ref(false)

function quit(): void {
  void api.app.quit()
}

async function goDownload(): Promise<void> {
  if (opening.value) return
  opening.value = true
  try {
    const release = (await api.app.checkNewVersion()) as ReleaseInfo | null
    if (release?.url) await api.system.openUrl(release.url)
    else message.warning(t('pages.updates.noReleaseUrl'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    opening.value = false
  }
}
</script>

<template>
  <BootstrapShell
    :title="t('bootstrap.updateTitle')"
    :hint="t('bootstrap.updateHint')"
    tone="info"
    icon="info"
  >
    <template #actions>
      <NButton type="primary" @click="quit">{{ t('bootstrap.updateQuit') }}</NButton>
      <NButton secondary :loading="opening" @click="goDownload">
        {{ t('bootstrap.updateGoDownload') }}
      </NButton>
    </template>
  </BootstrapShell>
</template>
