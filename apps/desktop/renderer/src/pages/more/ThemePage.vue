<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NColorPicker, NIcon, NSwitch, NTag, NTooltip, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import SettingsCard from '../../components/common/SettingsCard.vue'
import AppIcon from '../../components/common/AppIcon.vue'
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
          <div class="theme-page__actions">
            <NTag size="small" :bordered="false" type="primary" class="theme-page__current">
              <template #icon
                ><NIcon :size="16"><AppIcon name="palette" /></NIcon
              ></template>
              {{ t('pages.theme.current') }}: {{ primary }}
            </NTag>
            <NButton size="small" @click="resetDefault">
              <template #icon
                ><NIcon :size="16"><AppIcon name="refresh" /></NIcon
              ></template>
              {{ t('pages.theme.resetDefault') }}
            </NButton>
          </div>
        </template>

        <!-- 原版卡内为两张嵌套 n-card：自定义颜色 / 预设颜色方案 -->
        <section class="theme-block">
          <header class="theme-block__head">
            <span class="theme-block__title">{{ t('pages.theme.customColor') }}</span>
          </header>
          <div class="theme-block__body">
            <div class="theme-row">
              <span class="theme-row__label">{{ t('pages.theme.pickColorHint') }}</span>
              <div class="theme-row__picker">
                <NColorPicker
                  v-model:value="primary"
                  :modes="['hex']"
                  :show-alpha="false"
                  size="small"
                />
              </div>
            </div>
            <div class="theme-row">
              <span class="theme-row__label">{{ t('pages.theme.grayStatusBar') }}</span>
              <NSwitch v-model:value="grayBar" />
            </div>
          </div>
        </section>

        <section class="theme-block">
          <header class="theme-block__head">
            <span class="theme-block__title">{{ t('pages.theme.presetSchemes') }}</span>
          </header>
          <div class="theme-block__body">
            <div class="swatch-row">
              <NTooltip v-for="item in PRESET_PRIMARY_COLORS" :key="item.key" trigger="hover">
                <template #trigger>
                  <button
                    type="button"
                    class="swatch"
                    :class="{
                      'swatch--active': primary.toUpperCase() === item.color.toUpperCase()
                    }"
                    :style="{ background: item.color }"
                    :aria-label="item.key"
                    @click="pick(item.color)"
                  >
                    <span
                      v-if="primary.toUpperCase() === item.color.toUpperCase()"
                      class="swatch__check"
                      >✓</span
                    >
                  </button>
                </template>
                <strong>{{ t(`pages.theme.presets.${item.key}.name`) }}</strong>
                · {{ item.color }}
                <br />
                {{ t(`pages.theme.presets.${item.key}.description`) }}
              </NTooltip>
            </div>
          </div>
        </section>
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

/* 头部动作：当前色徽章（原版 n-tag 主色 16% 底）+ 还原默认 */
.theme-page__actions {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

/* 卡内子块：嵌套 n-card（16px 标题条 + 0 16px 12px 内容） */
.theme-block {
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.theme-block + .theme-block {
  margin-top: var(--vt-space-4);
}

.theme-block__head {
  padding: var(--vt-space-3) var(--vt-space-4);
}

.theme-block__title {
  font-size: 16px;
  font-weight: 500;
  color: var(--vt-text-primary);
}

.theme-block__body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  padding: 0 var(--vt-space-4) var(--vt-space-3);
}

.theme-row {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
}

/* 原版行内标签固定 152px 列宽，控件左对齐 */
.theme-row__label {
  flex: 0 0 152px;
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
  transition:
    transform 0.3s ease,
    box-shadow 0.3s ease;
}

.swatch:hover {
  box-shadow: 0 4px 16px rgb(0 0 0 / 20%);
  transform: translateY(-4px) scale(1.05);
}

/* 选中态：原版为四周外扩 3px + 白色 ✓（24px/700） */
.swatch {
  position: relative;
  display: grid;
  place-items: center;
}

.swatch--active {
  box-shadow:
    0 0 0 3px var(--vt-bg-card),
    0 0 0 6px var(--vt-primary);
  transform: scale(1.06);
}

.swatch__check {
  font-size: 24px;
  font-weight: 400;
  line-height: 1;
  color: #fff;
  text-shadow: 0 1px 3px rgb(0 0 0 / 35%);
}
</style>
