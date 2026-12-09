<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NSelect } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import HeroCarousel from '../../components/start/HeroCarousel.vue'
import AnnouncementsPanel from '../../components/start/AnnouncementsPanel.vue'
import CommonFoldersPanel from '../../components/start/CommonFoldersPanel.vue'
import LaunchSettingsDialog from '../../components/start/LaunchSettingsDialog.vue'
import { api } from '../../api'
import { useGameLaunch } from '../../composables/useGameLaunch'
import { useAppStore } from '../../stores/app'
import { useStartStore } from '../../stores/start'

/**
 * 开始页（原版 start）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：
 * - 标题行 51px：左「开始」32px 主色下划标题，右库根下拉 200px + 「管理」+
 *   灰色路径文本（原版 `opacity-50 game-path-text`）；
 * - 主体两栏 `3 : 1`（1200 宽下 740 / 236，间距 16px）：左列轮播 320px +
 *   常用文件夹磁贴网格，右列公告栏；
 * - 底部 60px 固定操作条：左侧「启动设置」+ 灰色启动目标文本；右侧
 *   **书签形启动按钮** 120×50（`8px 8px 0 0` 圆角 + 2px 白色虚线底边 +
 *   hover 文字放大 1.1），这是原版最醒目的入口。
 *
 * 状态区分（无库根 / 检测中 / 缺启动文件 / 可启动）沿用 U12，文案与入口不变。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const startStore = useStartStore()
const launchSettings = ref(false)
const { availableFiles, targetPath, launching, loading, refresh, launch } = useGameLaunch()
const rootOptions = computed(() =>
  appStore.gameRoots.map((path) => ({ label: rootName(path), value: path }))
)
const launchMode = computed(() =>
  t(
    startStore.currentLaunchPreference.mode === 'custom'
      ? 'pages.start.launchSettings.custom'
      : 'pages.start.launchSettings.auto'
  )
)

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

async function selectRoot(path: string): Promise<void> {
  await appStore.setActiveRoot(path)
}

async function openRoot(): Promise<void> {
  if (!appStore.activeGameRoot) return
  await api.path.openFolder(appStore.activeGameRoot)
}
</script>

<template>
  <section class="start">
    <!-- 原版结构：n-grid 两栏，标题行在左栏内（和轮播/文件夹同列），
         右栏公告栏从顶部与标题行齐平。 -->
    <div class="start__content">
      <div class="start__main">
        <!-- 标题行：标题 + 库根选择 + 管理 + 路径（原版 header-section 51px） -->
        <header class="start__top">
          <PageTitle :title="t('pages.start.title')" />
          <div class="start__rootbar">
            <NSelect
              v-model:value="appStore.activeGameRoot"
              class="start__root-select"
              :options="rootOptions"
              :placeholder="t('pages.start.noRoot')"
              :disabled="rootOptions.length === 0"
              @update:value="selectRoot"
            />
            <NButton size="small" @click="router.push('/resources/libraryDir')">
              {{ t('pages.start.manage') }}
            </NButton>
            <span
              class="start__root-path"
              :title="appStore.activeGameRoot || t('pages.start.noRoot')"
              @click="openRoot"
            >
              {{ appStore.activeGameRoot || t('pages.start.noRoot') }}
            </span>
          </div>
        </header>

        <HeroCarousel />
        <CommonFoldersPanel />
      </div>
      <AnnouncementsPanel />
    </div>

    <!-- 底部操作条 60px：启动设置 + 启动目标 ······ 书签形启动按钮 -->
    <div class="start__actionbar">
      <div class="start__launch-info">
        <NButton size="small" @click="launchSettings = true">
          <template #icon
            ><NIcon :size="16"><AppIcon name="settings" /></NIcon
          ></template>
          {{ t('pages.start.launchSettings.label') }}
        </NButton>

        <div
          v-if="!appStore.activeGameRoot"
          class="start__launch-status start__launch-status--warning"
          role="status"
        >
          <span class="start__status-dot" aria-hidden="true"></span>
          <span class="start__launch-message" :title="t('pages.start.noRoot')">{{
            t('pages.start.noRoot')
          }}</span>
          <NButton size="tiny" secondary @click="router.push('/resources/libraryDir')">
            {{ t('pages.start.configureRoot') }}
          </NButton>
        </div>
        <div v-else-if="loading" class="start__launch-status" role="status">
          <NIcon :size="14" class="start__spinner"><AppIcon name="refresh" /></NIcon>
          <span>{{ t('pages.start.detectingLaunch') }}</span>
        </div>
        <div
          v-else-if="!targetPath"
          class="start__launch-status start__launch-status--warning"
          role="status"
        >
          <span class="start__status-dot" aria-hidden="true"></span>
          <span class="start__launch-message" :title="t('pages.start.launchMissing')">{{
            t('pages.start.launchMissing')
          }}</span>
          <NButton size="tiny" secondary @click="launchSettings = true">
            {{ t('pages.start.selectLaunchFile') }}
          </NButton>
        </div>
        <div v-else class="start__launch-status start__launch-status--ready" role="status">
          <span class="start__status-dot" aria-hidden="true"></span>
          <span
            class="start__launch-target"
            :title="`${t('pages.start.launchingTarget')} ${targetPath}`"
          >
            {{ t('pages.start.launchingTarget') }} {{ targetPath }}
          </span>
          <span class="start__launch-mode">{{ launchMode }}</span>
        </div>
      </div>

      <!-- 原版 start-button：120×50、上圆角 8px、2px 白色虚线底边、24px 文字 -->
      <button
        type="button"
        class="start__launch"
        :class="{ 'start__launch--busy': launching }"
        :disabled="!targetPath || loading || launching"
        @click="launch"
      >
        <span class="start__launch-text">{{ t('pages.start.launchGame') }}</span>
      </button>
    </div>

    <LaunchSettingsDialog
      v-model:show="launchSettings"
      :available-files="availableFiles"
      :target-path="targetPath"
      @saved="refresh"
    />
  </section>
</template>

<style scoped>
/* 页面：标题行 + 主体 + 60px 固定操作条；只有主体内部滚动。
 * 内边距由外壳 .app-content 统一给（24px），这里只把操作条做成通栏：
 * 左右与底部用负外边距抵消，视觉上与原版 start-bottom 一致。 */
.start {
  display: flex;
  flex-direction: column;
  /* 抵消外壳 24px 内边距，让底部操作条通栏贴住状态条（原版 fixed bottom:20px） */
  margin: calc(-1 * var(--vt-page-padding));
  padding: var(--vt-page-padding) var(--vt-page-padding) 0;
  height: calc(100% + 2 * var(--vt-page-padding));
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* 标题行：标题 + 库根控件同一行（原版 51px、间距 16px） */
.start__top {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
  min-height: 51px;
}

.start__rootbar {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.start__root-select {
  flex: none;
  width: 200px;
}

/* 原版 `game-path-text`：14px、opacity .5、点击打开库根 */
.start__root-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0.5;
  transition: opacity 0.2s ease-out;
}

.start__root-path:hover {
  opacity: 0.8;
}

/* 主体：原版 n-grid(24 栏, span 18/6, gap 16) 在 992 宽下即 740 / 236，
   等价于 740:236 的比例；右栏最小 200px 防止窄窗口挤压公告。 */
.start__content {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 740fr) minmax(200px, 236fr);
  gap: var(--vt-space-4);
  min-width: 0;
  min-height: 0;
  /* 原版 inner-content `padding: 24px 24px 100px`：固定操作条占 60px，
     余量保证内容不被遮住（1200×800 下正文可用高度正好 600） */
  padding-bottom: 100px;
  overflow: hidden;
}

.start__main {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.start__main > .start__hero {
  /* 原版轮播固定 320px（740×320）；窗口过矮时才让位给常用文件夹 */
  flex: 0 1 320px;
  min-height: 150px;
}

.start__main > .folders {
  flex: none;
}

.start__announcements {
  min-height: 0;
}

/* ── 底部操作条：原版 `.start-bottom` 实测 `position: fixed; bottom: 20px;
 * left/right: 0; height: 60px; padding-left: 24px`，即通栏压在状态条之上，
 * 左侧也盖过侧栏底部。这里按固定定位复刻，内容区已预留 100px。 ── */
.start__actionbar {
  position: fixed;
  right: 0;
  bottom: var(--vt-status-bar-height);
  left: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  height: 60px;
  padding-left: var(--vt-page-padding);
  background: var(--vt-bg-chrome);
  box-shadow: 0 0 10px 0 rgb(0 0 0 / 10%);
}

.start__launch-info {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
  overflow: hidden;
}

.start__launch-status {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  opacity: 0.5;
}

.start__launch-status--warning {
  color: var(--vt-warning);
  opacity: 1;
}

.start__launch-status--ready {
  opacity: 0.5;
}

.start__launch-status > .n-button {
  flex: none;
}

.start__status-dot {
  flex: none;
  width: 6px;
  height: 6px;
  background: currentColor;
  border-radius: 50%;
}

.start__launch-message,
.start__launch-target {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.start__launch-message,
.start__launch-target {
  flex: 1;
}

.start__launch-mode {
  flex: none;
  padding: 1px 6px;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  opacity: 1;
}

.start__spinner {
  flex: none;
  animation: start-spin 1s linear infinite;
}

@keyframes start-spin {
  to {
    transform: rotate(360deg);
  }
}

/* 书签形启动按钮：右上角贴齐底条顶端（原版 bottom: 0、right: 40px） */
.start__launch {
  flex: none;
  /* 原版 `position:absolute; right:40px; bottom:0`：底边贴齐操作条，
     高出 12px 露在条外；`align-self: end` 复刻该贴底行为。 */
  align-self: flex-end;
  /* 原版为 content-box：120×50 内容 + padding 10/20 + 2px 底边 = 视觉 160×72，
     这里用 border-box 显式写出等价尺寸 */
  width: 160px;
  height: 72px;
  margin-right: 40px;
  padding: 10px 20px;
  font: inherit;
  cursor: pointer;
  background: var(--vt-primary);
  border: 0;
  border-bottom: 2px dashed rgb(255 255 255 / 25%);
  border-radius: 8px 8px 0 0;
  transition: filter 0.3s ease;
}

.start__launch:disabled {
  cursor: not-allowed;
  filter: grayscale(0.6);
  opacity: 0.6;
}

.start__launch--busy {
  opacity: 0.75;
}

.start__launch-text {
  display: block;
  font-size: 24px;
  font-weight: 400;
  color: #fff;
  white-space: nowrap;
  user-select: none;
  transition: transform 0.3s ease;
}

.start__launch:hover:not(:disabled) .start__launch-text {
  transform: scale(1.1);
}

/* 最小窗口：标题行换行、两栏保持但右侧收窄 */
@media (max-width: 1200px) {
  .start__top {
    flex-wrap: wrap;
    row-gap: var(--vt-space-2);
  }
}

@media (max-height: 700px) {
  .start__top {
    margin-bottom: var(--vt-space-3);
  }

  .start__main {
    gap: var(--vt-space-3);
  }

  .start__main > .start__hero {
    min-height: 130px;
  }

  .start__actionbar {
    height: 56px;
  }

  .start__launch {
    width: 148px;
    height: 64px;
  }

  .start__content {
    padding-bottom: 92px;
  }
}
</style>
