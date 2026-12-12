<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDataTable, NIcon, NModal, useMessage, type DataTableColumns } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import GameBodyEditor from './GameBodyEditor.vue'
import { syncGameDirectories } from '../../db/repositories'
import type { GameDirectoryRow } from '../../db/schema'
import { useAppStore } from '../../stores/app'
import { removeGameBody } from '../../utils/game-body'

/**
 * 「管理游戏本体」弹窗（原版 `GameManage` 内的 `ManageButton`）。
 *
 * 1.2.2 实测：`n-modal` 内 `n-card` 宽 75vw、标题「管理游戏本体」；
 * 工具条左「游戏本体列表」、右「添加游戏本体」；
 * 表格列为 游戏命名 / 游戏根目录 / 路径状态 / NTFS 硬盘 / 操作，
 * 行内「修改 / 删除」，只剩一条时拒绝删除。
 *
 * 开始页库根控件与预设页（含 Var 页「从预设选择」弹窗）共用这一份；
 * 原版两处都是同一个 `GameManage` 组件，点「管理」就地弹窗而不是跳页。
 */

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ 'update:show': [value: boolean]; changed: [] }>()

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const rows = ref<GameDirectoryRow[]>([])
const editorOpen = ref(false)
const editingRow = ref<GameDirectoryRow | null>(null)
/** 增删改期间跳过 roots 监听触发的重载，避免与正在写入的行互相覆盖。 */
let mutating = 0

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

function rowKey(row: GameDirectoryRow): string {
  return row.id
}

async function loadRows(force = false): Promise<void> {
  if (!force && mutating > 0) return
  if (appStore.gameRoots.length === 0) {
    rows.value = []
    return
  }
  try {
    rows.value = await syncGameDirectories(appStore.gameRoots)
  } catch {
    // IndexedDB 不可用时保留现有行
  }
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
    await loadRows(true)
  } finally {
    mutating -= 1
  }
  message.success(text)
  emit('changed')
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
    emit('changed')
  } finally {
    mutating -= 1
    await loadRows(true)
  }
}

watch(
  () => props.show,
  (show) => {
    if (show) void loadRows()
  }
)

watch(
  () => appStore.gameRoots,
  () => {
    if (props.show) void loadRows()
  }
)
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    bordered
    class="game-manage"
    style="width: min(888px, calc(100vw - 48px))"
    :closable="false"
    :title="t('pages.start.manageGame.title')"
    @update:show="emit('update:show', $event)"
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
</template>

<style scoped>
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
