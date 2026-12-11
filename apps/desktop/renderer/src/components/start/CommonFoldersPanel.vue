<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NButtonGroup, NIcon, useMessage } from 'naive-ui'
import { COMMON_FOLDER_CANDIDATES, type CommonFolder } from '@vamtidy/contracts'
import { api } from '../../api'
import AppIcon from '../common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { useStartStore } from '../../stores/start'
import { joinRoot } from '../../utils/path'

const { t } = useI18n()
const appStore = useAppStore()
const startStore = useStartStore()
const message = useMessage()
const busy = ref(false)
const folders = computed(() => startStore.currentFolders)

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function samePath(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

async function persist(next: CommonFolder[]): Promise<void> {
  // 写之前必须等 hydrate 完成：`hydrate()` 会把 `commonFoldersByRoot` 整体替换成
  // 它从 IDB / electron-store 读到的快照。两者并发时，用户刚点的「快速添加」
  // 会被随后到达的旧快照覆盖（E2E 实测间歇性只剩 0 张卡）。
  await startStore.hydrate()
  await startStore.setCurrentFolders(next.slice(0, 32))
}

async function quickAdd(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root || busy.value) return
  busy.value = true
  try {
    const existing = new Set(folders.value.map((folder) => folder.path.toLowerCase()))
    const additions: CommonFolder[] = []
    for (const candidate of COMMON_FOLDER_CANDIDATES) {
      const path = joinRoot(root, ...candidate.segments)
      if (existing.has(path.toLowerCase())) continue
      additions.push({
        id: `${candidate.id}-${Date.now().toString(36)}`,
        label: t(candidate.labelKey),
        path
      })
    }
    if (additions.length) await persist([...folders.value, ...additions])
  } catch (error) {
    message.error(messageOf(error))
  } finally {
    busy.value = false
  }
}

async function addFolder(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const result = (await api.path.selectFolder()) as string | null
    if (!result) return
    const path = result.replace(/[\\/]+$/, '')
    if (folders.value.some((folder) => samePath(folder.path, path))) {
      message.warning(t('pages.start.folders.duplicate'))
      return
    }
    const label = path.split(/[\\/]/).filter(Boolean).pop() ?? path
    await persist([...folders.value, { id: `folder-${Date.now().toString(36)}`, label, path }])
  } catch (error) {
    message.error(messageOf(error))
  } finally {
    busy.value = false
  }
}

async function removeFolder(id: string): Promise<void> {
  try {
    await persist(folders.value.filter((folder) => folder.id !== id))
  } catch (error) {
    message.error(messageOf(error))
  }
}

/** 原版磁贴路径为缩写形式（`F:\\...\\zh-CN\\Text`），避免长路径挤掉名称。 */
function shortenPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length <= 2) return path
  const [drive, ...rest] = parts
  return `${drive}\\...\\${rest.slice(-2).join('\\')}`
}

async function openFolder(path: string): Promise<void> {
  try {
    await api.path.openFolder(path)
  } catch (error) {
    message.error(messageOf(error))
  }
}

async function exportFolders(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const result = (await api.backup.commonFolderSave()) as { path: string }
    message.success(t('pages.start.folders.exported', { path: result.path }))
  } catch (error) {
    if ((error as { code?: string }).code !== 'aborted') message.error(messageOf(error))
  } finally {
    busy.value = false
  }
}

async function importFolders(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const result = (await api.backup.commonFolderOpen()) as { imported: number; total: number }
    await startStore.reloadCommonFolders()
    message.success(t('pages.start.folders.imported', result))
  } catch (error) {
    if ((error as { code?: string }).code !== 'aborted') message.error(messageOf(error))
  } finally {
    busy.value = false
  }
}

onMounted(() => startStore.hydrate().catch((error) => message.error(messageOf(error))))

// 切库后常用文件夹要跟着换库：store 的缓存按库根分桶，新增库根不会自动补
watch(
  () => appStore.activeGameRoot,
  () => {
    void startStore.reloadCommonFolders().catch((error) => message.error(messageOf(error)))
  }
)
</script>

<template>
  <section class="folders" :aria-label="t('pages.start.folders.label')">
    <header class="folders__header">
      <h2 class="folders__title">{{ t('pages.start.folders.label') }}</h2>
      <div class="folders__actions">
        <NButtonGroup size="small">
          <NButton :disabled="!appStore.activeGameRoot || busy" @click="exportFolders">
            {{ t('pages.start.folders.export') }}
          </NButton>
          <NButton :disabled="!appStore.activeGameRoot || busy" @click="importFolders">
            {{ t('pages.start.folders.import') }}
          </NButton>
        </NButtonGroup>
        <NButton size="small" :disabled="!appStore.activeGameRoot || busy" @click="quickAdd">
          {{ t('pages.start.folders.quickAdd') }}
        </NButton>
        <NButton size="small" :disabled="!appStore.activeGameRoot || busy" @click="addFolder">
          <template #icon
            ><NIcon :size="16"><AppIcon name="folder" /></NIcon
          ></template>
          {{ t('pages.start.folders.add') }}
        </NButton>
      </div>
    </header>

    <div v-if="folders.length === 0" class="start__folder-empty">
      <NIcon :size="28"><AppIcon name="folder" /></NIcon>
      <div class="start__folder-empty-copy">
        <p>{{ t('pages.start.folders.empty') }}</p>
        <span>{{
          appStore.activeGameRoot ? t('pages.start.folders.emptyHint') : t('pages.start.noRoot')
        }}</span>
      </div>
      <NButton
        v-if="appStore.activeGameRoot"
        type="primary"
        size="small"
        :loading="busy"
        @click="quickAdd"
      >
        {{ t('pages.start.folders.emptyAction') }}
      </NButton>
    </div>
    <div v-else class="folders__grid">
      <article v-for="folder in folders" :key="folder.id" class="start__folder-card">
        <button type="button" class="folder-card__open" @click="openFolder(folder.path)">
          <span class="folder-card__icon"
            ><NIcon :size="24"><AppIcon name="folder" /></NIcon
          ></span>
          <span class="folder-card__copy">
            <strong class="folder-card__name">{{ folder.label }}</strong>
            <span class="folder-card__path" :title="folder.path">
              {{ shortenPath(folder.path) }}
            </span>
          </span>
        </button>
        <button
          type="button"
          class="folder-card__remove"
          :aria-label="t('pages.start.folders.remove', { label: folder.label })"
          @click="removeFolder(folder.id)"
        >
          ×
        </button>
      </article>
    </div>
  </section>
</template>

<style scoped>
.folders {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.folders__header {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--vt-space-3);
}

/* 原版标题：18px 粗体（default-font-bold） */
.folders__title {
  margin: 0;
  font-size: 18px;
  font-weight: 400;
  color: var(--vt-text-primary);
}

.folders__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

/* 原版 n-grid：3 列、gap 12px */
.folders__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--vt-space-3);
  min-height: 0;
  overflow: auto;
  scrollbar-width: none;
}

.folders__grid::-webkit-scrollbar {
  width: 0;
  height: 0;
}

.start__folder-card {
  position: relative;
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
}

.start__folder-card:hover {
  background: var(--vt-bg-hover);
  border-color: var(--vt-border-strong);
}

/* 原版 tile-wrapper：gap 12px、卡片内容 padding 10px 12px、总高 68px */
.folder-card__open {
  display: flex;
  gap: 12px;
  align-items: center;
  width: 100%;
  min-height: 68px;
  padding: 10px 30px 10px 12px;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
}

/* 原版 tile-icon：24px 图标、自绘文件夹、金黄色（#e8b931） */
.folder-card__icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  color: #e8b931;
}

.folder-card__copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.folder-card__name {
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  font-weight: 400;
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-card__path {
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.5;
}

/* 原版 more-btn：22×22、默认透明、悬停整卡才显形 */
.folder-card__remove {
  position: absolute;
  top: 50%;
  right: 8px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0 0 2px;
  font-size: 18px;
  color: var(--vt-text-tertiary);
  pointer-events: none;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 50%;
  opacity: 0;
  transform: translateY(-50%);
  transition:
    opacity 0.2s ease,
    background-color 0.2s ease;
}

.start__folder-card:hover .folder-card__remove,
.folder-card__remove:focus-visible {
  pointer-events: auto;
  opacity: 1;
}

.folder-card__remove:hover {
  color: var(--vt-text-primary);
  background: var(--vt-bg-active);
}

.start__folder-empty {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: center;
  min-height: 116px;
  padding: var(--vt-space-4);
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-card);
  border: 1px dashed var(--vt-divider);
  border-radius: var(--vt-radius-md);
}

.start__folder-empty-copy {
  flex: 1;
  min-width: 0;
}

.start__folder-empty p {
  margin: 0 0 5px;
  color: var(--vt-text-secondary);
}

.start__folder-empty span {
  font-size: var(--vt-font-size-sm);
}

.start__folder-empty > .n-button {
  flex: none;
}

@media (max-width: 1000px) {
  .folders__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .folders__header {
    align-items: flex-start;
    flex-direction: column;
  }
  .folders__actions {
    justify-content: flex-start;
  }
}

@media (max-height: 760px) {
  .folders__header {
    margin-bottom: var(--vt-space-2);
  }
  .folders__grid {
    gap: var(--vt-space-2);
  }
  .folder-card__open {
    min-height: 58px;
    padding: 8px 30px 8px 10px;
    gap: 8px;
  }
  .folder-card__icon {
    width: 30px;
    height: 30px;
  }
  .folder-card__icon :deep(.n-icon) {
    font-size: 18px;
  }
  .folder-card__copy {
    gap: 4px;
  }
  .folder-card__copy strong {
    font-size: var(--vt-font-size-sm);
  }
  .start__folder-empty {
    min-height: 116px;
    padding: var(--vt-space-3);
  }
}
</style>
