<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NTag } from 'naive-ui'
import type { ClothingInsights } from '@vamtidy/contracts'
import EmptyState from '../common/EmptyState.vue'
import { formatBytes } from '../../utils/format'

/**
 * C-3…C-7 的只读结果视图。
 *
 * 独立组件是为了让 ClothingPage 不再膨胀：页面只负责选标签/取数，
 * 这里只管渲染重复组、预设图、材质覆盖和体积归因。
 */
const props = defineProps<{
  mode: 'duplicates' | 'texture' | 'presets' | 'size'
  insights: ClothingInsights | null
  loading: boolean
}>()

const emit = defineEmits<{ 'open-match': [name: string] }>()

const { t } = useI18n()
const expandedGroup = ref<string | null>(null)
const expandedPreset = ref<string | null>(null)

const texturesWithMatches = computed(
  () => props.insights?.textures.filter((entry) => entry.matches.length > 0) ?? []
)

function dirName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? path
}

function toggleGroup(key: string): void {
  expandedGroup.value = expandedGroup.value === key ? null : key
}

function togglePreset(key: string): void {
  expandedPreset.value = expandedPreset.value === key ? null : key
}

function usageLabel(count: number | undefined): string {
  if (typeof count !== 'number') return t('pages.clothing.usageUnknown')
  return count === 0 ? t('pages.clothing.unused') : t('pages.clothing.used', { n: count })
}
</script>

<template>
  <div class="ci">
    <div v-if="props.loading && !props.insights" class="ci__loading">
      {{ t('pages.clothing.insightsLoading') }}
    </div>

    <EmptyState
      v-else-if="!props.insights"
      :description="t('pages.clothing.insightsEmpty')"
      :hint="t('pages.clothing.insightsEmptyHint')"
    />

    <template v-else-if="props.mode === 'duplicates'">
      <div class="ci__summary">
        <span>{{
          t('pages.clothing.duplicateGroups', { n: props.insights.duplicateSummary.groups })
        }}</span>
        <span>{{
          t('pages.clothing.duplicateExtra', { n: props.insights.duplicateSummary.extraEntries })
        }}</span>
        <span>{{
          t('pages.clothing.duplicateSamePackage', {
            n: props.insights.duplicateSummary.samePackageGroups
          })
        }}</span>
      </div>
      <p class="ci__hint">{{ t('pages.clothing.duplicateHint') }}</p>

      <EmptyState
        v-if="props.insights.duplicates.length === 0"
        :description="t('pages.clothing.noDuplicates')"
      />

      <div v-for="group in props.insights.duplicates" :key="group.uidKey" class="ci__group">
        <button type="button" class="ci__group-head" @click="toggleGroup(group.uidKey)">
          <span class="ci__name">{{ group.uid }}</span>
          <span class="ci__meta">
            <NTag v-if="group.uidVariants.length > 1" size="tiny" :bordered="false">
              {{ t('pages.clothing.caseVariants', { n: group.uidVariants.length }) }}
            </NTag>
            {{ t('pages.clothing.duplicatePackages', { n: group.packageCount }) }} ·
            {{ t('pages.clothing.duplicateCopies', { n: group.extraEntries }) }} ·
            {{ formatBytes(group.totalSizeBytes) }}
          </span>
        </button>
        <div v-if="expandedGroup === group.uidKey" class="ci__rows">
          <div
            v-for="entry in group.entries"
            :key="`${entry.varPath}|${entry.internalPath}`"
            class="ci__row"
          >
            <span class="ci__row-main" :title="entry.internalPath">{{ entry.fileName }}</span>
            <span class="ci__row-path" :title="entry.internalPath">{{ entry.internalPath }}</span>
            <span class="ci__row-meta"
              >{{ entry.gender }} · {{ formatBytes(entry.sizeBytes) }}</span
            >
            <span class="ci__row-meta">{{ usageLabel(entry.usageCount) }}</span>
          </div>
        </div>
      </div>
    </template>

    <template v-else-if="props.mode === 'presets'">
      <div class="ci__summary">
        <span>{{ t('pages.clothing.usagePresets', { n: props.insights.usage.presetCount }) }}</span>
        <span>{{ t('pages.clothing.usageRefs', { n: props.insights.usage.refCount }) }}</span>
        <span>{{
          t('pages.clothing.usageUsed', {
            used: props.insights.usage.usedUids,
            known: props.insights.usage.knownUids
          })
        }}</span>
        <span>{{ t('pages.clothing.usageUnused', { n: props.insights.usage.unusedUids }) }}</span>
        <span :class="{ ci__bad: props.insights.usage.missingRefs > 0 }">
          {{ t('pages.clothing.usageMissing', { n: props.insights.usage.missingRefs }) }}
        </span>
      </div>
      <p class="ci__hint">{{ t('pages.clothing.usageHint') }}</p>

      <EmptyState
        v-if="props.insights.presets.length === 0"
        :description="t('pages.clothing.noPresets')"
        :hint="t('pages.clothing.noPresetsHint')"
      />

      <div v-for="preset in props.insights.presets" :key="preset.presetPath" class="ci__group">
        <button type="button" class="ci__group-head" @click="togglePreset(preset.presetPath)">
          <span class="ci__name" :title="preset.presetPath">{{ preset.presetName }}</span>
          <span class="ci__meta">
            {{ t('pages.clothing.presetRefs', { n: preset.refCount }) }}
            <NTag v-if="preset.missingCount > 0" size="tiny" type="error" :bordered="false">
              {{ t('pages.clothing.presetMissing', { n: preset.missingCount }) }}
            </NTag>
          </span>
        </button>
        <div v-if="expandedPreset === preset.presetPath" class="ci__rows">
          <div v-for="ref in preset.refs" :key="ref.internalId" class="ci__row">
            <span class="ci__row-main">{{ ref.internalId }}</span>
            <span class="ci__row-meta">
              <NTag v-if="ref.missing" size="tiny" type="error" :bordered="false">
                {{ t('pages.clothing.refMissing') }}
              </NTag>
              <NTag v-else-if="!ref.enabled" size="tiny" :bordered="false">
                {{ t('pages.clothing.refDisabled') }}
              </NTag>
              <NTag v-else size="tiny" type="success" :bordered="false">
                {{ t('pages.clothing.refUsed') }}
              </NTag>
            </span>
          </div>
        </div>
      </div>
    </template>

    <template v-else-if="props.mode === 'texture'">
      <div class="ci__summary">
        <span>{{ t('pages.clothing.textureCount', { n: props.insights.textures.length }) }}</span>
        <span>{{ t('pages.clothing.textureMatched', { n: texturesWithMatches.length }) }}</span>
      </div>
      <p class="ci__hint">{{ t('pages.clothing.textureHint') }}</p>

      <EmptyState
        v-if="props.insights.textures.length === 0"
        :description="t('pages.clothing.noTexturePacks')"
      />

      <div
        v-for="entry in props.insights.textures"
        :key="`${entry.varPath}|${entry.internalPath}`"
        class="ci__group"
      >
        <div class="ci__group-head ci__group-head--static">
          <span class="ci__name">{{ entry.name }}</span>
          <span class="ci__meta">{{ entry.creator }} · {{ formatBytes(entry.sizeBytes) }}</span>
          <NButton
            size="tiny"
            secondary
            :disabled="entry.matches.length === 0"
            @click="emit('open-match', dirName(entry.internalPath))"
          >
            {{ t('pages.clothing.findMatch', { n: entry.matches.length }) }}
          </NButton>
        </div>
        <div class="ci__row-path">{{ entry.fileName }} · {{ entry.internalPath }}</div>
        <div v-if="entry.matches.length > 0" class="ci__rows">
          <div
            v-for="match in entry.matches.slice(0, 6)"
            :key="`${match.varPath}|${match.internalPath}`"
            class="ci__row"
          >
            <span class="ci__row-main">{{ match.name }}</span>
            <span class="ci__row-path">{{ match.fileName }}</span>
            <span class="ci__row-meta">{{ match.uid ?? '—' }}</span>
          </div>
          <div v-if="entry.matches.length > 6" class="ci__hint">
            {{ t('pages.clothing.moreMatches', { n: entry.matches.length - 6 }) }}
          </div>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="ci__summary">
        <span>{{
          t('pages.clothing.sizeTotal', { size: formatBytes(props.insights.size.totalBytes) })
        }}</span>
        <span>{{ t('pages.clothing.sizeFiles', { n: props.insights.size.topFiles.length }) }}</span>
      </div>
      <p class="ci__hint">{{ t('pages.clothing.sizeHint') }}</p>

      <table class="ci__table">
        <thead>
          <tr>
            <th>{{ t('pages.clothing.sizeKind') }}</th>
            <th>{{ t('pages.clothing.sizeCount') }}</th>
            <th>{{ t('pages.clothing.sizeBytes') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="bucket in props.insights.size.byType" :key="bucket.kind">
            <td>{{ t(`pages.clothing.sizeKinds.${bucket.kind}`) }}</td>
            <td class="vt-num">{{ bucket.count }}</td>
            <td class="vt-num">{{ formatBytes(bucket.sizeBytes) }}</td>
          </tr>
        </tbody>
      </table>

      <div class="ci__grid">
        <section>
          <h3 class="ci__subtitle">{{ t('pages.clothing.sizeTopPackages') }}</h3>
          <table class="ci__table">
            <thead>
              <tr>
                <th>{{ t('pages.clothing.sizePackage') }}</th>
                <th>{{ t('pages.clothing.sizeBytes') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="pkg in props.insights.size.topPackages" :key="pkg.varPath">
                <td :title="pkg.varPath">{{ pkg.fileName }}</td>
                <td class="vt-num">{{ formatBytes(pkg.totalBytes) }}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section>
          <h3 class="ci__subtitle">{{ t('pages.clothing.sizeTopFiles') }}</h3>
          <table class="ci__table">
            <thead>
              <tr>
                <th>{{ t('pages.clothing.sizeFile') }}</th>
                <th>{{ t('pages.clothing.sizeBytes') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="file in props.insights.size.topFiles"
                :key="`${file.varPath}|${file.internalPath}`"
              >
                <td :title="file.internalPath">{{ file.internalPath.split('/').pop() }}</td>
                <td class="vt-num">{{ formatBytes(file.sizeBytes) }}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ci {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
}

.ci__loading {
  padding: var(--vt-space-6);
  color: var(--vt-text-tertiary);
  text-align: center;
}

.ci__summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-4);
  padding: var(--vt-space-2) var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  background: var(--vt-bg-2);
  border-radius: var(--vt-radius-sm);
}

.ci__bad {
  color: var(--vt-error, #d03050);
}

.ci__hint {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.ci__group {
  border: 1px solid var(--vt-border-1);
  border-radius: var(--vt-radius-sm);
}

.ci__group-head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 38px;
  padding: var(--vt-space-2) var(--vt-space-3);
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
}

.ci__group-head--static {
  cursor: default;
}

.ci__group-head:hover {
  background: var(--vt-bg-hover);
}

.ci__name {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ci__meta {
  display: flex;
  flex-shrink: 0;
  gap: var(--vt-space-2);
  align-items: center;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.ci__rows {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--vt-border-1);
}

.ci__row {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) minmax(200px, 2fr) 120px 130px;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 6px var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  border-bottom: 1px solid var(--vt-divider);
}

.ci__row:last-child {
  border-bottom: 0;
}

.ci__row-main,
.ci__row-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ci__row-path {
  color: var(--vt-text-tertiary);
}

.ci__row-meta {
  color: var(--vt-text-tertiary);
  text-align: right;
  white-space: nowrap;
}

.ci__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: var(--vt-space-4);
}

.ci__subtitle {
  margin: 0 0 var(--vt-space-2);
  font-size: var(--vt-font-size-md);
  font-weight: 500;
}

.ci__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--vt-font-size-sm);
}

.ci__table th,
.ci__table td {
  max-width: 260px;
  padding: 6px 8px;
  overflow: hidden;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-bottom: 1px solid var(--vt-divider);
}

.ci__table th {
  color: var(--vt-text-tertiary);
  font-weight: 500;
}
</style>
