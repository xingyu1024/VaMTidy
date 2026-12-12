<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NIcon, NResult, useMessage } from 'naive-ui'
import { useRouter } from 'vue-router'
import { SHELL_ROUTE } from '@vamtidy/contracts'
import { useAppStore } from '../../stores/app'
import { useStartStore } from '../../stores/start'
import AppIcon from '../../components/common/AppIcon.vue'
import { api } from '../../api'
import { joinRoot } from '../../utils/path'

/**
 * 首次启动引导（原版 hello，两态）。
 *
 * 1. 未选路径：400 卡 + 品牌标 + 插图 +「欢迎！请设置游戏路径」+
 *    「选择路径」+「我还没有 VaM」（打开 VaM 文档）。
 * 2. 已选路径：`NResult` 成功态 +「设置完成」+ 路径；不是 VaM.exe 时
 *    `NAlert` 提示并只允许重新选择；「完成向导」写入库根、建常用文件夹、
 *    触发首次索引同步后进入 loading。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const startStore = useStartStore()
const message = useMessage()

const selectedRoot = ref('')
const vamExists = ref(false)
const checking = ref(false)
const finishing = ref(false)

const canFinish = computed(() => Boolean(selectedRoot.value) && vamExists.value)

async function pickRoot(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked) return
  selectedRoot.value = picked
  checking.value = true
  try {
    vamExists.value = Boolean(await api.fs.exists(joinRoot(picked, 'VaM.exe')))
  } catch {
    vamExists.value = false
  } finally {
    checking.value = false
  }
  if (!vamExists.value) message.warning(t('bootstrap.helloInvalid'))
}

async function openVamDocs(): Promise<void> {
  await api.system.openUrl('https://hub.virtamate.com/').catch(() => undefined)
}

async function finish(): Promise<void> {
  if (!canFinish.value || finishing.value) return
  finishing.value = true
  try {
    await appStore.addGameRoot(selectedRoot.value)
    await appStore.setActiveRoot(selectedRoot.value)
    await startStore.quickCreateCommonFolders(selectedRoot.value).catch(() => undefined)
    message.success(t('bootstrap.helloDone'))
    // 原版 `startInitialPackageSync()`：不 await，loading 页随后进业务页。
    void appStore.startLibrarySync()
    await router.replace(`/${SHELL_ROUTE.loading}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    finishing.value = false
  }
}
</script>

<template>
  <div class="hello">
    <!-- 原版 BackgroundColor：两个大模糊圆做主色氛围底 -->
    <div class="hello__glow hello__glow--a" aria-hidden="true"></div>
    <div class="hello__glow hello__glow--b" aria-hidden="true"></div>

    <div class="hello__card">
      <div class="hello__brand">
        <span class="hello__brand-mark">VT</span>
        <span class="hello__brand-text">VaMTidy</span>
      </div>

      <template v-if="!selectedRoot">
        <div class="hello__art" aria-hidden="true">
          <NIcon size="56"><AppIcon name="rocket" /></NIcon>
        </div>

        <h1 class="hello__title">{{ t('bootstrap.helloNoPathTitle') }}</h1>
        <p class="hello__hint">{{ t('bootstrap.helloNoPathHint') }}</p>

        <div class="hello__actions">
          <NButton type="primary" @click="pickRoot">
            <template #icon>
              <NIcon><AppIcon name="folder" /></NIcon>
            </template>
            {{ t('bootstrap.helloSelectPath') }}
          </NButton>
          <NButton secondary :title="t('bootstrap.helloNoVamTooltip')" @click="openVamDocs">
            {{ t('bootstrap.helloNoVam') }}
          </NButton>
        </div>
      </template>

      <template v-else>
        <NResult
          status="success"
          :title="t('bootstrap.helloSelectedTitle')"
          :description="selectedRoot"
          class="hello__result"
        />

        <NAlert v-if="!checking && !vamExists" type="error" :bordered="false" class="hello__alert">
          {{ t('bootstrap.helloInvalid') }}
        </NAlert>

        <div class="hello__actions">
          <NButton secondary @click="pickRoot">{{ t('bootstrap.helloReselect') }}</NButton>
          <NButton type="primary" :disabled="!canFinish" :loading="finishing" @click="finish">
            {{ t('bootstrap.helloFinish') }}
          </NButton>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.hello {
  position: relative;
  display: grid;
  place-items: center;
  height: 100vh;
  overflow: hidden;
  background: var(--vt-bg-base);
}

/* 原版背景光斑：250px 圆、blur 400px */
.hello__glow {
  position: absolute;
  width: 250px;
  height: 250px;
  pointer-events: none;
  border-radius: 100%;
  filter: blur(400px);
  opacity: 1;
}

.hello__glow--a {
  top: -100px;
  left: 0;
  background: var(--vt-primary);
}

.hello__glow--b {
  top: -100px;
  right: 0;
  background: var(--vt-info);
}

/* 居中卡片：原版 hello 卡片为白/深底 + 大内边距 */
.hello__card {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(400px, 92vw);
  padding: 40px 32px 32px;
  text-align: center;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-lg);
  box-shadow: var(--vt-shadow-lg);
}

.hello__brand {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-bottom: var(--vt-space-5);
}

.hello__brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  font-size: 11px;
  font-weight: 400;
  color: var(--vt-on-primary);
  background: var(--vt-primary);
  border-radius: var(--vt-radius-sm);
}

.hello__brand-text {
  font-size: var(--vt-font-size-xl);
  font-weight: 400;
  letter-spacing: 0.02em;
}

/* 插画占位：主色 13% 圆底 + 自绘图标（不复制原版美术） */
.hello__art {
  display: grid;
  place-items: center;
  width: 120px;
  height: 120px;
  margin-bottom: var(--vt-space-5);
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  border-radius: 50%;
}

.hello__title {
  margin: 0 0 var(--vt-space-2);
  font-size: 22px;
  font-weight: 650;
}

.hello__hint {
  margin: 0 0 var(--vt-space-5);
  font-size: var(--vt-font-size-lg);
  line-height: 1.6;
  color: var(--vt-text-secondary);
}

.hello__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  justify-content: center;
}

.hello__result {
  width: 100%;
  padding: 0;
  text-align: left;
}

.hello__alert {
  width: 100%;
  margin-bottom: var(--vt-space-3);
  text-align: left;
}
</style>
