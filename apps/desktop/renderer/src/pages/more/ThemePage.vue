<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NColorPicker, NRadio, NRadioGroup, NTooltip, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import SettingsCard from '../../components/common/SettingsCard.vue'
import { useAppStore } from '../../stores/app'
import { PRESET_PRIMARY_COLORS } from '../../theme/color'
import type { ThemeMode } from '@vamtidy/contracts'

/**
 * 主题设置（原版 theme）。
 *
 * 与原版一致：主色由用户选（默认 #FF7692），hover/pressed 由混色派生
 * （见 theme/color.ts）。预设色板规格照搬实测值：64×64、圆角 4px、
 * 悬停上浮 -4px 并放大 1.05、选中双环描边。
 */

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const theme = computed<ThemeMode>({
  get: () => appStore.theme,
  set: (value) => void appStore.setTheme(value)
})

const primary = computed<string>({
  get: () => appStore.primaryColor,
  set: (value) => pick(value)
})

/** 主色写入失败时明确提示：否则界面已变色、重启却回退，用户会以为是随机行为。 */
async function pick(color: string): Promise<void> {
  try {
    await appStore.setPrimaryColor(color)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}
</script>

<template>
  <section class="theme-page">
    <PageTitle :title="t('pages.theme.title')" :subtitle="t('pages.theme.subtitle')" />

    <div class="theme-page__body">
      <SettingsCard :title="t('pages.theme.preview')">
        <NRadioGroup v-model:value="theme">
          <div class="theme-page__modes">
            <NRadio value="dark">{{ t('pages.theme.dark') }}</NRadio>
            <NRadio value="light">{{ t('pages.theme.light') }}</NRadio>
            <NRadio value="auto">{{ t('pages.theme.auto') }}</NRadio>
          </div>
        </NRadioGroup>
      </SettingsCard>

      <SettingsCard
        :title="t('pages.theme.presetColors')"
        :hint="t('pages.theme.primaryColorHint')"
      >
        <div class="swatch-row">
          <NTooltip v-for="item in PRESET_PRIMARY_COLORS" :key="item.key" trigger="hover">
            <template #trigger>
              <button
                type="button"
                class="swatch"
                :class="{ 'swatch--active': primary.toUpperCase() === item.color.toUpperCase() }"
                :style="{ background: item.color }"
                :aria-label="item.key"
                @click="pick(item.color)"
              />
            </template>
            {{ item.key }} · {{ item.color }}
          </NTooltip>

          <div class="swatch-picker">
            <NColorPicker v-model:value="primary" :modes="['hex']" :show-alpha="false" size="small" />
          </div>
        </div>

        <!-- 派生色预览：主色 → hover → pressed，让派生规则可见 -->
        <div class="preview">
          <span class="preview__title">{{ t('pages.theme.primaryColor') }}</span>
          <div class="preview__swatches">
            <span class="preview__dot preview__dot--primary" title="primary" />
            <span class="preview__dot preview__dot--hover" title="hover" />
            <span class="preview__dot preview__dot--pressed" title="pressed" />
            <span class="preview__dot preview__dot--success" title="success" />
            <span class="preview__dot preview__dot--warning" title="warning" />
            <span class="preview__dot preview__dot--error" title="error" />
          </div>
        </div>
      </SettingsCard>
    </div>
  </section>
</template>

<style scoped>
.theme-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.theme-page__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  width: 100%;
  min-height: 0;
  overflow: auto;
}

.theme-page__body > .settings-card {
  flex: none;
}

.theme-page__modes {
  display: flex;
  gap: var(--vt-space-5);
  align-items: center;
}

.swatch-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-4);
  align-items: center;
}

/* 原版实测：64×64、圆角 4px、悬停上浮 -4px + 放大 1.05 */
.swatch {
  width: 64px;
  height: 64px;
  padding: 0;
  cursor: pointer;
  border: none;
  border-radius: var(--vt-radius-sm);
  box-shadow: 0 2px 8px rgb(0 0 0 / 10%);
  transition: transform 0.3s ease, box-shadow 0.3s ease;
}

.swatch:hover {
  box-shadow: 0 4px 16px rgb(0 0 0 / 20%);
  transform: translateY(-4px) scale(1.05);
}

/* 选中双环：内白环 + 外主色环（原版 active 态） */
.swatch--active {
  box-shadow:
    0 0 0 3px var(--vt-bg-card),
    0 0 0 6px var(--vt-primary);
  transform: scale(1.06);
}

.swatch-picker {
  flex: none;
  width: 64px;
}

.preview {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  margin-top: var(--vt-space-4);
  padding: var(--vt-space-3);
  background: var(--vt-bg-sunken);
  border-radius: var(--vt-radius-sm);
}

.preview__title {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.preview__swatches {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
}

.preview__dot {
  width: 40px;
  height: 40px;
  border-radius: var(--vt-radius-sm);
}

.preview__dot--primary {
  background: var(--vt-primary);
}

.preview__dot--hover {
  background: var(--vt-primary-hover);
}

.preview__dot--pressed {
  background: var(--vt-primary-pressed);
}

.preview__dot--success {
  background: var(--vt-success);
}

.preview__dot--warning {
  background: var(--vt-warning);
}

.preview__dot--error {
  background: var(--vt-error);
}
</style>
