<script setup lang="ts">
/**
 * 分栏页骨架（T2）：左侧固定栏 + 右侧「工具栏 / 主体 / 底部条」三段。
 *
 * 左栏宽度按 1.2.2 实测值传入（预设页 200px、清理页 320px）。
 *
 * 面板化（vambox 1.2.2 的版面语言）：原版几乎每一块内容都装在有 1px 边框的
 * 卡片里。`panelized` 打开后，左栏、工具栏、主体、底部条各自成为一张卡片，
 * 之间留 12px 间距——这是 1.2.2 列表页的实际观感，也是本仓 2026-11-24 二次
 * 重设计的核心（docs/parity/ui-ux-design.md §15）。
 */
withDefaults(
  defineProps<{
    /** 左栏宽度（px） */
    asideWidth?: number
    /** 是否收起左栏 */
    collapsed?: boolean
    /** 各区块是否包成带边框卡片 */
    panelized?: boolean
  }>(),
  { asideWidth: 280, collapsed: false, panelized: true }
)
</script>

<template>
  <section class="split-page" :class="{ 'split-page--panelized': panelized }">
    <aside
      v-if="$slots.aside"
      class="split-page__aside"
      :class="{ 'split-page__aside--collapsed': collapsed }"
      :style="{ width: collapsed ? '0px' : `${asideWidth}px` }"
    >
      <div class="split-page__aside-inner">
        <slot name="aside" />
      </div>
    </aside>

    <div class="split-page__main">
      <header v-if="$slots.toolbar" class="split-page__toolbar">
        <slot name="toolbar" />
      </header>
      <div class="split-page__body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="split-page__footer">
        <slot name="footer" />
      </footer>
    </div>
  </section>
</template>

<style scoped>
.split-page {
  display: flex;
  gap: var(--vt-space-3);
  height: 100%;
  min-height: 0;
}

.split-page__aside {
  flex: none;
  min-width: 0;
  overflow: hidden;
  transition: width 0.18s ease;
}

.split-page__aside-inner {
  width: 100%;
  height: 100%;
  overflow: auto;
}

.split-page__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.split-page__toolbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  min-height: var(--vt-toolbar-height);
}

.split-page__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.split-page__footer {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  min-height: var(--vt-footer-bar-height);
}

/* ── 面板化：每块内容成为一张 1px 边框卡片 ── */
.split-page--panelized .split-page__toolbar,
.split-page--panelized .split-page__body,
.split-page--panelized .split-page__footer {
  padding: var(--vt-space-3) var(--vt-space-4);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.split-page--panelized .split-page__toolbar,
.split-page--panelized .split-page__footer {
  min-height: auto;
}

/* 左栏由调用方自己给卡片（内容形态差异大），这里只保证不留旧分隔线 */
.split-page--panelized .split-page__aside {
  border-right: none;
}

/* 非面板化：保留原分隔线样式 */
.split-page:not(.split-page--panelized) .split-page__aside {
  border-right: 1px solid var(--vt-divider);
}

.split-page:not(.split-page--panelized) .split-page__toolbar {
  padding-bottom: var(--vt-space-2);
  border-bottom: 1px solid var(--vt-divider);
}

.split-page:not(.split-page--panelized) .split-page__body {
  padding-top: var(--vt-space-3);
}

.split-page:not(.split-page--panelized) .split-page__footer {
  padding-top: var(--vt-space-2);
  border-top: 1px solid var(--vt-divider);
}

.split-page__aside--collapsed {
  border-right: none;
}
</style>
