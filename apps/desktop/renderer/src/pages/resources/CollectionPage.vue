<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NInput } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'

/**
 * 收藏夹。
 *
 * 视觉按 1.2.2 实测 collection-card 重做：卡片圆角 8px、悬停主色边框、
 * 名称 14px/600、计数徽章。新建入口在标题右侧。
 *
 * 收藏夹持久化尚未实现，新建只在内存中（本轮 UI 重设计不改数据层）。
 */

const { t } = useI18n()
const appStore = useAppStore()

interface Collection {
  id: string
  name: string
  count: number
}

const collections = ref<Collection[]>([])
const newName = ref('')

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

function create(): void {
  const name = newName.value.trim()
  if (!name) return
  collections.value.push({ id: `c-${Date.now()}`, name, count: 0 })
  newName.value = ''
}
</script>

<template>
  <section class="collection-page">
    <PageTitle :title="t('pages.collection.title')" :subtitle="t('pages.collection.subtitle')" />

    <!-- 工具栏面板：新建入口收进带边框的卡片（原版列表页都是这个结构） -->
    <Panel class="collection-page__toolbar">
      <div class="collection-page__toolbar-inner">
        <NInput
          v-model:value="newName"
          :placeholder="t('pages.collection.namePlaceholder')"
          size="small"
          class="collection-page__input"
          @keyup.enter="create"
        />
        <NButton type="primary" size="small" @click="create">
          {{ t('pages.collection.create') }}
        </NButton>
      </div>
    </Panel>

    <Panel class="collection-page__body" padded>
      <div v-if="!hasRoot" class="collection-page__empty">
        <EmptyState :description="t('pages.start.noRoot')" :hint="t('pages.sweep.needRootHint')" />
      </div>

      <div v-else-if="collections.length > 0" class="collection-grid">
        <article v-for="item in collections" :key="item.id" class="collection-card" tabindex="0">
          <div class="collection-card__head">
            <span class="collection-card__icon">
              <NIcon size="18"><AppIcon name="collection" /></NIcon>
            </span>
            <span class="collection-card__name">{{ item.name }}</span>
          </div>
          <div class="collection-card__meta">
            <span class="collection-card__count vt-num">{{ item.count }}</span>
            <span class="collection-card__label">{{ t('common.total', { n: item.count }) }}</span>
          </div>
        </article>
      </div>

      <div v-else class="collection-page__empty">
        <EmptyState
          :description="t('pages.collection.empty')"
          :hint="t('pages.collection.addItems')"
        />
      </div>
    </Panel>
  </section>
</template>

<style scoped>
.collection-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.collection-page__input {
  width: 240px;
}

.collection-page__toolbar {
  flex: none;
}

.collection-page__toolbar-inner {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  padding: var(--vt-space-2) var(--vt-space-4);
}

.collection-page__body {
  flex: 1;
  overflow: auto;
}

.collection-page__empty {
  display: grid;
  place-items: center;
  min-height: 320px;
}

.collection-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: var(--vt-space-3);
}

/* 原版 collection-card：圆角 8px、悬停主色边框 */
.collection-card {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding: var(--vt-space-4);
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-lg);
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.collection-card:hover {
  border-color: var(--vt-primary-text);
  box-shadow: var(--vt-shadow-md);
}

.collection-card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

.collection-card__head {
  display: flex;
  gap: var(--vt-space-2-5);
  align-items: center;
  min-width: 0;
}

.collection-card__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  border-radius: var(--vt-radius-lg);
}

.collection-card__name {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-card__meta {
  display: flex;
  gap: var(--vt-space-1);
  align-items: baseline;
}

.collection-card__count {
  font-size: var(--vt-font-size-2xl);
  font-weight: 700;
  line-height: 1;
}

.collection-card__label {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
