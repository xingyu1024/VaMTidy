<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NLayout, NMenu, NTooltip, useMessage, type MenuOption } from 'naive-ui'
import { MENU, ROUTE_TO_SECTION, type RouteSection, type ThemeMode } from '@vamtidy/contracts'
import { useAppStore } from '../stores/app'
import { useGameLaunch } from '../composables/useGameLaunch'
import { renderMenuIcon } from '../components/common/menu-icons'
/** 详情弹窗含 NDataTable/NSteps，按需加载，避免每个页面首屏都吃这份体积。 */
const ScanDetailModal = defineAsyncComponent(
  () => import('../components/common/ScanDetailModal.vue')
)

/**
 * 外壳布局 —— 按 vambox 1.2.2 实测结构重排（2026-11-24 二次重做）。
 *
 * 原版是**两级菜单**，不是一棵折叠树：
 *
 *   ┌───────────────────────────────────────────────────────────┐
 *   │ ☰  Logo │ 启动  资源  更多 │        [启动游戏] [建议] [赞助] │ 56px 通栏顶栏
 *   ├──────┬────────────────────────────────────────────────────┤
 *   │ 侧栏 │                                                    │
 *   │ 160  │  内容区 padding 24                                 │
 *   │ 当前 │                                                    │
 *   │ 分区 │                                                    │
 *   │ 的 6-8│                                                    │
 *   │ 项   │                                                    │
 *   ├──────┴────────────────────────────────────────────────────┤
 *   │ Database: 4055 │ 正在扫描 1686/4055                         │ 20px 主色状态条
 *   └───────────────────────────────────────────────────────────┘
 *
 * 实测要点（CDP 读取原版计算样式，窗口 1184×761）：
 * - `.app-header` 通栏 1184×56、`position: sticky`、`-webkit-app-region: drag`；
 *   左侧汉堡按钮 28×28 + logo 16px/700 + 水平菜单（项高 42、内容 padding 0 20px）。
 * - `.app-sider` **只渲染当前分区的二级菜单**，宽 160（折叠 64）、
 *   `top: 56px`、`height: calc(100vh - 56px - 24px)`；项高 42px、
 *   `padding-left: 32px`、图标 24px、非活动 `opacity .72`。
 * - 分区切换靠顶栏水平菜单，切到某分区即跳到该分区 defaultChild。
 * - 激活项：主色文字 + `::before` 主色 10% 背景（原版实测 rgba(255,118,146,.1)）。
 * - `.app-bottom` 20px、**主色实底 + 白字 12px/500**、固定在最底。
 * - `.app-content` `padding: 0`，各页自己给 24px（`inner-content`）。
 *
 * 与 1.2.2 的刻意差异见 docs/parity/deviations.md D-12。
 */

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const appStore = useAppStore()
const message = useMessage()
const { targetPath, launching, launch } = useGameLaunch()

const collapsed = ref(false)

/** 当前路由所属分区；路由 meta 没写时按路径反推。 */
const currentSection = computed<RouteSection>(() => {
  const meta = route.meta as { section?: RouteSection }
  if (meta.section) return meta.section
  const leaf = route.path.split('/').filter(Boolean).pop() ?? ''
  return ROUTE_TO_SECTION[leaf as keyof typeof ROUTE_TO_SECTION] ?? 'launch'
})

/** 顶栏一级菜单：3 个分区，水平排列。 */
const topMenuOptions = computed<MenuOption[]>(() =>
  MENU.map((section) => ({
    key: section.section,
    label: t(section.labelKey)
  }))
)

/** 侧栏二级菜单：只放当前分区的叶子项。 */
const sideMenuOptions = computed<MenuOption[]>(() => {
  const section = MENU.find((s) => s.section === currentSection.value) ?? MENU[0]
  return section.children.map((child) => ({
    key: `/${section.section}/${child.route}`,
    label: t(child.labelKey),
    icon: renderMenuIcon(child.icon, 24)
  }))
})

const activeTopKey = computed(() => currentSection.value)
const activeSideKey = computed(() => route.path)

/**
 * 原版 `menuDisabled`：后台任务（库索引同步 / 方案自动更新）运行期间禁止切页，
 * 避免用户在半同步状态下操作别的页面。任务结束自动恢复。
 */
const menuDisabled = computed(() =>
  appStore.backgroundTasks.some((task) => task.status === 'running')
)

function guardMenu(): boolean {
  if (!menuDisabled.value) return true
  message.warning(t('shell.menuDisabled'))
  return false
}

/** 切分区：跳到该分区的 defaultChild（原版同样是整段跳转）。 */
function onTopMenuSelect(key: string): void {
  if (!guardMenu()) return
  const section = MENU.find((s) => s.section === key)
  if (!section) return
  void router.push(`/${section.section}/${section.defaultChild}`)
}

function onSideMenuSelect(key: string): void {
  if (!guardMenu()) return
  void router.push(key)
}

/** 顶栏明暗快捷切换（原版顶栏太阳图标）：dark → light → auto 循环。 */
const THEME_CYCLE: readonly ThemeMode[] = ['dark', 'light', 'auto']
function cycleTheme(): void {
  const idx = THEME_CYCLE.indexOf(appStore.theme)
  const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length]
  void appStore.setTheme(next)
}
</script>

<template>
  <div class="app-shell">
    <!-- 通栏顶栏：汉堡 + Logo + 水平分区菜单 ······ 右侧动作 -->
    <header class="app-header">
      <div class="app-header__inner">
        <div class="app-header__left">
          <NButton
            quaternary
            circle
            size="small"
            class="app-header__burger"
            :aria-label="collapsed ? t('common.expand') : t('common.collapse')"
            @click="collapsed = !collapsed"
          >
            <template #icon>
              <NIcon size="18">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                >
                  <path d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </NIcon>
            </template>
          </NButton>

          <div class="app-header__logo" @click="router.push('/launch/start')">
            <!-- 应用图标：与 build/icon.png 同一几何（等轴测立方体 + 顶面勾），
                 图标由 scripts/generate-icon.mjs 生成，这里内联同一形状当品牌标记。 -->
            <svg class="app-header__logo-mark" viewBox="0 0 24 24" aria-hidden="true">
              <defs>
                <linearGradient id="vt-logo-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stop-color="#ff7692" />
                  <stop offset="1" stop-color="#d83f6d" />
                </linearGradient>
              </defs>
              <rect width="24" height="24" rx="5.4" fill="url(#vt-logo-grad)" />
              <path d="M12 5.64 18.6 9.19 12 12.74 5.4 9.19Z" fill="#fff" />
              <path d="M5.4 9.19 12 12.74v5.62L5.4 14.81Z" fill="#fff" fill-opacity=".84" />
              <path d="M18.6 9.19 12 12.74v5.62l6.6-3.55Z" fill="#fff" fill-opacity=".62" />
              <path
                d="m9.79 9.05 1.53 1.44 2.98-2.98"
                fill="none"
                stroke="#d63667"
                stroke-width="1.25"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span class="app-header__logo-text">VaMTidy</span>
          </div>

          <NMenu
            class="app-header__menu"
            mode="horizontal"
            :options="topMenuOptions"
            :value="activeTopKey"
            :responsive="false"
            @update:value="onTopMenuSelect"
          />
        </div>

        <div class="app-header__right">
          <!-- 原版顶栏为默认型按钮 + 播放图标（实测 99×28、圆角 3px） -->
          <NButton size="small" :loading="launching" :disabled="!targetPath" @click="launch">
            <template #icon>
              <NIcon size="16">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M8 5.5v13l11-6.5-11-6.5Z" />
                </svg>
              </NIcon>
            </template>
            {{ t('pages.start.launchGame') }}
          </NButton>
          <NTooltip trigger="hover">
            <template #trigger>
              <NButton
                size="small"
                quaternary
                circle
                :aria-label="t('pages.theme.modeToggle')"
                @click="cycleTheme"
              >
                <template #icon>
                  <NIcon size="16">
                    <svg
                      v-if="appStore.isDark"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
                    </svg>
                    <svg
                      v-else
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <circle cx="12" cy="12" r="4" />
                      <path
                        d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
                      />
                    </svg>
                  </NIcon>
                </template>
              </NButton>
            </template>
            {{ t(`pages.theme.${appStore.theme}`) }}
          </NTooltip>
          <NButton size="small" quaternary @click="router.push('/more/setting')">
            {{ t('pages.setting.title') }}
          </NButton>
        </div>
      </div>
    </header>

    <!-- 主体：左侧栏（当前分区二级菜单）+ 右内容区 -->
    <div class="app-body">
      <NLayout has-sider class="app-body__layout">
        <aside class="app-sider" :class="{ 'app-sider--collapsed': collapsed }">
          <NMenu
            :options="sideMenuOptions"
            :value="activeSideKey"
            :collapsed="collapsed"
            :collapsed-width="64"
            :collapsed-icon-size="24"
            :indent="24"
            :root-indent="32"
            @update:value="onSideMenuSelect"
          />
        </aside>

        <div class="app-content">
          <RouterView />
        </div>
      </NLayout>
    </div>

    <!-- 底部状态条：原版主色实底 + 白字；个性化页可切换灰色背景。
         内容与 1.2.2 的 AppBottom 一致：`Database: <已入库的包数>`，
         数字取 PackageDatabase.packagePathTable 的行数（见 appStore.refreshDatabaseCount）。 -->
    <footer class="app-bottom" :class="{ 'app-bottom--gray': appStore.statusBarGray }">
      <div class="app-bottom__inner">
        <span class="app-bottom__text app-bottom__text--bold">
          Database:
          <span class="app-bottom__count vt-num">{{ appStore.databasePackageCount }}</span>
        </span>
        <!-- 原版 backgroundTasks 段：每个任务前一条竖向分隔（n-divider vertical），
             先标题后动态消息；成功后任务移除，失败保留（1.2.2 finishBackgroundTask）。 -->
        <template v-for="task in appStore.backgroundTasks" :key="task.id">
          <span class="app-bottom__divider" aria-hidden="true"></span>
          <span class="app-bottom__text" :data-task-id="task.id">{{ task.title }}</span>
          <span class="app-bottom__text" :title="task.message">{{ task.message }}</span>
          <button
            v-if="task.id === appStore.packageSyncTaskId"
            type="button"
            class="app-bottom__link"
            @click="appStore.setShowScanDetailModal(true)"
          >
            {{ t('shell.viewDetails') }}
          </button>
          <!-- 取消按钮（alignment-plan B1）：只给可中断的扫描任务；
               依赖阶段是纯补数，中断它没有用户价值。 -->
          <button
            v-if="task.id === appStore.packageSyncTaskId && appStore.canCancelSync"
            type="button"
            class="app-bottom__cancel"
            @click="appStore.cancelSync()"
          >
            {{ t('shell.cancel') }}
          </button>
        </template>
      </div>
    </footer>

    <ScanDetailModal v-if="appStore.showScanDetailModal" />
  </div>
</template>

<style scoped>
/* 外壳：垂直三段（顶栏 / 主体 / 状态条），顶栏与状态条固定高度 */
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background: var(--vt-bg-base);
}

/* ── 顶栏：通栏 56px ── */
.app-header {
  position: relative;
  z-index: 20;
  display: flex;
  flex: none;
  align-items: center;
  height: var(--vt-header-height);
  /* 原版实测：顶栏与侧栏同为 chrome 色（深 #18181c / 浅 #fafafa），
   * 内容区才是 #101014 / #fff */
  background: var(--vt-bg-chrome);
  border-bottom: 1px solid var(--vt-divider);
  -webkit-app-region: drag;
}

.app-header__inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 100%;
  padding: 0 var(--vt-space-3);
}

.app-header__left {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
}

.app-header__burger {
  flex: none;
  -webkit-app-region: no-drag;
}

/* 原版 logo：16px/700，左侧 4px 内边距 */
.app-header__logo {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
  padding-left: var(--vt-space-1);
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.app-header__logo-mark {
  flex: none;
  width: 24px;
  height: 24px;
}

.app-header__logo-text {
  font-size: var(--vt-font-size-lg);
  font-weight: 400;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

/* 水平菜单：原版项高 42、内容 padding 0 20px（Naive 默认即近似，这里只去掉图标位） */
.app-header__menu {
  min-width: 0;
  -webkit-app-region: no-drag;
}

.app-header__right {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
  margin-right: var(--vt-space-1);
  -webkit-app-region: no-drag;
}

/* ── 主体 ── */
.app-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.app-body__layout {
  flex: 1;
  min-height: 0;
  background: transparent;
}

/* 侧栏：原版 160px，只放当前分区二级菜单 */
.app-sider {
  display: flex;
  flex: none;
  flex-direction: column;
  width: 160px;
  overflow: auto;
  background: var(--vt-bg-chrome);
  border-right: 1px solid var(--vt-divider);
  transition: width 0.2s var(--vt-ease-out);
}

.app-sider--collapsed {
  width: 64px;
}

/* 内容区：原版 .app-content 自身 padding 0、整体滚动；
 * 24px 内边距由这里统一给（原版各页 .inner-content 实测均为 24px），
 * 这样 17 个页面不用各自重复声明，间距也不会两层叠加。
 * 外层不滚动，长内容由各页面自己的主体区域滚动。 */
.app-content {
  flex: 1;
  min-width: 0;
  padding: var(--vt-page-padding);
  overflow: hidden;
  background: var(--vt-bg-base);
}

/* ── 底部状态条：20px、主色实底、自适应前景字 12px/500 ── */
.app-bottom {
  display: flex;
  flex: none;
  align-items: center;
  height: var(--vt-status-bar-height);
  background: var(--vt-primary);
}

/* 灰色背景态（原版个性化页「底部状态栏使用灰色背景」开关） */
.app-bottom--gray {
  background: var(--vt-status-bg-gray);
}

.app-bottom--gray .app-bottom__text {
  color: var(--vt-status-text-gray);
}

.app-bottom__inner {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  width: 100%;
  padding: 0 var(--vt-space-5);
}

/* 原版 n-divider vertical：1px、半透明，随状态条前景色走 */
.app-bottom__divider {
  width: 1px;
  height: 10px;
  background: color-mix(in srgb, var(--vt-status-text) 30%, transparent);
}

.app-bottom--gray .app-bottom__divider {
  background: color-mix(in srgb, var(--vt-status-text-gray) 24%, transparent);
}

.app-bottom__text {
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  font-weight: 500;
  /* 原版实测 `status-text` 是 rgba(255,255,255,.9)，不是纯黑/纯白 */
  color: var(--vt-status-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 状态条「取消」（alignment-plan B1）：与文字同色，用下划线表示可点，
 * 不用按钮底，避免在 20px 高的条里显得臃肿。 */
.app-bottom__cancel {
  padding: 0 2px;
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-status-text);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  opacity: 0.85;
}

.app-bottom__cancel:hover {
  opacity: 1;
}

.app-bottom__cancel:focus-visible {
  outline: 2px solid var(--vt-status-text);
  outline-offset: 2px;
  border-radius: 2px;
}

/* 原版 `status-text default-font-bold`：Database 标签比配对的次要文字更重 */
.app-bottom__text--bold {
  font-weight: 400;
}

.app-bottom__count {
  font-weight: 400;
}

/* 原版任务后的「点击查看详情」：下划线文字按钮，不抢状态条空间 */
.app-bottom__link {
  margin-left: 4px;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-status-text);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  opacity: 0.9;
}

.app-bottom__link:hover {
  opacity: 1;
}

.app-bottom--gray .app-bottom__link {
  color: var(--vt-status-text-gray);
}

.app-bottom__link:focus-visible {
  outline: 2px solid var(--vt-status-text);
  outline-offset: 2px;
  border-radius: 2px;
}
</style>

<style>
/* ── 侧栏菜单：对齐原版实测 ──
 * 原版实测：激活项 ::before 为 rgba(主色,.15)、圆角 3px、左右内缩 8px，
 * 项高 42px、内容 padding 0 18px 0 32px、非活动 opacity .72。
 * 这里不改几何（Naive 默认即 8px 内缩），只改底色浓度与文字色。 */
.app-sider .n-menu .n-menu-item-content {
  opacity: 0.72;
}

.app-sider .n-menu .n-menu-item-content:hover {
  opacity: 1;
}

.app-sider .n-menu .n-menu-item-content--selected {
  opacity: 1;
}

.app-sider .n-menu .n-menu-item-content--selected::before {
  background-color: color-mix(in srgb, var(--vt-primary) 15%, transparent);
}

.app-sider .n-menu .n-menu-item-content--selected .n-menu-item-content-header {
  color: var(--vt-primary-text);
}

/* 折叠态：图标居中且不再淡化 */
.app-sider .n-menu--collapsed .n-menu-item-content {
  opacity: 1;
}

/* ── 顶栏水平菜单：纵向填满 56px，激活项主色文字 + 主色下划 ── */
.app-header .n-menu.n-menu--horizontal {
  height: 100%;
}

.app-header .n-menu.n-menu--horizontal .n-menu-item,
.app-header .n-menu.n-menu--horizontal .n-menu-item-content {
  height: 100%;
}

.app-header .n-menu.n-menu--horizontal .n-menu-item-content--selected .n-menu-item-content-header {
  color: var(--vt-primary-text);
}
</style>
