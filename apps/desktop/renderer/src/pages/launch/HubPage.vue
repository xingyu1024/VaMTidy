<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NSpin } from 'naive-ui'
import AppIcon from '../../components/common/AppIcon.vue'
import { api } from '../../api'

/**
 * VaM Hub（内嵌 webview）。
 *
 * 版面按 1.2.2 实测重做（2026-12-13）：
 * - 整页铺满内容区（原版 `.hub-page` 是 `position:absolute; inset:0`），**不吃外壳
 *   24px 内边距**：1184×761 窗口下原版是 1024×681，`hub-header` 66 + 内容 615；
 * - `hub-header` 66px（padding 16 + 34px 按钮行），左侧两个次要按钮「刷新」
 *   「在浏览器中打开」，无标题无说明、无可见分隔线；
 * - `content-container` 剩余高度 flex:1、`position: relative`、无背景无圆角；
 *   首屏在其上叠一层 `NSpin` +「加载数据中...」，`did-stop-loading` 后撤掉，
 *   另有 15 秒兜底（原版 `setTimeout(…, 15e3)`）；
 * - webview 用**默认 display（flex/inline-flex）**铺满：Electron 的 `<webview>` 靠
 *   自身 display 布置内部 iframe，写 `display: block` 会让 guest 视口停在初始化时的
 *   1024×150，页面看起来又窄又扁。原版 CSS 只声明 width/height: 100%；
 * - 入口地址与分区同原版：`https://hub.virtamate.com/resources/?categorytype=free`，
 *   持久 `partition="persist:hub"`。
 *
 * h1 仍保留给 E2E / 无障碍（视觉隐藏），因为原版这个页面没有可见标题。
 */

const { t } = useI18n()

const HUB_URL = 'https://hub.virtamate.com/resources/?categorytype=free'

/** 首屏遮罩：加载完成或 15 秒后撤掉（原版行为）。 */
const loading = ref(true)
let loadingTimer: ReturnType<typeof setTimeout> | null = null
let reloadTimer: ReturnType<typeof setTimeout> | null = null

const viewRef = ref<(HTMLElement & { reload?: () => void }) | null>(null)

function stopLoading(): void {
  loading.value = false
  if (loadingTimer) {
    clearTimeout(loadingTimer)
    loadingTimer = null
  }
}

function armLoadingTimeout(): void {
  if (loadingTimer) clearTimeout(loadingTimer)
  loadingTimer = setTimeout(stopLoading, 15_000)
}

onMounted(() => {
  // 模板上的 did-stop-loading / dom-ready / did-fail-load 已负责撤遮罩；
  // 不再额外挂一套原生监听（重复回调）也不必延后 100ms。
  armLoadingTimeout()
})

onBeforeUnmount(() => {
  if (loadingTimer) clearTimeout(loadingTimer)
  loadingTimer = null
  if (reloadTimer) clearTimeout(reloadTimer)
  reloadTimer = null
})

async function openInBrowser(): Promise<void> {
  await api.system.openUrl(HUB_URL)
}

/**
 * 刷新 = 先走 webview 的 `reload()`；失败（尚未 attach 完成）时按原版做法清空
 * `src` 再在 100ms 后写回，强制重建 guest。
 */
function reload(): void {
  loading.value = true
  armLoadingTimeout()
  const view = viewRef.value
  if (!view) return
  try {
    if (typeof view.reload === 'function') {
      view.reload()
      return
    }
  } catch {
    // 落到下面的 src 重写
  }
  const src = HUB_URL
  view.setAttribute('src', '')
  if (reloadTimer) clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    if (viewRef.value) viewRef.value.setAttribute('src', src)
  }, 100)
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
      <div v-if="loading" class="hub__loading">
        <NSpin size="large" />
        <span class="hub__loading-text">{{ t('pages.hub.loading') }}</span>
      </div>
      <!-- 原版结构：webview 包在 position:absolute; inset:0 的 .webview-wrapper 里。 -->
      <div class="hub__frame" :class="{ 'hub__frame--hidden': loading }">
        <webview
          ref="viewRef"
          :src="HUB_URL"
          partition="persist:hub"
          class="hub__webview"
          @did-stop-loading="stopLoading"
          @dom-ready="stopLoading"
          @did-fail-load="stopLoading"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 原版 `.hub-page` 绝对定位铺满内容区（不吃 `.app-content` 的 24px 内边距）。
 * 这里用 StartPage 同款写法：负外边距 + 加回两倍内边距，等效 100% 铺满，
 * 且不依赖祖先是否 `position: relative`。 */
.hub {
  display: flex;
  flex-direction: column;
  width: calc(100% + 2 * var(--vt-page-padding));
  height: calc(100% + 2 * var(--vt-page-padding));
  margin: calc(-1 * var(--vt-page-padding));
  overflow: hidden;
  background: var(--vt-bg-base);
}

/* 原版 hub-header：padding 16（行高 34 → 66px），无可见分隔线 */
.hub__toolbar {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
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
  background: var(--vt-bg-base);
}

/* 原版 .webview-wrapper：绝对铺满容器（z-index 1） */
.hub__frame {
  position: absolute;
  inset: 0;
  z-index: 1;
}

/* 原版 .webview-hidden：加载完成前把 webview 整个摘出命中测试。
 *
 * 这一条是「网页看得见、点不动」的直接原因：guest 是独立合成层，
 * z-index/opacity 只影响绘制，**真实鼠标命中仍由 DOM 顺序决定**。
 * 遮罩在 loading 期间必须独占命中（否则点会穿透到尚未交互就绪的站点），
 * 而遮罩一旦撤掉，必须保证没有任何透明层盖在 guest 上。
 * 原版用 `opacity: 0; pointer-events: none; z-index: -1` 达到同一效果。 */
.hub__frame--hidden {
  z-index: -1;
  pointer-events: none;
  opacity: 0;
}

/* 原版 loading-overlay：绝对铺满、居中、叠在 webview 之上 */
.hub__loading {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 16px;
  align-items: center;
  justify-content: center;
  background: var(--vt-bg-base);
}

.hub__loading-text {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

/* 不要改 display：`<webview>` 需要自身默认 display 才能正确布置内部 iframe，
 * 改成 block 会让 guest 视口停留在初始化时的尺寸（实测 1024×150）。
 * 原版同样只声明宽高。 */
.hub__webview {
  width: 100%;
  height: 100%;
  border: 0;
}
</style>
