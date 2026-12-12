<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NSelect, useMessage } from 'naive-ui'
import { useRouter } from 'vue-router'
import BootstrapShell from '../../components/common/BootstrapShell.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'

/**
 * 引导恢复页（原版 `Recovery`，520 卡）。
 *
 * 原版是服务端授权链失败后的恢复入口：切线路 → 重试（带尝试次数）→ 退出。
 * 本仓不连服务端，但保留同样的本地交互：线路来自 `netline.list`，
 * 重试走 `bootstrap.run`，成功后进业务页；失败按次数提示。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const message = useMessage()

const lines = ref<{ id: string; label: string; available: boolean }[]>([])
const lineId = ref('default')
const running = ref(false)
const attempts = ref(0)

const lineOptions = ref<{ label: string; value: string; disabled?: boolean }[]>([])

onMounted(async () => {
  try {
    const list = await api.access.netLines()
    lines.value = Array.isArray(list) ? list : []
    lineOptions.value = lines.value.map((line) => ({
      label: line.available ? line.label : `${line.label} (${t('common.unavailable')})`,
      value: line.id,
      disabled: !line.available
    }))
    if (lines.value[0]) lineId.value = lines.value[0].id
  } catch {
    lineOptions.value = [{ label: t('common.unknown'), value: 'default' }]
  }
})

async function retry(): Promise<void> {
  if (running.value) return
  running.value = true
  attempts.value += 1
  try {
    await api.access.setNetLine(lineId.value)
    const policy = await api.access.runBootstrap(lineId.value)
    if (policy) {
      message.success(t('bootstrap.recoveryRetrySuccess'))
      await router.replace(appStore.defaultPathFor('launch'))
    } else {
      message.error(t('bootstrap.recoveryRetryFailed', { n: attempts.value }))
    }
  } catch {
    message.error(t('bootstrap.recoveryRetryFailed', { n: attempts.value }))
  } finally {
    running.value = false
  }
}

function quit(): void {
  void api.app.quit()
}
</script>

<template>
  <BootstrapShell
    :title="t('bootstrap.recoveryTitle')"
    :hint="t('bootstrap.recoveryHint')"
    tone="warning"
    icon="refresh"
  >
    <div class="recovery-line">
      <span class="recovery-line__label">{{ t('bootstrap.recoverySelectLine') }}</span>
      <NSelect
        v-model:value="lineId"
        class="recovery-line__select"
        :options="lineOptions"
        :disabled="running"
      />
    </div>
    <template #actions>
      <NButton type="primary" :loading="running" @click="retry">
        {{ t('bootstrap.recoveryRetry') }}
      </NButton>
      <NButton secondary :disabled="running" @click="quit">
        {{ t('bootstrap.recoveryExit') }}
      </NButton>
    </template>
  </BootstrapShell>
</template>

<style scoped>
.recovery-line {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  margin-bottom: var(--vt-space-2);
}

.recovery-line__label {
  flex: none;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.recovery-line__select {
  width: 220px;
}
</style>
