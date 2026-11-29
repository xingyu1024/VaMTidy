<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import PageTitle from '../../components/common/PageTitle.vue'
import SettingsCard from '../../components/common/SettingsCard.vue'
import { api } from '../../api'
import type { AppVersions } from '@vamtidy/contracts'

/**
 * 关于。
 *
 * 视觉按 1.2.2 实测表单卡重做：版本字段为「标签左 / 值右」行，
 * 合规说明为正文段（14px、行高 1.7）。
 */

const { t } = useI18n()
const versions = ref<AppVersions | null>(null)

onMounted(async () => {
  versions.value = (await api.app.versions()) as AppVersions
})
</script>

<template>
  <section class="about-page">
    <PageTitle :title="t('pages.about.title')" :subtitle="t('pages.about.subtitle')" />

    <div class="about-page__body">
      <SettingsCard :title="t('pages.about.versions')">
        <div class="about-row">
          <span class="about-row__label">{{ t('pages.about.appVersion') }}</span>
          <span class="about-row__value vt-num">{{ versions?.app ?? '—' }}</span>
        </div>
        <div class="about-row">
          <span class="about-row__label">{{ t('pages.about.electron') }}</span>
          <span class="about-row__value vt-num">{{ versions?.electron ?? '—' }}</span>
        </div>
        <div class="about-row">
          <span class="about-row__label">{{ t('pages.about.chrome') }}</span>
          <span class="about-row__value vt-num">{{ versions?.chrome ?? '—' }}</span>
        </div>
        <div class="about-row">
          <span class="about-row__label">{{ t('pages.about.node') }}</span>
          <span class="about-row__value vt-num">{{ versions?.node ?? '—' }}</span>
        </div>
      </SettingsCard>

      <SettingsCard :title="t('pages.about.compliance')">
        <p class="about-compliance">{{ t('pages.about.complianceText') }}</p>
      </SettingsCard>
    </div>
  </section>
</template>

<style scoped>
.about-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.about-page__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  width: 100%;
  min-height: 0;
  overflow: auto;
}

.about-row {
  display: flex;
  gap: var(--vt-space-4);
  align-items: baseline;
  justify-content: space-between;
  padding: var(--vt-space-2) 0;
  border-bottom: 1px solid var(--vt-divider);
}

.about-row:first-child {
  padding-top: 0;
}

.about-row:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.about-row__label {
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-tertiary);
}

.about-row__value {
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-primary);
}

.about-compliance {
  margin: 0;
  font-size: var(--vt-font-size-lg);
  line-height: 1.7;
  color: var(--vt-text-secondary);
}
</style>
