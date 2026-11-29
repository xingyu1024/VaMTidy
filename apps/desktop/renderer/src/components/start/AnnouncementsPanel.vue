<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NButton, NIcon, useMessage } from 'naive-ui'
import type { AnnouncementItem } from '@vamtidy/contracts'
import { api } from '../../api'
import AppIcon from '../common/AppIcon.vue'
import { useStartStore } from '../../stores/start'

const { t, locale } = useI18n()
const router = useRouter()
const startStore = useStartStore()
const message = useMessage()
const items = ref<AnnouncementItem[]>([])
const loading = ref(false)
const unreadCount = computed(() => items.value.filter((item) => !startStore.announcementReadMap[item.id]).length)

function dateOf(value: string): string {
  return new Intl.DateTimeFormat(locale.value, { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(value))
}

async function refresh(): Promise<void> {
  loading.value = true
  try {
    await startStore.hydrate()
    items.value = ((await api.app.announcementList()) as AnnouncementItem[]) ?? []
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function open(item: AnnouncementItem): Promise<void> {
  await startStore.markAnnouncementRead(item.id).catch((error) => {
    message.error(error instanceof Error ? error.message : String(error))
  })
  if (item.route) await router.push(item.route)
}

onMounted(refresh)
</script>

<template>
  <section class="start__announcements" :aria-label="t('pages.start.announcements.label')">
    <header class="announcements__header">
      <div>
        <h2>{{ t('pages.start.announcements.label') }}</h2>
        <span v-if="unreadCount" class="announcements__badge">{{ unreadCount }}</span>
      </div>
      <NButton size="tiny" quaternary :loading="loading" @click="refresh">
        <template #icon><NIcon :size="15"><AppIcon name="refresh" /></NIcon></template>
        {{ t('common.refresh') }}
      </NButton>
    </header>
    <div class="announcements__list">
      <button v-for="item in items" :key="item.id" type="button" class="announcement" @click="open(item)">
        <span v-if="!startStore.announcementReadMap[item.id]" class="announcement__unread" aria-hidden="true"></span>
        <span class="announcement__meta">
          <strong>{{ t(item.titleKey) }}</strong>
          <time :datetime="item.publishedAt">{{ dateOf(item.publishedAt) }}</time>
        </span>
        <span class="announcement__body">{{ t(item.bodyKey) }}</span>
      </button>
    </div>
    <p class="announcements__source">{{ t('pages.start.announcements.source') }}</p>
  </section>
</template>

<style scoped>
.start__announcements {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-lg);
}

.announcements__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 54px;
  padding: 0 var(--vt-space-4);
  border-bottom: 1px solid var(--vt-divider);
}

.announcements__header > div {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.announcements__header h2,
.folders__header h2 {
  margin: 0;
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-primary);
}

.announcements__badge {
  display: grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  font-size: 11px;
  color: var(--vt-on-primary);
  background: var(--vt-primary);
  border-radius: 9px;
}

.announcements__list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-4);
  overflow: hidden;
}

.announcement {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  width: 100%;
  padding: var(--vt-space-4);
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--vt-bg-base);
  border: 1px solid transparent;
  border-radius: var(--vt-radius-md);
}

.announcement:hover {
  border-color: color-mix(in srgb, var(--vt-primary) 35%, transparent);
}

.announcement__unread {
  position: absolute;
  top: 18px;
  right: 16px;
  width: 7px;
  height: 7px;
  background: var(--vt-primary);
  border-radius: 50%;
}

.announcement__meta {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-right: 12px;
}

.announcement__meta strong {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-primary);
}

.announcement__meta time,
.announcements__source {
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
}

.announcement__body {
  font-size: var(--vt-font-size-sm);
  line-height: 1.75;
  color: var(--vt-text-secondary);
}

.announcements__source {
  margin: 0;
  padding: 0 var(--vt-space-4) var(--vt-space-3);
  text-align: right;
}

@media (max-height: 760px) {
  .announcements__header { min-height: 44px; }
  .announcements__list { gap: var(--vt-space-2); padding: var(--vt-space-3); }
  .announcement { gap: 6px; padding: 10px var(--vt-space-3); }
  .announcement__body { font-size: var(--vt-font-size-sm); line-height: 1.55; }
  .announcements__source { padding-bottom: var(--vt-space-2); }
}
</style>
