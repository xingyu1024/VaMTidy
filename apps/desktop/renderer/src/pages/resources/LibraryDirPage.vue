<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NEmpty,
  NIcon,
  NInput,
  NModal,
  NTag,
  NTooltip,
  useDialog,
  useMessage
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import {
  loadAddonLibraries,
  putAddonLibrary,
  removeAddonLibrary,
  syncAddonLibraries,
  type AddonLibraryView
} from '../../db/repositories'
import { syncLibraryOnce } from '../../db/library-sync'
import { joinRoot, sameWindowsPath } from '../../utils/path'
import { libraryOverlap, resolveLibraryRoot, type LibraryPathInfo } from '../../utils/library-path'

/**
 * 库目录管理（原版 libraryDir，1.2.2 CDP 实测版式）。
 *
 * 原版数据源是 `addonLibraryTable`：一行一个“资源库”，`path` 指 AddonPackages
 * 目录本身，卡片计数取 `packagePathTable.addonId` 已索引行数。本仓库根
 * （`gameRoots`，主进程配置，路径守卫唯一来源）仍是列表唯一来源，
 * 这里按 `<root>\AddonPackages` 与 IDB 行对账，接受用户直接选 AddonPackages 目录
 * （折算成库根 + 包目录，见 `utils/library-path.ts`）。
 *
 * 实测版式：卡片 480 宽 155 高（min 360 自适应两列）、头 16/16/0、图标 32 圆角 8、
 * 名称 16px、右上两枚 28 圆按钮（opacity .6→1，tooltip 编辑信息/删除此库）、
 * 路径条 6/10 圆角 6（12px Consolas，点击打开目录）、底部 `N` 20px/700 + `VARs`
 * 12px/500 + round 状态标签（有效/失效）+ 右「打开」76×28。
 * 弹窗 600 宽：添加资源库（命名 ≤15 + 选择路径，确认添加/取消）、编辑资源库
 * （命名 + 库路径，保存修改/取消）；删除走 warning 对话框（删除确认）。
 */

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

const libraryMap = ref(new Map<string, AddonLibraryView>())
const refreshing = ref(false)
let reloadSeq = 0

interface LibraryCard {
  root: string
  addonPath: string
  name: string
  valid: boolean
  varCount: number
}

function baseNameOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

const cards = computed<LibraryCard[]>(() =>
  appStore.gameRoots.map((root) => {
    const row = libraryMap.value.get(root)
    return {
      root,
      addonPath: row?.path || joinRoot(root, 'AddonPackages'),
      name: row?.name?.trim() || baseNameOf(row?.path || joinRoot(root, 'AddonPackages')),
      valid: row?.isValid ?? false,
      varCount: row?.varCount ?? 0
    }
  })
)

/** 本次进入页面已补扫过的库根：空库永远 0 行，不能每次都重扫（否则 sync→idle→reload 成环）。 */
const autoIndexed = new Set<string>()

/** 从未索引过的库：后台补扫一次，让计数与原版（启动即全库同步）一致。 */
function indexInBackground(root: string): void {
  if (autoIndexed.has(root)) return
  autoIndexed.add(root)
  void syncLibraryOnce(root)
    .then(async () => {
      libraryMap.value = new Map((await loadAddonLibraries()).map((row) => [row.id, row]))
    })
    .catch((error: unknown) => {
      console.error('[library-dir] 后台索引失败', error)
    })
}

function describeLibraries(): LibraryPathInfo[] {
  return cards.value.map((card) => ({ root: card.root, addonPath: card.addonPath }))
}

async function reload(): Promise<void> {
  const seq = ++reloadSeq
  refreshing.value = true
  try {
    // 包目录以数据库里已登记的为准（用户可能选的是大小写不同的写法）；没有行时
    // 按约定拼。必须现读库而不是用页面的旧 map——编辑路径后 map 还没刷新，
    // 用旧 map 对账会把刚保存的新路径又覆盖回旧值。
    const stored = new Map((await loadAddonLibraries()).map((row) => [row.id, row]))
    const { views, pending } = await syncAddonLibraries(
      appStore.gameRoots.map((root) => ({
        root,
        addonPath: stored.get(root)?.path || joinRoot(root, 'AddonPackages')
      }))
    )
    if (seq !== reloadSeq) return
    libraryMap.value = new Map(views.map((row) => [row.id, row]))
    for (const root of pending) indexInBackground(root)
  } catch (error) {
    if (seq === reloadSeq) message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (seq === reloadSeq) refreshing.value = false
  }
}

onMounted(() => void reload())

/**
 * 启动同步/切库期间计数还是 0；一轮同步收尾后重新对账，避免页面停在旧数字。
 * （原版通过 `init-addon` 事件重载卡片，语义相同。）
 */
watch(
  () => appStore.syncState.phase,
  (phase) => {
    if (phase === 'idle') void reload()
  }
)

// ── 添加 / 编辑弹窗（原版 AddButton 与 EditModal，均 600 宽）────────────────
const showEditor = ref(false)
/** 正在编辑的库根；`null` 表示新增。 */
const editingRoot = ref<string | null>(null)
const draftName = ref('')
const draftPath = ref('')
const draftRoot = ref('')
const saving = ref(false)

const editorTitle = computed(() =>
  editingRoot.value ? t('pages.libraryDir.editTitle') : t('pages.libraryDir.addTitle')
)
const pathLabel = computed(() =>
  editingRoot.value ? t('pages.libraryDir.editPathLabel') : t('pages.libraryDir.pathLabel')
)

function openAdd(): void {
  editingRoot.value = null
  draftName.value = ''
  draftPath.value = ''
  draftRoot.value = ''
  showEditor.value = true
}

function openEdit(card: LibraryCard): void {
  editingRoot.value = card.root
  draftName.value = card.name
  draftPath.value = card.addonPath
  draftRoot.value = card.root
  showEditor.value = true
}

function closeEditor(): void {
  showEditor.value = false
}

async function pickPath(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked) return
  const info = resolveLibraryRoot(picked)
  draftRoot.value = info.root
  draftPath.value = info.addonPath
}

/** 校验顺序照原版：名称 → 路径 → 判重 / 子目录 → 落库。 */
async function confirmEditor(): Promise<void> {
  if (saving.value) return
  const name = draftName.value.trim()
  if (!name) {
    message.warning(t('pages.libraryDir.nameRequired'))
    return
  }
  if (!draftPath.value) {
    message.warning(t('pages.libraryDir.pathRequired'))
    return
  }
  const candidate: LibraryPathInfo = { root: draftRoot.value, addonPath: draftPath.value }
  const others = describeLibraries().filter(
    (item) => !editingRoot.value || !sameWindowsPath(item.root, editingRoot.value)
  )
  const overlap = libraryOverlap(candidate, others)
  if (overlap === 'duplicate') {
    message.warning(t('pages.libraryDir.duplicatePath'))
    return
  }
  if (overlap === 'child') {
    message.warning(t('pages.libraryDir.subDir'))
    return
  }
  if (overlap === 'parent') {
    message.warning(t('pages.libraryDir.containsLibrary'))
    return
  }

  saving.value = true
  try {
    let valid = false
    try {
      valid = Boolean(await api.fs.exists(candidate.addonPath))
    } catch {
      valid = false
    }
    const previous = editingRoot.value
    if (!previous) {
      await appStore.addGameRoot(candidate.root)
      await putAddonLibrary({
        id: candidate.root,
        name,
        path: candidate.addonPath,
        isValid: valid,
        gameId: candidate.root
      })
      message.success(t('pages.libraryDir.addSuccess'))
    } else {
      const wasActive = Boolean(
        appStore.activeGameRoot && sameWindowsPath(appStore.activeGameRoot, previous)
      )
      if (!sameWindowsPath(previous, candidate.root)) {
        await appStore.removeGameRoot(previous)
        await removeAddonLibrary(previous)
        await appStore.addGameRoot(candidate.root)
        if (wasActive) await appStore.setActiveRoot(candidate.root)
      }
      await putAddonLibrary({
        id: candidate.root,
        name,
        path: candidate.addonPath,
        isValid: valid,
        gameId: candidate.root
      })
      message.success(t('pages.libraryDir.saveSuccess'))
    }
    showEditor.value = false
    await reload()
    if (appStore.activeGameRoot !== candidate.root) indexInBackground(candidate.root)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}

// ── 删除（warning 对话框；至少保留一个库，原版文案）───────────────────────
function askDelete(card: LibraryCard): void {
  if (appStore.gameRoots.length <= 1) {
    message.warning(t('pages.libraryDir.keepOne'))
    return
  }
  dialog.warning({
    title: t('pages.libraryDir.deleteTitle'),
    content: t('pages.libraryDir.deleteConfirm', { name: card.name }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      void deleteLibrary(card)
    }
  })
}

async function deleteLibrary(card: LibraryCard): Promise<void> {
  const wasActive = Boolean(
    appStore.activeGameRoot && sameWindowsPath(appStore.activeGameRoot, card.root)
  )
  try {
    await appStore.removeGameRoot(card.root)
    await removeAddonLibrary(card.root)
    message.success(t('pages.libraryDir.deleteSuccess'))
  } catch (error) {
    message.error(
      `${t('pages.libraryDir.deleteFailed')}${error instanceof Error ? `：${error.message}` : ''}`
    )
  }
  await reload()
  // 删掉的是活动库：新活动库要重新索引（原版删除后跑 startInitialPackageSync）
  if (wasActive) void appStore.startLibrarySync()
}

/** 原版：路径条点击与「打开」按钮都开目录，失败提示同一句。 */
async function openLibrary(card: LibraryCard): Promise<void> {
  try {
    const opened = await api.path.openFolder(card.addonPath)
    if (opened === false) message.error(t('pages.libraryDir.openFailed'))
  } catch {
    message.error(t('pages.libraryDir.openFailed'))
  }
}

async function setActive(root: string): Promise<void> {
  await appStore.setActiveRoot(root)
}
</script>

<template>
  <section class="library-page">
    <PageTitle :title="t('pages.libraryDir.title')" />

    <div class="library-page__toolbar">
      <NButton @click="openAdd">
        <template #icon
          ><NIcon :size="18"><AppIcon name="add" /></NIcon
        ></template>
        {{ t('pages.libraryDir.addRoot') }}
      </NButton>
    </div>

    <div class="library">
      <div v-if="cards.length > 0" class="library__grid">
        <article v-for="card in cards" :key="card.root" class="library-card">
          <header class="library-card__header">
            <div class="library-card__main">
              <span class="library-card__icon">
                <NIcon :size="20"><AppIcon name="library" /></NIcon>
              </span>
              <span class="library-card__name" :title="card.name">{{ card.name }}</span>
            </div>
            <div class="library-card__actions">
              <NTooltip trigger="hover">
                <template #trigger>
                  <NButton
                    quaternary
                    circle
                    size="small"
                    :aria-label="t('pages.libraryDir.editTooltip')"
                    @click="openEdit(card)"
                  >
                    <template #icon
                      ><NIcon :size="18"><AppIcon name="edit" /></NIcon
                    ></template>
                  </NButton>
                </template>
                {{ t('pages.libraryDir.editTooltip') }}
              </NTooltip>
              <NTooltip trigger="hover">
                <template #trigger>
                  <NButton
                    quaternary
                    circle
                    size="small"
                    type="error"
                    :aria-label="t('pages.libraryDir.deleteTooltip')"
                    @click="askDelete(card)"
                  >
                    <template #icon
                      ><NIcon :size="18"><AppIcon name="trash" /></NIcon
                    ></template>
                  </NButton>
                </template>
                {{ t('pages.libraryDir.deleteTooltip') }}
              </NTooltip>
            </div>
          </header>

          <div class="library-card__body">
            <NTooltip trigger="hover" placement="top-start">
              <template #trigger>
                <button
                  type="button"
                  class="library-card__path"
                  :aria-label="`${t('pages.libraryDir.open')}: ${card.addonPath}`"
                  @click="openLibrary(card)"
                >
                  <span class="library-card__path-text">{{ card.addonPath }}</span>
                </button>
              </template>
              {{ card.addonPath }}
            </NTooltip>

            <footer class="library-card__footer">
              <div class="library-card__stats">
                <div class="library-card__count">
                  <span class="library-card__count-number vt-num">{{ card.varCount }}</span>
                  <span class="library-card__count-label">
                    {{ t('pages.libraryDir.varsUnit') }}
                  </span>
                </div>
                <NTag round :type="card.valid ? 'success' : 'error'" class="library-card__valid">
                  <template #icon>
                    <NIcon :size="20">
                      <AppIcon :name="card.valid ? 'checkCircle' : 'closeCircle'" />
                    </NIcon>
                  </template>
                  {{ card.valid ? t('pages.libraryDir.valid') : t('pages.libraryDir.invalid') }}
                </NTag>
              </div>
              <div class="library-card__foot-actions">
                <NTag
                  v-if="sameWindowsPath(card.root, appStore.activeGameRoot ?? '')"
                  size="small"
                  type="primary"
                  :bordered="false"
                >
                  {{ t('pages.libraryDir.active') }}
                </NTag>
                <NButton
                  v-else
                  size="tiny"
                  quaternary
                  class="library-card__activate"
                  @click="setActive(card.root)"
                >
                  {{ t('pages.libraryDir.setActive') }}
                </NButton>
                <NButton
                  size="small"
                  secondary
                  class="library-card__open"
                  @click="openLibrary(card)"
                >
                  <template #icon
                    ><NIcon :size="18"><AppIcon name="folderOpen" /></NIcon
                  ></template>
                  {{ t('pages.libraryDir.open') }}
                </NButton>
              </div>
            </footer>
          </div>
        </article>
      </div>

      <NEmpty v-else class="library__empty" :description="t('pages.libraryDir.empty')">
        <template #extra>
          <NButton :loading="refreshing" @click="reload">
            {{ t('pages.libraryDir.refresh') }}
          </NButton>
        </template>
      </NEmpty>
    </div>

    <!-- 添加 / 编辑资源库（原版 600 宽卡片弹窗，不可关闭） -->
    <NModal
      v-model:show="showEditor"
      preset="card"
      :title="editorTitle"
      style="width: 600px"
      :mask-closable="false"
      :esc-closable="false"
      :closable="false"
    >
      <div class="library-form">
        <label class="library-form__field">
          <span class="library-form__label">{{ t('pages.libraryDir.nameLabel') }}</span>
          <NInput
            v-model:value="draftName"
            :maxlength="15"
            show-count
            clearable
            autofocus
            :placeholder="t('pages.libraryDir.namePlaceholder')"
          />
        </label>
        <div class="library-form__field">
          <span class="library-form__label">{{ pathLabel }}</span>
          <div class="library-form__path">
            <NButton secondary @click="pickPath">
              {{ t('pages.libraryDir.pickPath') }}
            </NButton>
            <span class="library-form__path-text">
              {{ draftPath || t('pages.libraryDir.noPath') }}
            </span>
          </div>
        </div>
      </div>
      <template #footer>
        <div class="library-modal__footer">
          <NButton secondary @click="closeEditor">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :loading="saving" @click="confirmEditor">
            {{ editingRoot ? t('pages.libraryDir.saveEdit') : t('pages.libraryDir.confirmAdd') }}
          </NButton>
        </div>
      </template>
    </NModal>
  </section>
</template>

<style scoped>
.library-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.library-page__toolbar {
  display: flex;
  flex: none;
}

.library {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

/* 原版 .library-grid：repeat(auto-fill, minmax(360px, 1fr)) / gap 16 / padding-bottom 24 */
.library__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: var(--vt-space-4);
  padding-bottom: var(--vt-space-5);
}

.library-card {
  display: flex;
  flex-direction: column;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.library-card__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-4) var(--vt-space-4) 0;
  margin-bottom: 2px;
}

.library-card__main {
  display: flex;
  flex: 1;
  gap: var(--vt-space-2-5);
  align-items: center;
  min-width: 0;
}

.library-card__icon {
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

.library-card__name {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library-card__actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-1);
  opacity: 0.6;
  transition: opacity 0.2s ease;
}

.library-card__actions:hover {
  opacity: 1;
}

.library-card__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding: var(--vt-space-3) var(--vt-space-4) var(--vt-space-4);
}

.library-card__path {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  padding: 6px 10px;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--vt-bg-action);
  border: 0;
  border-radius: var(--vt-radius-md);
}

.library-card__path-text {
  width: 100%;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.8;
}

.library-card__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: auto;
}

.library-card__stats {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.library-card__count {
  display: flex;
  gap: var(--vt-space-1);
  align-items: baseline;
  line-height: 1;
}

.library-card__count-number {
  font-size: var(--vt-font-size-xl);
  font-weight: 700;
}

.library-card__count-label {
  font-size: var(--vt-font-size-sm);
  font-weight: 500;
}

.library-card__foot-actions {
  display: flex;
  gap: var(--vt-space-1-5);
  align-items: center;
}

.library-card__activate {
  opacity: 0.8;
}

.library-card__open {
  padding: 0 12px;
  font-weight: 500;
  opacity: 0.9;
}

.library-card__open:hover {
  opacity: 1;
}

.library__empty {
  padding-top: var(--vt-space-6);
}

/* 弹窗表单：原版两段“标签 + 控件”，标签 14px、下方 6px */
.library-form {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
}

.library-form__field {
  display: flex;
  flex-direction: column;
}

.library-form__label {
  padding: 0 0 6px 2px;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.library-form__path {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.library-form__path-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library-modal__footer {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: flex-end;
}
</style>
