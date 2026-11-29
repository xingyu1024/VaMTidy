<script setup lang="ts">
import { NIcon } from 'naive-ui'
import AppIcon from './AppIcon.vue'

/**
 * Bootstrap 阶段（更新 / 安全检查 / 恢复）的共用外壳。
 *
 * 视觉与 HelloPage 同源：主色光斑氛围底 + 居中卡片 + 品牌标 + 状态图标，
 * 状态图标按语气着色（warning / error / info）。原版这些阶段是整屏提示，
 * 本仓三个页面结构一致，抽出来避免三份重复样式。
 */
withDefaults(
  defineProps<{
    /** 卡片标题（渲染为 h1，E2E 依赖它） */
    title: string
    /** 说明文案 */
    hint: string
    /** 状态语气，决定图标配色 */
    tone?: 'warning' | 'error' | 'info'
    /** 状态图标名 */
    icon?: 'refresh' | 'info' | 'symlink'
  }>(),
  { tone: 'warning', icon: 'info' }
)
</script>

<template>
  <div class="bootstrap">
    <div class="bootstrap__glow" aria-hidden="true"></div>

    <div class="bootstrap__card">
      <div class="bootstrap__brand">
        <span class="bootstrap__brand-mark">VT</span>
        <span class="bootstrap__brand-text">VaMTidy</span>
      </div>

      <div class="bootstrap__status" :class="`bootstrap__status--${tone}`" aria-hidden="true">
        <NIcon size="28"><AppIcon :name="icon" /></NIcon>
      </div>

      <h1 class="bootstrap__title">{{ title }}</h1>
      <p class="bootstrap__hint">{{ hint }}</p>

      <div class="bootstrap__extra">
        <slot />
      </div>

      <div class="bootstrap__actions">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.bootstrap {
  position: relative;
  display: grid;
  place-items: center;
  height: 100vh;
  overflow: hidden;
  background: var(--vt-bg-base);
}

/* 原版背景光斑：250px 圆、blur 400px、主色 */
.bootstrap__glow {
  position: absolute;
  top: -100px;
  left: 0;
  width: 250px;
  height: 250px;
  pointer-events: none;
  background: var(--vt-primary);
  border-radius: 100%;
  filter: blur(400px);
}

.bootstrap__card {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: min(520px, 92vw);
  padding: 32px;
  background: var(--vt-bg-card);
  border-radius: var(--vt-radius-lg);
  box-shadow: var(--vt-shadow-lg);
}

.bootstrap__brand {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-bottom: var(--vt-space-5);
}

.bootstrap__brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  font-size: 11px;
  font-weight: 700;
  color: var(--vt-on-primary);
  background: var(--vt-primary);
  border-radius: var(--vt-radius-sm);
}

.bootstrap__brand-text {
  font-size: var(--vt-font-size-xl);
  font-weight: 600;
  letter-spacing: 0.02em;
}

/* 状态图标：40px 圆角 10px 底（与 KPI 图标同一规格） */
.bootstrap__status {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin-bottom: var(--vt-space-4);
  border-radius: var(--vt-radius-xl);
}

.bootstrap__status--warning {
  color: var(--vt-warning);
  background: color-mix(in srgb, var(--vt-warning) 14%, transparent);
}

.bootstrap__status--error {
  color: var(--vt-error);
  background: color-mix(in srgb, var(--vt-error) 14%, transparent);
}

.bootstrap__status--info {
  color: var(--vt-info);
  background: color-mix(in srgb, var(--vt-info) 14%, transparent);
}

.bootstrap__title {
  margin: 0 0 var(--vt-space-2);
  font-size: 20px;
  font-weight: 650;
}

.bootstrap__hint {
  margin: 0 0 var(--vt-space-4);
  font-size: var(--vt-font-size-lg);
  line-height: 1.6;
  color: var(--vt-text-secondary);
}

.bootstrap__extra:empty {
  display: none;
}

.bootstrap__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  margin-top: var(--vt-space-2);
}
</style>
