<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NSpace, NTag, useDialog, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import GameBodyEditor from '../../components/game/GameBodyEditor.vue'
import { api } from '../../api'
import { useAppStore } from '../../stores/app'
import { syncGameDirectories } from '../../db/repositories'
import type { GameDirectoryRow } from '../../db/schema'
import { removeGameBody } from '../../utils/game-body'

/**
 * 我的游戏本体（原版 gameBody）。
 *
 * 1.2.2 实测（CDP 直连，1200×800 / 浅色 / `#00D4AA`）：
 * - 内容区 padding 24px；标题 32px ExtraBold + 主色下划块；标题下 16px 是
 *   「+ 录入游戏本体」primary 按钮（135×34，medium）。
 * - 卡片 `n-card bordered`（**bordered 且无 hover 阴影**），整卡 992 宽、
 *   content padding `20px 24px`，内部 `n-space vertical gap 14`：
 *   1) 头行 `card-header`（gap 12）：32×32 圆角 8 的绿色头像 + 18/700 名称 +
 *      右侧 `header-actions`（gap 8）三颗 medium 默认按钮「打开位置 / 修改 / 删除」；
 *   2) 路径条 `path-container`（padding 8 12、圆角 8、`--n-action-color` 底 +
 *      1px 边、gap 8）：14px 文件夹图标 + 12px 等宽路径；
 *   3) 状态条 `status-row`（gap 8、min-height 28）：round 图标 tag
 *      「路径有效（绿）/ 路径无效（红）」+ 可选「NTFS 硬盘（绿）」。
 * - 删除：只剩一条时 message「至少保留一个游戏本体」；否则
 *   `dialog.warning`「删除确认 / 确定要删除「名称」吗？/ 取消 / 删除」。
 * - 打开位置失败：message「无法打开该路径，可能已不存在」。
 *
 * 数据仍以 `gameDirectoryTable` 为准（与开始页「管理游戏本体」同表同记录）；
 * 主进程库根列表是启动与守卫的唯一来源，两个界面都通过 `appStore` 同步。
 */

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

const rows = ref<GameDirectoryRow[]>([])
const editorOpen = ref(false)
const editingRow = ref<GameDirectoryRow | null>(null)
/** 增删改期间跳过 roots 监听触发的重载，避免与正在写入的行互相覆盖。 */
let mutating = 0

const addTitle = computed(() => t('pages.gameBody.addTitle'))
const editTitle = computed(() => t('pages.gameBody.editTitle'))
const confirmText = computed(() =>
  t(editingRow.value ? 'pages.start.manageGame.saveEdit' : 'pages.start.manageGame.addConfirm')
)
/** 保存成功的提示按模式区分（原版两个入口各自 toast）。 */
const savedText = computed(() =>
  t(editingRow.value ? 'pages.start.manageGame.saved' : 'pages.start.manageGame.added')
)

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

async function onSaved(): Promise<void> {
  const text = savedText.value
  mutating += 1
  try {
    // 保存会同步改写库根；等 watcher 触发前主动强制读一轮，避免旧行残留。
    await loadRows(true)
  } finally {
    mutating -= 1
  }
  message.success(text)
}

async function openLocation(row: GameDirectoryRow): Promise<void> {
  try {
    await api.path.openFolder(row.gamePath)
  } catch {
    message.warning(t('pages.gameBody.openFailed'))
  }
}

function confirmDelete(row: GameDirectoryRow): void {
  if (rows.value.length <= 1) {
    message.warning(t('pages.start.manageGame.keepOne'))
    return
  }
  dialog.warning({
    title: t('pages.gameBody.deleteConfirmTitle'),
    content: t('pages.gameBody.deleteConfirmBody', { name: row.name || row.gamePath }),
    positiveText: t('pages.start.manageGame.delete'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: () => remove(row)
  })
}

async function remove(row: GameDirectoryRow): Promise<void> {
  mutating += 1
  try {
    const ok = await removeGameBody(row)
    if (!ok) {
      message.warning(t('pages.start.manageGame.deleteFailed'))
      return
    }
    message.success(t('pages.start.manageGame.deleted'))
    void appStore.startLibrarySync()
  } finally {
    mutating -= 1
    await loadRows()
  }
}

/**
 * 头像固定 green（`rgba(24,160,88,.1)` / `#18a058`），与原版一致、不跟随主色。
 */

onMounted(() => void loadRows())
watch(
  () => appStore.gameRoots,
  () => void loadRows()
)
</script>

<template>
  <section class="body-page">
    <PageTitle :title="t('pages.gameBody.title')" />

    <div class="body-page__toolbar">
      <NButton type="primary" @click="openAdd">
        <template #icon>
          <NIcon :size="18"><AppIcon name="add" /></NIcon>
        </template>
        {{ t('pages.gameBody.addBody') }}
      </NButton>
    </div>

    <NSpace vertical :size="16" class="body-page__list">
      <article v-for="row in rows" :key="row.id" class="body-card">
        <header class="body-card__head">
          <span class="body-card__avatar">
            <NIcon :size="20"><AppIcon name="controller" /></NIcon>
          </span>
          <span class="body-card__name" :title="row.name">{{ row.name }}</span>
          <div class="body-card__actions">
            <NButton @click="openLocation(row)">
              <template #icon>
                <NIcon><AppIcon name="folder" /></NIcon>
              </template>
              {{ t('pages.gameBody.openLocation') }}
            </NButton>
            <NButton @click="openEdit(row)">
              <template #icon>
                <NIcon><AppIcon name="edit" /></NIcon>
              </template>
              {{ t('pages.gameBody.edit') }}
            </NButton>
            <NButton @click="confirmDelete(row)">
              <template #icon>
                <NIcon><AppIcon name="trash" /></NIcon>
              </template>
              {{ t('pages.gameBody.delete') }}
            </NButton>
          </div>
        </header>

        <div class="body-card__path">
          <NIcon :size="14" class="body-card__path-icon"><AppIcon name="folder" /></NIcon>
          <span class="body-card__path-text" :title="row.vamPath">{{ row.vamPath }}</span>
        </div>

        <div class="body-card__status">
          <NTag
            round
            :type="row.isValid ? 'success' : 'error'"
            :bordered="false"
            class="body-card__tag"
          >
            <template #icon>
              <NIcon><AppIcon :name="row.isValid ? 'checkCircle' : 'closeCircle'" /></NIcon>
            </template>
            {{ row.isValid ? t('pages.gameBody.pathValid') : t('pages.gameBody.pathInvalid') }}
          </NTag>
          <NTag v-if="row.isNTFS" round type="success" :bordered="false" class="body-card__tag">
            <template #icon>
              <NIcon><AppIcon name="checkCircle" /></NIcon>
            </template>
            {{ t('pages.gameBody.ntfsDisk') }}
          </NTag>
        </div>
      </article>
    </NSpace>

    <GameBodyEditor
      v-model:show="editorOpen"
      :row="editingRow"
      :rows="rows"
      :title="editingRow ? editTitle : addTitle"
      :confirm-text="confirmText"
      @saved="onSaved"
    />
  </section>
</template>

<style scoped>
/* 原版 `.page-default-pure`：24px 内边距 + 纵向 16px 间距（外壳已给 24px）。
 * 内容整体滚动（原版由 `n-layout-scroll-container` 滚动）。 */
.body-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
  overflow: auto;
}

.body-page__toolbar {
  display: flex;
  flex: none;
}

.body-page__list {
  width: 100%;
}

/* 原版 n-card bordered：白底 / 1px 边框 / 圆角 3，内容 20px 24px，无阴影 */
.body-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  padding: 20px 24px;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.body-card__head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

/* 原版 .game-avatar：32×32、圆角 8、green 固定色 */
.body-card__avatar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: #18a058;
  background: rgb(24 160 88 / 10%);
  border-radius: var(--vt-radius-lg);
}

/* 原版 .game-name：18/700，单行省略 */
.body-card__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.body-card__actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
  align-items: center;
}

/* 原版 .path-container：padding 8 12、圆角 8、action 底 + 1px 边 */
.body-card__path {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-width: 0;
  padding: 8px 12px;
  background: var(--vt-bg-action);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-lg);
}

.body-card__path-icon {
  flex: none;
  color: var(--vt-text-tertiary);
}

/* 原版 `.path-text` 的 12px/Consolas 规则带 scoped 属性，实际从未命中：
 * CDP 实测渲染的是继承来的 14px AlibabaPuHuiTi（故路径条高 40px，不是 37px）。
 * 这里按**实测结果**给 14px 常规字体 + 次要色，不做「按源码臆想」的对齐。 */
.body-card__path-text {
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 .status-row：gap 8、min-height 28 */
.body-card__status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  min-height: 28px;
}

.body-card__tag {
  --n-font-size: var(--vt-font-size-base);
}
</style>
