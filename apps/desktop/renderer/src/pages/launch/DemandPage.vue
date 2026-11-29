<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NSwitch } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'

/**
 * 依赖管理。
 *
 * 视觉按 1.2.2 实测 KPI 卡重做（40px 图标圆、23px 数值）+
 * 待处理清单空态。依赖扫描在能力层实现前保持 0，不伪造数据。
 */

const { t } = useI18n()
const appStore = useAppStore()

const onlyMissing = ref(true)
const scanning = ref(false)
const scanned = ref(false)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))
const missingCount = ref(0)
const satisfiedCount = ref(0)

const kpis = computed(() => [
  {
    key: 'missing',
    label: t('pages.demand.missing'),
    value: String(missingCount.value),
    icon: 'symlink' as const,
    tone: 'warn' as const
  },
  {
    key: 'satisfied',
    label: t('pages.demand.satisfied'),
    value: String(satisfiedCount.value),
    icon: 'cube' as const,
    tone: 'ok' as const
  }
])

async function scan(): Promise<void> {
  scanning.value = true
  try {
    // 依赖扫描在依赖域轮次实现；此处明确保持 0 而非伪造数据
    await new Promise((resolve) => setTimeout(resolve, 300))
    scanned.value = true
    missingCount.value = 0
    satisfiedCount.value = 0
  } finally {
    scanning.value = false
  }
}
</script>

<template>
  <section class="demand-page">
    <PageTitle :title="t('pages.demand.title')" :subtitle="t('pages.demand.subtitle')">
      <template #actions>
        <label class="demand-page__toggle">
          <NSwitch v-model:value="onlyMissing" size="small" />
          <span>{{ t('pages.demand.onlyMissing') }}</span>
        </label>
        <NButton type="primary" size="small" :loading="scanning" :disabled="!hasRoot" @click="scan">
          {{ t('pages.demand.scan') }}
        </NButton>
      </template>
    </PageTitle>

    <div class="demand-page__body">
      <div class="demand-page__kpis">
        <div
          v-for="kpi in kpis"
          :key="kpi.key"
          class="demand-kpi"
          :class="`demand-kpi--${kpi.tone}`"
        >
          <span class="demand-kpi__icon">
            <NIcon size="20"><AppIcon :name="kpi.icon" /></NIcon>
          </span>
          <div class="demand-kpi__body">
            <span class="demand-kpi__label">{{ kpi.label }}</span>
            <span class="demand-kpi__value vt-num">{{ kpi.value }}</span>
          </div>
        </div>
      </div>

      <div class="demand-page__list">
        <EmptyState
          v-if="!hasRoot"
          :description="t('pages.start.noRoot')"
          :hint="t('pages.sweep.needRootHint')"
        />
        <EmptyState
          v-else-if="!scanned"
          :description="t('common.empty')"
          :hint="t('pages.demand.subtitle')"
        >
          <template #action>
            <NButton type="primary" :loading="scanning" @click="scan">
              {{ t('pages.demand.scan') }}
            </NButton>
          </template>
        </EmptyState>
        <EmptyState
          v-else
          :description="t('pages.demand.satisfied')"
          :hint="t('pages.download.depsEmptyHint')"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.demand-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.demand-page__toggle {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
  cursor: pointer;
}

.demand-page__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-height: 0;
}

.demand-page__kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--vt-space-3);
}

/* KPI 卡：40px 图标圆（圆角 10px）+ 23px 数值 */
.demand-kpi {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: var(--vt-space-3) var(--vt-space-4);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.demand-kpi__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--vt-radius-xl);
}

.demand-kpi--warn .demand-kpi__icon {
  color: var(--vt-warning);
  background: color-mix(in srgb, var(--vt-warning) 14%, transparent);
}

.demand-kpi--ok .demand-kpi__icon {
  color: var(--vt-success);
  background: color-mix(in srgb, var(--vt-success) 14%, transparent);
}

.demand-kpi__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.demand-kpi__label {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.demand-kpi__value {
  font-size: var(--vt-font-size-3xl);
  font-weight: 650;
  line-height: 1.2;
}

.demand-page__list {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}
</style>
