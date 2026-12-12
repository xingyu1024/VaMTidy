<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NButton, NIcon } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import SettingsCard from '../../components/common/SettingsCard.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { api } from '../../api'
import type { AppVersions } from '@vamtidy/contracts'

/**
 * 关于（原版 about）。
 *
 * 对齐原版 1.2.2 实测结构：「软件信息」卡（标识 + 名称 + 当前版本徽章 +
 * 检查更新）、「功能亮点」六宫格（3×2 磁贴，图标 + 标题 + 说明）、合规说明。
 * 原版「赞助支持」按 D-09 不实现；GitHub 主页入口因出站白名单不含
 * github.com 不放（D-23）。功能说明为自主撰写。
 */

const { t } = useI18n()
const router = useRouter()
const versions = ref<AppVersions | null>(null)

const FEATURES = [
  { key: 'demand', icon: 'symlink' },
  { key: 'library', icon: 'folder' },
  { key: 'download', icon: 'download' },
  { key: 'preset', icon: 'preset' },
  { key: 'collection', icon: 'collection' },
  { key: 'statistics', icon: 'chart' }
] as const

onMounted(async () => {
  versions.value = (await api.app.versions()) as AppVersions
})
</script>

<template>
  <section class="about-page">
    <PageTitle :title="t('pages.about.title')" />

    <div class="about-page__body">
      <!-- 软件信息：左「应用标识 + 名称 + 当前版本徽章」，右「作者 + 身份」，
           底部两个动作按钮（原版结构；GitHub 入口受白名单约束不进本仓，D-23） -->
      <SettingsCard :title="t('pages.about.softwareInfo')">
        <div class="about-soft">
          <div class="about-soft__item">
            <span class="about-soft__mark">VT</span>
            <div class="about-soft__meta">
              <div class="about-soft__name-row">
                <span class="about-soft__name">VaMTidy</span>
              </div>
              <div class="about-soft__name-row">
                <span class="about-soft__ver">{{ t('pages.about.currentVersion') }}</span>
                <span class="about-soft__badge vt-num">{{ versions?.app ?? '—' }}</span>
              </div>
            </div>
          </div>
          <div class="about-soft__item">
            <span class="about-soft__avatar">VA</span>
            <div class="about-soft__meta">
              <span class="about-soft__name">VaMTidy</span>
              <span class="about-soft__ver">{{ t('pages.about.authorRole') }}</span>
            </div>
          </div>
        </div>
        <div class="about-soft__actions">
          <NButton size="small" @click="router.push('/launch/updates')">
            <template #icon
              ><NIcon><AppIcon name="refresh" /></NIcon
            ></template>
            {{ t('pages.about.checkUpdate') }}
          </NButton>
        </div>
      </SettingsCard>

      <SettingsCard :title="t('pages.about.highlights')">
        <div class="about-features">
          <article v-for="f in FEATURES" :key="f.key" class="about-feature">
            <NIcon size="22" class="about-feature__icon"><AppIcon :name="f.icon" /></NIcon>
            <h4 class="about-feature__title">{{ t(`pages.about.features.${f.key}.title`) }}</h4>
            <p class="about-feature__desc">{{ t(`pages.about.features.${f.key}.desc`) }}</p>
          </article>
        </div>
      </SettingsCard>

      <SettingsCard :title="t('pages.about.legal')">
        <p class="about-compliance">{{ t('pages.about.complianceText') }}</p>
        <p class="about-compliance about-compliance--muted">{{ t('pages.about.copyright') }}</p>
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

/*
 * 关键：纵向 flex 的滚动容器里，子项默认 `flex-shrink: 1`。
 * 窗口变矮时会压缩卡片，而卡片自身 `overflow: hidden` 把内容裁掉
 * （实测 1100×600：功能亮点卡 204px、网格内容 260px，底部直接看不见）。
 * 卡片保持内容高度，滚动交给容器。
 */
.about-page__body > :deep(.settings-card) {
  flex: none;
}

/* 软件信息：左应用、右作者，各 32-48px 标识 + 两行文字 */
.about-soft {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-6);
  align-items: center;
}

.about-soft__item {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.about-soft__avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 48px;
  height: 48px;
  font-size: 15px;
  font-weight: 400;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--vt-primary) 32%, transparent);
  border-radius: var(--vt-radius-lg);
}

.about-soft__mark {
  display: grid;
  flex: none;
  place-items: center;
  width: 48px;
  height: 48px;
  font-size: 18px;
  font-weight: 400;
  color: var(--vt-on-primary);
  background: var(--vt-primary);
  border-radius: var(--vt-radius-md);
}

.about-soft__meta {
  min-width: 0;
}

.about-soft__name-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.about-soft__name {
  font-size: var(--vt-font-size-xl);
  font-weight: 400;
}

.about-soft__ver {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.about-soft__badge {
  padding: 2px 8px;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
  border-radius: var(--vt-radius-sm);
}

.about-soft__tagline {
  margin: var(--vt-space-1) 0 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.about-soft__actions {
  display: flex;
  gap: var(--vt-space-2);
  margin-top: var(--vt-space-3);
}

/* 功能亮点六宫格：3 列磁贴 */
.about-features {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--vt-space-3);
}

.about-feature {
  padding: var(--vt-space-4);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.about-feature__icon {
  color: var(--vt-text-secondary);
}

.about-feature__title {
  margin: var(--vt-space-2) 0 var(--vt-space-1);
  font-size: var(--vt-font-size-md);
  font-weight: 400;
}

.about-feature__desc {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.6;
  color: var(--vt-text-tertiary);
}

.about-compliance {
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.7;
  color: var(--vt-text-secondary);
}

.about-compliance--muted {
  margin-top: var(--vt-space-2);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
