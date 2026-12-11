<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NDataTable,
  NIcon,
  NModal,
  NSelect,
  NTooltip,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import GameBodyEditor from '../game/GameBodyEditor.vue'
import { api } from '../../api'
import { syncGameDirectories } from '../../db/repositories'
import type { GameDirectoryRow } from '../../db/schema'
import { useAppStore } from '../../stores/app'
import { sameWindowsPath } from '../../utils/path'
import { removeGameBody } from '../../utils/game-body'

/**
 * 开始页标题行右侧的库根控件（原版 GameManage）。
 *
 * 1.2.2 实测：库根下拉（200px，显示游戏命名）+「管理」按钮 + 灰色库根路径；
 * 「管理」打开「管理游戏本体」弹窗，表格列为
 * 游戏命名 / 游戏根目录 / 路径状态 / NTFS 硬盘 / 操作，行内可修改、删除，
 * 右上「添加游戏本体」走「添加信息」表单（命名 + VaM.exe 路径）。
 * 命名与 exe 路径落在 `CommonDatabase.gameDirectoryTable`（与 1.2.2 同表），
 * 启动目标优先使用这里保存的 VaM.exe 路径。
 */

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const rows = ref<GameDirectoryRow[]>([])
const manageOpen = ref(false)
const editorOpen = ref(false)
const editingRow = ref<GameDirectoryRow | null>(null)
/** 增删改期间跳过 roots 监听触发的重载，避免与正在写入的行互相覆盖。 */
let mutating = 0

const options = computed(() =>
  appStore.gameRoots.map((root) => ({
    label: rowOf(root)?.name || baseNameOf(root),
    value: root
  }))
)

const editorTitle = computed(() =>
  editingRow.value ? t('pages.start.manageGame.editTitle') : t('pages.start.manageGame.addTitle')
)
const submitLabel = computed(() =>
  editingRow.value ? t('pages.start.manageGame.saveEdit') : t('pages.start.manageGame.addConfirm')
)

const columns = computed<DataTableColumns<GameDirectoryRow>>(() => [
  {
    title: t('pages.start.manageGame.name'),
    key: 'name',
    width: 118,
    ellipsis: { tooltip: true }
  },
  // 原版该列吃掉剩余宽度（实测 341），不固定宽，留给表格 flex
  {
    title: t('pages.start.manageGame.root'),
    key: 'gamePath',
    ellipsis: { tooltip: true }
  },
  {
    title: t('pages.start.manageGame.pathStatus'),
    key: 'isValid',
    width: 101,
    render: (row) =>
      row.isValid ? t('pages.start.manageGame.valid') : t('pages.start.manageGame.invalid')
  },
  {
    title: t('pages.start.manageGame.ntfs'),
    key: 'isNTFS',
    width: 113,
    render: (row) =>
      row.isNTFS === true
        ? t('pages.start.manageGame.yes')
        : row.isNTFS === false
          ? t('pages.start.manageGame.no')
          : t('pages.start.manageGame.unknown')
  },
  // 原版操作列：163 宽、左对齐，行内是两颗 `strong + tertiary` 的 small 文字按钮
  // （CDP 实测 48×28、间距 8），点删除直接执行，只有一条时弹 message 拒绝。
  {
    title: t('pages.start.manageGame.actions'),
    key: 'actions',
    width: 163,
    // scoped CSS 不作用于 render 函数创建的节点，间距必须内联
    render: (row) =>
      h(
        'div',
        {
          class: 'game-manage__row-actions',
          style: { display: 'flex', alignItems: 'center', gap: 'var(--vt-space-2)' }
        },
        [
          h(
            NButton,
            { strong: true, tertiary: true, size: 'small', onClick: () => openEdit(row) },
            { default: () => t('pages.start.manageGame.edit') }
          ),
          h(
            NButton,
            { strong: true, tertiary: true, size: 'small', onClick: () => void removeRow(row) },
            { default: () => t('pages.start.manageGame.delete') }
          )
        ]
      )
  }
])

function baseNameOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function rowOf(root: string): GameDirectoryRow | undefined {
  return rows.value.find((row) => sameWindowsPath(row.gamePath, root))
}

function rowKey(row: GameDirectoryRow): string {
  return row.id
}

async function loadRows(): Promise<void> {
  if (mutating > 0) return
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
  void loadRows()
}

function openAdd(): void {
  editingRow.value = null
  editorOpen.value = true
}

function openEdit(row: GameDirectoryRow): void {
  editingRow.value = row
  editorOpen.value = true
}

/** 保存成功的提示按模式区分：新增「添加成功」、编辑「保存成功」（原版同）。 */
async function onSaved(): Promise<void> {
  const text = t(editingRow.value ? 'pages.start.manageGame.saved' : 'pages.start.manageGame.added')
  mutating += 1
  try {
    await loadRows()
  } finally {
    mutating -= 1
  }
  message.success(text)
}

async function removeRow(row: GameDirectoryRow): Promise<void> {
  if (rows.value.length <= 1) {
    message.warning(t('pages.start.manageGame.keepOne'))
    return
  }
  mutating += 1
  try {
    const ok = await removeGameBody(row)
    if (!ok) {
      message.warning(t('pages.start.manageGame.deleteFailed'))
      return
    }
    message.success(t('pages.start.manageGame.deleted'))
  } finally {
    mutating -= 1
    await loadRows()
  }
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

    <span
      class="game-manage-bar__path"
      :title="appStore.activeGameRoot || t('pages.start.noRoot')"
      @click="openRoot"
    >
      {{ appStore.activeGameRoot || t('pages.start.noRoot') }}
    </span>

    <NModal
      v-model:show="manageOpen"
      preset="card"
      bordered
      class="game-manage"
      style="width: min(888px, calc(100vw - 48px))"
      :closable="false"
      :title="t('pages.start.manageGame.title')"
    >
      <div class="game-manage__toolbar">
        <span>{{ t('pages.start.manageGame.listTitle') }}</span>
        <NButton type="primary" @click="openAdd">
          <template #icon>
            <NIcon><AppIcon name="add" /></NIcon>
          </template>
          {{ t('pages.start.manageGame.add') }}
        </NButton>
      </div>
      <NDataTable :columns="columns" :data="rows" :row-key="rowKey" />
    </NModal>

    <GameBodyEditor
      v-model:show="editorOpen"
      :row="editingRow"
      :rows="rows"
      :title="editorTitle"
      :confirm-text="submitLabel"
      @saved="onSaved"
    />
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
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0.5;
  transition: opacity 0.2s ease-out;
}

.game-manage-bar__path:hover {
  opacity: 0.8;
}

.game-manage {
  border: 1px solid var(--vt-divider);
}

.game-manage__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--vt-space-4);
}

/* 原版行内两颗 small 按钮间距 8px */
.game-manage__row-actions {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}
</style>
