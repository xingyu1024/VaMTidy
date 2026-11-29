<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'

/**
 * 库目录管理。
 *
 * 视觉按 1.2.2 实测 library-card：32px 图标容器（圆角 8px、绿底）、
 * 名称 16px、路径 12px 等宽 / 圆角 6px / opacity .8、底部计数 20px/700 +
 * 12px 标签；网格 `auto-fill minmax(360px,1fr)`、gap 16px。
 */

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const roots = computed(() => appStore.gameRoots)

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

async function addRoot(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked) return
  await appStore.addGameRoot(picked)
  message.success(`已添加：${picked}`)
}

async function removeRoot(path: string): Promise<void> {
  await appStore.removeGameRoot(path)
}

async function setActive(path: string): Promise<void> {
  await appStore.setActiveRoot(path)
}
</script>

<template>
  <section class="library-page">
    <PageTitle :title="t('pages.libraryDir.title')" :subtitle="t('pages.libraryDir.subtitle')">
      <template #actions>
        <NButton type="primary" size="small" @click="addRoot">
          {{ t('pages.libraryDir.addRoot') }}
        </NButton>
      </template>
    </PageTitle>

    <div class="library">
      <div v-if="roots.length > 0" class="library__grid">
        <article
          v-for="root in roots"
          :key="root"
          class="library__card"
          :class="{ 'library__card--active': root === appStore.activeGameRoot }"
        >
          <header class="library__head">
            <span class="library__icon">
              <NIcon size="18"><AppIcon name="folder" /></NIcon>
            </span>
            <span class="library__name">{{ rootName(root) }}</span>
            <span v-if="root === appStore.activeGameRoot" class="library__badge">
              {{ t('pages.libraryDir.active') }}
            </span>
          </header>

          <div class="library__body">
            <div class="library__path" :title="root">
              <span class="library__path-text">{{ root }}</span>
            </div>
          </div>

          <footer class="library__foot">
            <NButton
              size="small"
              :disabled="root === appStore.activeGameRoot"
              @click="setActive(root)"
            >
              {{ t('pages.libraryDir.setActive') }}
            </NButton>
            <NButton size="small" quaternary type="error" @click="removeRoot(root)">
              {{ t('pages.libraryDir.removeRoot') }}
            </NButton>
          </footer>
        </article>
      </div>

      <EmptyState
        v-else
        :description="t('pages.start.noRoot')"
        :hint="t('bootstrap.helloHint')"
      >
        <template #action>
          <NButton type="primary" @click="addRoot">{{ t('pages.libraryDir.addRoot') }}</NButton>
        </template>
      </EmptyState>
    </div>
  </section>
</template>

<style scoped>
.library-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.library {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

/* 库根磁贴网格。
 * 用 auto-fit 而不是 auto-fill：只有一个库根时 auto-fill 仍保留空轨道、
 * 卡片只占半行（实测 480px / 1024px），auto-fit 会折叠空轨道让卡片铺满。 */
.library__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: var(--vt-space-4);
  padding-bottom: var(--vt-space-5);
}

/* 原版 library-card：卡片底、圆角 4px */
.library__card {
  display: flex;
  flex-direction: column;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition: border-color 0.2s ease;
}

.library__card--active {
  border-color: color-mix(in srgb, var(--vt-primary) 42%, transparent);
}

/* 原版 card-header：padding 16px 16px 0 */
.library__head {
  display: flex;
  gap: var(--vt-space-2-5);
  align-items: center;
  padding: var(--vt-space-4) var(--vt-space-4) 0;
}

/* 原版 icon-wrapper：32px、圆角 8px、绿底 */
.library__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: #18a058;
  background: rgb(24 160 88 / 15%);
  border-radius: var(--vt-radius-lg);
}

/* 原版 library-name：16px、省略 */
.library__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library__badge {
  flex-shrink: 0;
  padding: 2px 8px;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
  border-radius: var(--vt-radius-sm);
}

/* 原版 card-body：padding 12px 16px 16px */
.library__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding: var(--vt-space-3) var(--vt-space-4) var(--vt-space-4);
}

/* 原版 path-display：padding 6px 10px、圆角 6px、等宽 12px、opacity .8 */
.library__path {
  display: flex;
  align-items: center;
  padding: 6px 10px;
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-md);
}

.library__path-text {
  width: 100%;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.8;
}

/* 原版 card-footer */
.library__foot {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--vt-space-4) var(--vt-space-4);
}
</style>
