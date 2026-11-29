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
import { useGameLaunch } from '../../composables/useGameLaunch'
import { useAppStore } from '../../stores/app'
import { useStartStore } from '../../stores/start'

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const startStore = useStartStore()
const launchSettings = ref(false)
const { availableFiles, targetPath, launching, loading, refresh, launch } = useGameLaunch()
const rootOptions = computed(() => appStore.gameRoots.map((path) => ({ label: rootName(path), value: path })))
const launchMode = computed(() =>
  t(startStore.currentLaunchPreference.mode === 'custom'
    ? 'pages.start.launchSettings.custom'
    : 'pages.start.launchSettings.auto')
)

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

async function selectRoot(path: string): Promise<void> {
  await appStore.setActiveRoot(path)
}
</script>

<template>
  <section class="start">
    <div class="start__top">
      <PageTitle :title="t('pages.start.title')" />
      <div class="start__rootbar">
        <NIcon :size="20"><AppIcon name="cube" /></NIcon>
        <NSelect
          v-model:value="appStore.activeGameRoot"
          class="start__root-select"
          size="small"
          :options="rootOptions"
          :placeholder="t('pages.start.noRoot')"
          :disabled="rootOptions.length === 0"
          @update:value="selectRoot"
        />
        <span class="start__root-path">{{ appStore.activeGameRoot || t('pages.start.noRoot') }}</span>
        <NButton size="small" quaternary @click="router.push('/resources/libraryDir')">
          {{ t('pages.start.manage') }}
        </NButton>
      </div>
    </div>

    <div class="start__content">
      <div class="start__main">
        <HeroCarousel />
        <CommonFoldersPanel />
      </div>
      <AnnouncementsPanel />
    </div>

    <div class="start__actionbar">
      <div class="start__launch-info">
        <div class="start__launch-heading">
          <NButton size="small" quaternary @click="launchSettings = true">
            <template #icon><NIcon :size="16"><AppIcon name="settings" /></NIcon></template>
            {{ t('pages.start.launchSettings.label') }}
          </NButton>
          <span class="start__launch-mode">{{ launchMode }}</span>
        </div>

        <div v-if="!appStore.activeGameRoot" class="start__launch-status start__launch-status--warning" role="status">
          <span class="start__status-dot" aria-hidden="true"></span>
          <span class="start__launch-message" :title="t('pages.start.noRoot')">{{ t('pages.start.noRoot') }}</span>
          <NButton size="tiny" secondary @click="router.push('/resources/libraryDir')">
            {{ t('pages.start.configureRoot') }}
          </NButton>
        </div>
        <div v-else-if="loading" class="start__launch-status" role="status">
          <NIcon :size="14" class="start__spinner"><AppIcon name="refresh" /></NIcon>
          <span>{{ t('pages.start.detectingLaunch') }}</span>
        </div>
        <div v-else-if="!targetPath" class="start__launch-status start__launch-status--warning" role="status">
          <span class="start__status-dot" aria-hidden="true"></span>
          <span class="start__launch-message" :title="t('pages.start.launchMissing')">{{ t('pages.start.launchMissing') }}</span>
          <NButton size="tiny" secondary @click="launchSettings = true">
            {{ t('pages.start.selectLaunchFile') }}
          </NButton>
        </div>
        <div v-else class="start__launch-status start__launch-status--ready" role="status">
          <span class="start__status-dot" aria-hidden="true"></span>
          <span class="start__launch-target" :title="targetPath">{{ targetPath }}</span>
        </div>
      </div>
      <NButton
        class="start__launch"
        type="primary"
        size="large"
        :loading="launching"
        :disabled="!targetPath || loading"
        @click="launch"
      >
        {{ t('pages.start.launchGame') }}
      </NButton>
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
.start {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.start__top {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
}

.start__rootbar {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
  padding: 6px var(--vt-space-3);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-md);
}

.start__rootbar > .n-icon {
  flex: none;
  color: var(--vt-primary-text);
}

.start__root-select {
  flex: none;
  width: 150px;
}

.start__root-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.start__content {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: var(--vt-space-4);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.start__main {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.start__main > .start__hero {
  flex: 1 1 280px;
  height: auto;
  min-height: 150px;
  max-height: 300px;
}

.start__main > .folders {
  flex: 0 1 auto;
  min-height: 0;
}

.start__announcements {
  min-height: 0;
}

.start__actionbar {
  position: relative;
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
  height: 64px;
  margin: 0;
  padding: 0 var(--vt-space-3);
  background: var(--vt-bg-card);
  border-top: 1px solid var(--vt-divider);
  box-shadow: 0 -4px 16px rgb(0 0 0 / 7%);
}

.start__launch-info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.start__launch-heading {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
}

.start__launch-mode {
  padding: 1px 6px;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-base);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.start__launch-status {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.start__launch-status--warning {
  color: var(--vt-warning);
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

.start__launch-message {
  flex: 1;
}

.start__launch-target {
  flex: 1;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-secondary);
}

.start__spinner {
  animation: start-spin 1s linear infinite;
}

@keyframes start-spin {
  to { transform: rotate(360deg); }
}

.start__launch {
  min-width: 156px;
  height: 42px;
  font-size: var(--vt-font-size-lg);
  font-weight: 700;
  border-radius: var(--vt-radius-md);
}

@media (max-width: 1000px) {
  .start__top { flex-wrap: wrap; }
  .start__rootbar { flex-basis: 100%; }
  .start__content {
    grid-template-columns: minmax(0, 1fr);
  }
  .start__announcements {
    min-height: 260px;
  }
}

@media (max-height: 760px) {
  .start { gap: var(--vt-space-2); }
  .start__actionbar { height: 60px; }
  .start__main { gap: var(--vt-space-2); }
  .start__main > .start__hero { flex-basis: 180px; min-height: 140px; }
  .start__main > .folders { flex-shrink: 1; }
}

@media (max-width: 700px) {
  .start__rootbar { flex-wrap: wrap; }
  .start__root-path { order: 3; flex-basis: 100%; }
  .start__launch-target { max-width: 55vw; }
  .start__launch { min-width: 120px; }
}
</style>
