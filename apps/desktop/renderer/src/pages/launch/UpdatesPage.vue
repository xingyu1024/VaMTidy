<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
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
  <!-- 原版 updates-container：padding 40、无页标题、无卡片；内容为说明行 + 大版本号 + 链接 -->
  <section class="updates-page">
    <h1 class="updates-page__title">{{ t('pages.updates.title') }}</h1>
    <div class="updates-page__body">
      <p class="updates-hint">
        {{ t('pages.updates.githubHint') }}
        <button type="button" class="updates-link" @click="openReleasePage">
          {{ t('pages.updates.githubLink') }}
        </button>
      </p>

      <!-- 原版 version-header：22px/700 的版本号 -->
      <h2 class="updates-version vt-num">
        {{ release?.version ? `v${release.version}` : versions?.app ? `v${versions.app}` : '—' }}
      </h2>

      <p class="updates-github-link">
        <button type="button" class="updates-link" :disabled="checking" @click="check">
          {{ checking ? t('common.loading') : t('pages.updates.viewOnGithub') }}
        </button>
      </p>

      <p v-if="error" class="updates-status updates-status--error">{{ error }}</p>
      <p v-else-if="release && !release.isNewer" class="updates-status updates-status--ok">
        {{ t('pages.updates.upToDate') }}
      </p>
      <p v-else-if="release" class="updates-status updates-status--info">
        {{ release.name }} — {{ release.publishedAt }}
      </p>

      <pre v-if="release?.notes" class="updates-notes">{{ release.notes }}</pre>
    </div>
  </section>
</template>

<style scoped>
/* 原版 updates-container：padding 40px；说明行 14px、版本号 22px/700、链接主色 */
.updates-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  padding: 40px;
  overflow: auto;
}

/* 标题在侧栏，这里视觉隐藏（保留 h1 供无障碍与 E2E） */
.updates-page__title {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.updates-page__body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  width: 100%;
  max-width: 900px;
}

.updates-hint {
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.updates-version {
  margin: var(--vt-space-2) 0 0;
  font-size: 22px;
  font-weight: 400;
  color: var(--vt-text-primary);
}

.updates-github-link {
  margin: 0;
}

.updates-link {
  padding: 0;
  font: inherit;
  font-size: var(--vt-font-size-md);
  color: var(--vt-primary-text);
  cursor: pointer;
  background: none;
  border: none;
}

.updates-link:disabled {
  cursor: default;
  opacity: 0.6;
}

.updates-status {
  margin: 0;
  font-size: var(--vt-font-size-md);
}

.updates-status--ok {
  color: var(--vt-success);
}

.updates-status--error {
  color: var(--vt-error);
}

.updates-status--info {
  color: var(--vt-text-secondary);
}

.updates-notes {
  max-height: 420px;
  margin: 0;
  padding: 12px 16px;
  overflow: auto;
  font-family: var(--vt-font-mono, ui-monospace, monospace);
  font-size: var(--vt-font-size-sm);
  white-space: pre-wrap;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}
</style>
