<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { NButton, NIcon } from 'naive-ui'
import AppIcon from '../../components/common/AppIcon.vue'
import { api } from '../../api'

/**
 * VaM Hub（内嵌 webview）。
 *
 * 版面按 1.2.2 实测 hub-page 重做（2026-11-30）：
 * - `hub-header` 66px（上下 16px 内边距 + 34px 按钮行），**左侧两个次要按钮**
 *   「刷新」「在浏览器中打开」，没有标题与说明文字；
 * - 下方 `webview` 直接铺满剩余区域，不套卡片边框（原版 content-container
 *   1024×630 无背景无圆角）。
 *
 * h1 仍保留给 E2E / 无障碍（视觉隐藏），因为原版这个页面没有可见标题。
 */

const { t } = useI18n()

const HUB_URL = 'https://hub.virtamate.com/'

async function openInBrowser(): Promise<void> {
  await api.system.openUrl(HUB_URL)
}

/** 刷新 = 重新挂载 webview（改 key 触发重建，等价原版 reload）。 */
function reload(): void {
  const view = document.querySelector('.hub__webview') as
    (HTMLElement & { reload?: () => void }) | null
  if (view && typeof view.reload === 'function') view.reload()
}
</script>

<template>
  <section class="hub">
    <header class="hub__toolbar">
      <!-- 原版无可见标题；保留 h1 语义给 E2E / 读屏 -->
      <h1 class="hub__title">{{ t('pages.hub.title') }}</h1>
      <NButton size="medium" secondary @click="reload">
        <template #icon
          ><NIcon :size="16"><AppIcon name="refresh" /></NIcon
        ></template>
        {{ t('common.refresh') }}
      </NButton>
      <NButton size="medium" secondary @click="openInBrowser">
        <template #icon
          ><NIcon :size="16"><AppIcon name="globe" /></NIcon
        ></template>
        {{ t('pages.hub.openExternal') }}
      </NButton>
    </header>

    <div class="hub__view">
      <webview :src="HUB_URL" class="hub__webview" />
    </div>
  </section>
</template>

<style scoped>
.hub {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  /* 原版整页无 24px 内边距：头部与 webview 都通栏 */
  margin: calc(-1 * var(--vt-page-padding));
}

/* 原版 hub-header：66px 高、16px 内边距、按钮行左对齐（无标题、无分隔线） */
.hub__toolbar {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  height: 66px;
  padding: 16px;
}

.hub__title {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* webview 容器：铺满剩余高度，无边框无圆角（原版 content-container） */
.hub__view {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.hub__webview {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
</style>
