<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NColorPicker, NSwitch, NTooltip, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import SettingsCard from '../../components/common/SettingsCard.vue'
import { useAppStore } from '../../stores/app'
import { DEFAULT_PRIMARY, PRESET_PRIMARY_COLORS } from '../../theme/color'

/**
 * 个性化设置（原版 theme）。
 *
 * 对齐原版 1.2.2 实测结构：单张「主题色配置」卡，头部右侧「当前: #RRGGBB」
 * 徽章 + 「还原默认」；卡内两块——「自定义颜色」（取色器 + 底部状态栏灰色
 * 背景开关）与「预设颜色方案」（10 色板，64×64、圆角 4px、悬停上浮 -4px
 * 放大 1.05、选中双环）。明暗切换放在顶栏太阳图标（见 ShellLayout），
 * 与原版一致，本页不再放深浅色 radio。
 *
 * 主色 hover/pressed 由混色派生（见 theme/color.ts）。
 */

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const primary = computed<string>({
  get: () => appStore.primaryColor,
  set: (value) => pick(value)
})

const grayBar = computed<boolean>({
  get: () => appStore.statusBarGray,
  set: (value) => void appStore.setStatusBarGray(value)
})

/** 主色写入失败时明确提示：否则界面已变色、重启却回退，用户会以为是随机行为。 */
async function pick(color: string): Promise<void> {
  try {
    await appStore.setPrimaryColor(color)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function resetDefault(): void {
  void pick(DEFAULT_PRIMARY)
}
</script>

<template>
  <section class="theme-page">
    <PageTitle :title="t('pages.theme.title')" />

    <div class="theme-page__body">
      <SettingsCard :title="t('pages.theme.colorConfig')">
        <template #actions>
          <span class="theme-page__current">{{ t('pages.theme.current') }}: {{ primary }}</span>
          <NButton size="small" quaternary @click="resetDefault">
            {{ t('pages.theme.resetDefault') }}
          </NButton>
        </template>

        <div class="theme-block">
          <h4 class="theme-block__title">{{ t('pages.theme.customColor') }}</h4>
          <div class="theme-row">
            <span class="theme-row__label">{{ t('pages.theme.pickColorHint') }}</span>
            <div class="theme-row__picker">
              <NColorPicker v-model:value="primary" :modes="['hex']" :show-alpha="false" size="small" />
            </div>
          </div>
          <div class="theme-row">
            <span class="theme-row__label">{{ t('pages.theme.grayStatusBar') }}</span>
            <NSwitch v-model:value="grayBar" />
          </div>
        </div>

        <div class="theme-block">
          <h4 class="theme-block__title">{{ t('pages.theme.presetSchemes') }}</h4>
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

/* 头部「当前: #RRGGBB」徽章：主色 12% 底 + 主色字 */
.theme-page__current {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  font-size: var(--vt-font-size-sm);
  font-weight: 600;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 12%, transparent);
  border-radius: var(--vt-radius-sm);
}

/* 卡内子块：自定义颜色 / 预设颜色方案，各带 1px 边框（原版嵌套小卡） */
.theme-block {
  padding: var(--vt-space-3) var(--vt-space-4);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.theme-block + .theme-block {
  margin-top: var(--vt-space-3);
}

.theme-block__title {
  margin: 0 0 var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-primary);
}

.theme-row {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
}

.theme-row + .theme-row {
  margin-top: var(--vt-space-3);
}

.theme-row__label {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

/* 取色器收成紧凑输入（原版为一小段色块 + hex，而非整行宽条） */
.theme-row__picker {
  flex: none;
  width: 160px;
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
</style>