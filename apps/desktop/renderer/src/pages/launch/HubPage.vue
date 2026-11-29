<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { NButton, NIcon } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { api } from '../../api'

/**
 * VaM Hub（内嵌 webview）。
 *
 * 视觉按 1.2.2 实测 hub-page 重做：头部条（16px 内边距 + 底边分隔）
 * 常驻，下方 webview 吃满剩余高度，不再用卡片包裹浏览器视图。
 */

const { t } = useI18n()

const HUB_URL = 'https://hub.virtamate.com/'

async function openInBrowser(): Promise<void> {
  await api.system.openUrl(HUB_URL)
}
</script>

<template>
  <section class="hub">
    <PageTitle :title="t('pages.hub.title')" :subtitle="t('pages.hub.subtitle')">
      <template #actions>
        <NButton size="small" type="primary" @click="openInBrowser">
          {{ t('pages.hub.openExternal') }}
        </NButton>
      </template>
    </PageTitle>

    <!-- 说明条：原版 member-gate-banner 同构（主色 12% → 3% 渐变 + 42% 边框） -->
    <div class="hub__note">
      <span class="hub__note-icon">
        <NIcon size="16"><AppIcon name="globe" /></NIcon>
      </span>
      <span class="hub__note-text">{{ t('pages.hub.note') }}</span>
    </div>

    <!-- 与 1.2.2 一致用 webview 承载 Hub；登录态在系统浏览器完成 -->
    <div class="hub__view">
      <webview :src="HUB_URL" class="hub__webview" />
    </div>
  </section>
</template>

<style scoped>
.hub {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  height: 100%;
  min-height: 0;
}

.hub__note {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
  padding: var(--vt-space-2) var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  background: linear-gradient(
    105deg,
    color-mix(in srgb, var(--vt-primary) 12%, transparent),
    color-mix(in srgb, var(--vt-primary) 3%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--vt-primary) 42%, transparent);
  border-radius: var(--vt-radius-sm);
}

.hub__note-icon {
  display: flex;
  flex: none;
  align-items: center;
  color: var(--vt-primary-text);
}

.hub__note-text {
  min-width: 0;
  line-height: 1.45;
}

/* webview 容器：吃满剩余高度、圆角 4px（原版 content-container） */
.hub__view {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.hub__webview {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
</style>
