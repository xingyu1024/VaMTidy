<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NIcon } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import type { AppVersions } from '@vamtidy/contracts'

/**
 * 游戏本体信息。
 *
 * 视觉按 1.2.2 实测卡体系重做：分组卡片（圆角 4px）+ 字段行
 * （标签 13px 次要色 / 值 14px），替代 Naive 的 bordered Descriptions，
 * 避免表格线带来的「后台表格」观感。
 */

const { t } = useI18n()
const appStore = useAppStore()
const versions = ref<AppVersions | null>(null)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

onMounted(async () => {
  versions.value = (await api.app.versions()) as AppVersions
})
</script>

<template>
  <section class="body-page">
    <PageTitle :title="t('pages.gameBody.title')" :subtitle="t('pages.gameBody.subtitle')" />

    <div class="body-page__body">
      <Panel v-if="versions" :title="t('pages.gameBody.environment')">
        <div class="info-card__rows">
          <div class="info-row">
            <span class="info-row__label">{{ t('pages.gameBody.version') }}</span>
            <span class="info-row__value vt-num">{{ versions.app }}</span>
          </div>
          <div class="info-row">
            <span class="info-row__label">{{ t('pages.about.electron') }}</span>
            <span class="info-row__value vt-num">{{ versions.electron }}</span>
          </div>
          <div class="info-row">
            <span class="info-row__label">{{ t('pages.about.chrome') }}</span>
            <span class="info-row__value vt-num">{{ versions.chrome }}</span>
          </div>
          <div class="info-row">
            <span class="info-row__label">{{ t('pages.setting.library') }}</span>
            <span class="info-row__value" :class="{ 'info-row__value--muted': !hasRoot }">
              {{ appStore.activeGameRoot || t('pages.gameBody.notDetected') }}
            </span>
          </div>
        </div>
      </Panel>

      <EmptyState v-else :description="t('common.loading')" />

      <Panel :title="t('pages.gameBody.plugins')">
        <div class="info-card__empty">
          <span class="info-card__empty-icon">
            <NIcon size="20"><AppIcon name="symlink" /></NIcon>
          </span>
          <span class="info-card__empty-text">{{ t('common.empty') }}</span>
        </div>
      </Panel>
    </div>
  </section>
</template>

<style scoped>
.body-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.body-page__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-height: 0;
  overflow: auto;
}

.info-card__rows {
  display: flex;
  flex-direction: column;
}

.info-row {
  display: flex;
  gap: var(--vt-space-4);
  align-items: baseline;
  padding: var(--vt-space-2-5) var(--vt-space-4);
  border-bottom: 1px solid var(--vt-divider);
}

/* 首尾行贴齐面板边（Panel 已给标题条分隔线，这里不再叠内边距） */
.info-row:last-child {
  border-bottom: none;
}

.info-row__label {
  flex: 0 0 140px;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}

.info-row__value {
  flex: 1;
  min-width: 0;
  font-size: var(--vt-font-size-lg);
  word-break: break-all;
}

.info-row__value--muted {
  color: var(--vt-text-tertiary);
}

.info-card__empty {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  color: var(--vt-text-tertiary);
}

.info-card__empty-icon {
  display: flex;
  align-items: center;
}

.info-card__empty-text {
  font-size: var(--vt-font-size-md);
}
</style>
