<script setup lang="ts">
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAppStore } from '../../stores/app'
import { SHELL_ROUTE } from '@vamtidy/contracts'

const router = useRouter()
const appStore = useAppStore()
const { t } = useI18n()

/**
 * 启动流程（对应 1.2.2 的 shell 路由/bootstrap 阶段）：
 *   1. store.hydrate() 读取配置；
 *   2. 无库根 → /hello 引导选择目录；
 *   3. 有库根 → 直接进入默认业务页。
 *
 * 原版还会跑版本校验与安全检查分支（/bootstrap-update、/bootstrap-security）；
 * 本仓这两步恒通过，路由保留以对齐 UI 结构。
 */
onMounted(async () => {
  if (!appStore.ready) {
    await new Promise<void>((resolve) => {
      const timer = window.setInterval(() => {
        if (appStore.ready) {
          window.clearInterval(timer)
          resolve()
        }
      }, 50)
    })
  }

  if (appStore.gameRoots.length === 0) {
    await router.replace(`/${SHELL_ROUTE.hello}`)
  } else {
    await router.replace(appStore.defaultPathFor('launch'))
  }
})
</script>

<template>
  <div class="loading">
    <div class="loading__brand">
      <span class="loading__brand-mark">VT</span>
    </div>
    <div class="loading__spinner" />
    <p class="loading__text">{{ t('app.loading') }}</p>
  </div>
</template>

<style scoped>
.loading {
  display: grid;
  place-content: center;
  gap: var(--vt-space-4);
  height: 100vh;
  text-align: center;
  background: var(--vt-bg-base);
}

.loading__brand {
  display: flex;
  justify-content: center;
}

.loading__brand-mark {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  font-size: 13px;
  font-weight: 400;
  color: var(--vt-text-inverse);
  background: var(--vt-primary);
  border-radius: var(--vt-radius-sm);
}

.loading__spinner {
  width: 24px;
  height: 24px;
  margin: 0 auto;
  border: 2px solid var(--vt-border-strong);
  border-top-color: var(--vt-primary);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.loading__text {
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}
</style>
