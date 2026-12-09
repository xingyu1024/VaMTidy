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
const unreadCount = computed(
  () => items.value.filter((item) => !startStore.announcementReadMap[item.id]).length
)

function dateOf(value: string): string {
  return new Intl.DateTimeFormat(locale.value, {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(new Date(value))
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
      <div class="announcements__heading">
        <h2 class="announcements__title">{{ t('pages.start.announcements.label') }}</h2>
        <span v-if="unreadCount" class="announcements__badge">{{ unreadCount }}</span>
      </div>
      <NButton size="small" :loading="loading" @click="refresh">
        <template #icon
          ><NIcon :size="16"><AppIcon name="refresh" /></NIcon
        ></template>
        {{ t('common.refresh') }}
      </NButton>
    </header>
    <!-- 原版公告为卡片列表：正文在上，灰色「日期 · 发布」行在下 -->
    <div class="announcements__list">
      <!-- 原版卡片只有正文与「日期 · 发布」两行；标题仅作为无障碍名称保留 -->
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        class="announcement"
        :aria-label="`${t(item.titleKey)}：${t(item.bodyKey)}`"
        @click="open(item)"
      >
        <span
          v-if="!startStore.announcementReadMap[item.id]"
          class="announcement__unread"
          aria-hidden="true"
        ></span>
        <span class="announcement__body">{{ t(item.bodyKey) }}</span>
        <span class="announcement__meta">
          <time :datetime="item.publishedAt">{{ dateOf(item.publishedAt) }}</time>
          <span class="announcement__sep">·</span>
          <span>{{ t('pages.start.announcements.sourceTag') }}</span>
        </span>
      </button>
    </div>
    <p class="announcements__source">{{ t('pages.start.announcements.source') }}</p>
  </section>
</template>

<style scoped>
/* 原版公告栏：标题 18px 粗体 + 右侧刷新；下方为可滚动卡片列表 */
.start__announcements {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.announcements__header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  min-height: 29px;
  margin-bottom: var(--vt-space-4);
}

.announcements__heading {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.announcements__title {
  margin: 0;
  font-size: 18px;
  font-weight: 400;
  color: var(--vt-text-primary);
}

/* 未读数：贴在标题右侧的小计数（原版无此元素，属本仓未读追踪的可视化） */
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
  min-height: 0;
  padding-right: var(--vt-space-4);
  overflow: auto;
}

/* 原版 n-card--hoverable：卡片色 + 1px 边框 + 20px 24px 内边距 */
.announcement {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  width: 100%;
  padding: 20px 24px;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition: border-color 0.2s ease;
}

.announcement:hover {
  border-color: var(--vt-border-strong);
}

.announcement__unread {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 6px;
  height: 6px;
  background: var(--vt-primary);
  border-radius: 50%;
}

.announcement__body {
  font-size: var(--vt-font-size-base);
  line-height: 1.6;
  color: var(--vt-text-primary);
}

/* 原版 meta 行：opacity .5 —— 日期 · 发布 */
.announcement__meta {
  display: flex;
  gap: 4px;
  align-items: center;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  opacity: 0.5;
}

.announcements__source {
  flex: none;
  margin: var(--vt-space-2) 0 0;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
  text-align: right;
}

@media (max-height: 760px) {
  .announcements__header {
    margin-bottom: var(--vt-space-3);
  }
  .announcements__list {
    gap: var(--vt-space-2);
  }
  .announcement {
    gap: var(--vt-space-2);
    padding: 14px 16px;
  }
}
</style>
