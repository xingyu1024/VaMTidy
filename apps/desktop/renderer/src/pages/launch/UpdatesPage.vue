<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingsCard from '../../components/common/SettingsCard.vue'
import { api } from '../../api'
import type { AppVersions, ReleaseInfo } from '@vamtidy/contracts'

/**
 * 更新。
 *
 * 视觉按 1.2.2 实测版本块重做：版本对（当前 / 最新）为字段行，
 * 检查结果为一条状态行（成功=绿、信息=主色、失败=红），
 * 更新说明为等宽正文（12px、行高 1.6）。
 */

const { t } = useI18n()

const versions = ref<AppVersions | null>(null)
const checking = ref(false)
const release = ref<ReleaseInfo | null>(null)
const error = ref('')

async function check(): Promise<void> {
  checking.value = true
  error.value = ''
  try {
    release.value = (await api.app.checkNewVersion()) as ReleaseInfo | null
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    release.value = null
  } finally {
    checking.value = false
  }
}

onMounted(async () => {
  versions.value = (await api.app.versions()) as AppVersions
})

/**
 * 顶部「GitHub 发布页」链接：出站白名单只允许 api.github.com，
 * 因此不打开外部页面，改为就地拉取发布说明（与原版「临时展示发布页内容」一致）。
 */
function openReleasePage(): void {
  void check()
}
</script>

<template>
  <section class="updates-page">
    <!-- 原版 updates-container 为 40px 内边距、无大标题（标题在侧栏）；
         h1 仍保留（E2E 与无障碍按 h1 找页面标题），字号按原版 version-header 22px 呈现 -->
    <h1 class="updates-page__title">{{ t('pages.updates.title') }}</h1>
    <div class="updates-page__body">
      <p class="updates-hint">
        {{ t('pages.updates.githubHint') }}
        <button type="button" class="updates-link" @click="openReleasePage">
          {{ t('pages.updates.githubLink') }}
        </button>
      </p>

      <SettingsCard :title="t('pages.updates.versions')">
        <p class="updates-github-link">
          <button type="button" class="updates-link" :disabled="checking" @click="check">
            {{ checking ? t('common.loading') : t('pages.updates.viewOnGithub') }}
          </button>
        </p>
        <div class="updates-row">
          <span class="updates-row__label">{{ t('pages.updates.currentVersion') }}</span>
          <span class="updates-row__value vt-num">{{ versions?.app ?? '—' }}</span>
        </div>
        <div class="updates-row">
          <span class="updates-row__label">{{ t('pages.updates.latestVersion') }}</span>
          <span class="updates-row__value vt-num">{{ release?.version ?? '—' }}</span>
        </div>

        <!-- 状态行：三种结果同一位置，避免 Alert 堆叠 -->
        <div v-if="checking" class="updates-status updates-status--muted">
          <span class="updates-status__dot"></span>
          {{ t('common.loading') }}
        </div>
        <div v-else-if="error" class="updates-status updates-status--error">
          <span class="updates-status__dot"></span>
          {{ t('pages.updates.checkFailed') }}：{{ error }}
        </div>
        <div v-else-if="release && !release.isNewer" class="updates-status updates-status--ok">
          <span class="updates-status__dot"></span>
          {{ t('pages.updates.upToDate') }}
        </div>
        <div v-else-if="release" class="updates-status updates-status--info">
          <span class="updates-status__dot"></span>
          {{ release.name }} — {{ release.publishedAt }}
        </div>
      </SettingsCard>

      <SettingsCard v-if="release?.notes" :title="t('pages.updates.releaseNotes')">
        <pre class="updates-notes">{{ release.notes }}</pre>
      </SettingsCard>
    </div>
  </section>
</template>

<style scoped>
/* 原版 updates-container：padding 40px，内容宽 900（外层 980） */
.updates-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
  padding: 16px 16px 0;
}

/* 原版 version-header h2：22px/700 */
.updates-page__title {
  flex: none;
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  color: var(--vt-text-primary);
}

.updates-page__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  width: 100%;
  min-height: 0;
  overflow: auto;
}

.updates-hint {
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.7;
  color: var(--vt-text-secondary);
}

.updates-link {
  padding: 0;
  font: inherit;
  color: var(--vt-primary-text);
  cursor: pointer;
  background: transparent;
  border: 0;
}

.updates-link:hover {
  text-decoration: underline;
}

.updates-github-link {
  margin: 0 0 var(--vt-space-2);
  font-size: var(--vt-font-size-base);
}

.updates-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.updates-row {
  display: flex;
  gap: var(--vt-space-4);
  align-items: baseline;
  justify-content: space-between;
  padding: var(--vt-space-2) 0;
  border-bottom: 1px solid var(--vt-divider);
}

.updates-row:first-child {
  padding-top: 0;
}

.updates-row__label {
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-tertiary);
}

.updates-row__value {
  font-size: var(--vt-font-size-lg);
}

/* 状态行：小圆点 + 文案，一行内说明结果 */
.updates-status {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-top: var(--vt-space-3);
  padding: var(--vt-space-2) var(--vt-space-3);
  font-size: var(--vt-font-size-md);
  line-height: 1.5;
  border-radius: var(--vt-radius-sm);
}

.updates-status__dot {
  flex: none;
  width: 6px;
  height: 6px;
  background: currentcolor;
  border-radius: 50%;
}

.updates-status--muted {
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-hover);
}

.updates-status--ok {
  color: var(--vt-success);
  background: color-mix(in srgb, var(--vt-success) 12%, transparent);
}

.updates-status--info {
  color: var(--vt-info);
  background: color-mix(in srgb, var(--vt-info) 12%, transparent);
}

.updates-status--error {
  color: var(--vt-error);
  background: color-mix(in srgb, var(--vt-error) 12%, transparent);
}

.updates-notes {
  margin: 0;
  overflow: auto;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  line-height: 1.6;
  color: var(--vt-text-secondary);
  white-space: pre-wrap;
}
</style>
