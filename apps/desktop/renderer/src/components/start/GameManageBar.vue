<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NSelect, NTooltip } from 'naive-ui'
import GameManageModal from '../game/GameManageModal.vue'
import { api } from '../../api'
import { syncGameDirectories } from '../../db/repositories'
import type { GameDirectoryRow } from '../../db/schema'
import { useAppStore } from '../../stores/app'
import { sameWindowsPath } from '../../utils/path'

/**
 * 开始页标题行右侧的库根控件（原版 GameManage）。
 *
 * 1.2.2 实测：库根下拉（200px，显示游戏命名）+「管理」按钮 + 灰色库根路径；
 * 「管理」打开「管理游戏本体」弹窗（`GameManageModal`，与预设页共用同一份）。
 * 命名与 exe 路径落在 `CommonDatabase.gameDirectoryTable`（与 1.2.2 同表），
 * 启动目标优先使用这里保存的 VaM.exe 路径。
 */

const { t } = useI18n()
const appStore = useAppStore()

const rows = ref<GameDirectoryRow[]>([])
const manageOpen = ref(false)

const options = computed(() =>
  appStore.gameRoots.map((root) => ({
    label: rowOf(root)?.name || baseNameOf(root),
    value: root
  }))
)

function baseNameOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function rowOf(root: string): GameDirectoryRow | undefined {
  return rows.value.find((row) => sameWindowsPath(row.gamePath, root))
}

async function loadRows(): Promise<void> {
  if (appStore.gameRoots.length === 0) {
    rows.value = []
    return
  }
  try {
    rows.value = await syncGameDirectories(appStore.gameRoots)
  } catch {
    // IndexedDB 不可用时保留现有行，选择器仍可用路径兜底
  }
}

async function selectRoot(path: string): Promise<void> {
  if (!path) return
  await appStore.setActiveRoot(path)
}

async function openRoot(): Promise<void> {
  if (!appStore.activeGameRoot) return
  await api.path.openFolder(appStore.activeGameRoot)
}

function openManage(): void {
  manageOpen.value = true
}

onMounted(() => void loadRows())
watch(
  () => appStore.gameRoots,
  () => void loadRows()
)
</script>

<template>
  <div class="game-manage-bar">
    <NTooltip trigger="hover" :delay="250">
      <template #trigger>
        <NSelect
          class="game-manage-bar__select"
          :value="appStore.activeGameRoot"
          :options="options"
          :placeholder="t('pages.start.noRoot')"
          :disabled="options.length === 0"
          @update:value="selectRoot"
        />
      </template>
      {{ t('pages.start.manageGame.location', { path: appStore.activeGameRoot || '' }) }}
    </NTooltip>

    <NButton @click="openManage">{{ t('pages.start.manage') }}</NButton>

    <button
      type="button"
      class="game-manage-bar__path"
      :title="appStore.activeGameRoot || t('pages.start.noRoot')"
      :aria-label="t('pages.start.manageGame.location', { path: appStore.activeGameRoot || '' })"
      :disabled="!appStore.activeGameRoot"
      @click="openRoot"
    >
      {{ appStore.activeGameRoot || t('pages.start.noRoot') }}
    </button>

    <GameManageModal v-model:show="manageOpen" @changed="loadRows" />
  </div>
</template>

<style scoped>
.game-manage-bar {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.game-manage-bar__select {
  flex: none;
  width: 200px;
}

/* 原版 `game-path-text`：14px、opacity .5、点击打开库根 */
.game-manage-bar__path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  padding: 0;
  font: inherit;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 0;
  opacity: 0.5;
  transition: opacity 0.2s ease-out;
}

.game-manage-bar__path:disabled {
  cursor: default;
}

.game-manage-bar__path:hover {
  opacity: 0.8;
}
</style>
