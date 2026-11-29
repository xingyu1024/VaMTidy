<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'

/**
 * 我的收藏（读取 AddonPackagesFilePrefs 下的 .pref 文件）。
 *
 * 视觉按 1.2.2 实测列表行重做：等宽文件名 + 大小、行高紧凑、圆角 4px、
 * 悬停高亮；首屏加载用骨架行而非转圈。
 */

const { t } = useI18n()
const appStore = useAppStore()

interface PrefFile {
  filePath: string
  fileName: string
  mtime: number
  size: number
}

const loading = ref(false)
const items = ref<PrefFile[]>([])

const prefsDir = computed(() =>
  appStore.activeGameRoot ? `${appStore.activeGameRoot}\\AddonPackagesFilePrefs` : ''
)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

async function load(): Promise<void> {
  if (!prefsDir.value) return
  loading.value = true
  try {
    items.value = (await api.pref.allList(prefsDir.value)) as PrefFile[]
  } catch {
    items.value = []
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="fav-page">
    <PageTitle :title="t('pages.favorites.title')" :subtitle="t('pages.favorites.subtitle')">
      <template #actions>
        <NButton size="small" secondary :loading="loading" :disabled="!hasRoot" @click="load">
          {{ t('common.refresh') }}
        </NButton>
      </template>
    </PageTitle>

    <Panel class="fav-page__body" padded>
      <Skeleton v-if="loading && items.length === 0" variant="rows" :count="8" />

      <div v-else-if="items.length > 0" class="fav-list">
        <div v-for="item in items" :key="item.filePath" class="fav-row">
          <span class="fav-row__icon">
            <NIcon size="16"><AppIcon name="star" /></NIcon>
          </span>
          <span class="fav-row__name" :title="item.filePath">{{ item.fileName }}</span>
          <span class="fav-row__size vt-num">{{ formatBytes(item.size) }}</span>
        </div>
      </div>

      <EmptyState
        v-else
        :description="!hasRoot ? t('pages.start.noRoot') : t('pages.favorites.empty')"
        :hint="hasRoot ? t('pages.preset.noPresetsHint') : t('pages.sweep.needRootHint')"
      />
    </Panel>
  </section>
</template>

<style scoped>
.fav-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.fav-page__body {
  flex: 1;
  overflow: auto;
}

.fav-list {
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

/* 行：紧凑、底边分隔、悬停高亮（原版 morph-item 密度） */
.fav-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 8px var(--vt-space-3);
  border-bottom: 1px solid var(--vt-divider);
  transition: background-color 0.15s ease;
}

.fav-row:last-child {
  border-bottom: none;
}

.fav-row:hover {
  background: var(--vt-bg-hover);
}

.fav-row__icon {
  display: flex;
  flex: none;
  align-items: center;
  color: var(--vt-primary-text);
}

.fav-row__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fav-row__size {
  flex-shrink: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
