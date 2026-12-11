<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDrawer, NDrawerContent, NIcon, NRate, useDialog, useMessage } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import DownloadListModal from '../common/DownloadListModal.vue'
import { api } from '../../api'
import { loadVarRating, saveVarRating } from '../../db/repositories'
import type { VarPackageInfo } from '@vamtidy/contracts'

/** 页面传入的行（与 `VarFilePage` 的 `VarRow` 同形）。 */
export interface VarRow extends VarPackageInfo {
  parsingStatus: string
}
import { formatBytes } from '../../utils/format'
import { VAR_CATEGORY_COLORS, type VarCategory } from '@vamtidy/vam-formats'

function categoryColor(category: VarCategory | string): string {
  return VAR_CATEGORY_COLORS[category as VarCategory] ?? VAR_CATEGORY_COLORS.other
}

/**
 * VAR 详情抽屉（对齐 1.2.2 实测，U24）。
 *
 * 原版实测：右侧 480 宽、标题条 51 高（18px/500「VAR 文件详情」+ 右上关闭）；
 * 内容 411 宽、分区卡纵向堆叠（间距 24）：
 *   1. 头卡 90 高：缩略图 60×60 + 名称 16px + 分类标签行（主分类实心色 + 其余浅色）
 *   2. 基本信息 251 高：作者 / 大小 / 创建时间 / 解析状态（绿）/ 文件路径（12px + 复制）
 *   3. 合集标注 162 高：标题 + 编辑；「所在合集」标签；「+ 加入更多合集」
 *   4. 操作 182 高：查看内容 / 直接打开 / 打开位置 / 复制到 / 补全依赖 / 删除 / 加入合集 / 重新扫描
 *   5. 包内图片 78 高：「N 张」+ 展开
 *   6. 依赖关系 197 高：依赖列表 / 被谁需要 / 被预设需要
 *
 * 数据全部来自本仓既有通道（`var.content`、`var.getAllImages`、`path.openFile` 等），
 * 不新增 IPC。
 */

const props = defineProps<{
  show: boolean
  row: VarRow | null
  /** 包内命中的全部类型（原版 `categoryList`，首项为主标签） */
  categoryList?: string[]
  /** 所在合集名（由页面传入，避免抽屉里再查一次库） */
  collections: string[]
  /** 依赖包名列表（页面从 `packageDependencyTable` 取好） */
  dependencies: string[]
  /** 被哪些 VAR 需要（页面从 `packageDependencyTable` 反查） */
  dependents: string[]
  /** 本机已安装的包名集合（依赖行右侧「拥有 / 缺失」状态） */
  ownedPackages?: ReadonlySet<string>
  /** 被哪些预设引用（页面统计） */
  requiredByPresets: number
  /** 依赖清单仍在查询（按钮先禁用，避免误报「没有依赖」） */
  depsLoading?: boolean
  thumbnail?: string
}>()

/** 依赖行：包名 + 是否已安装（按包名主干匹配，`.latest` 也算拥有）。 */
const dependencyRows = computed(() =>
  props.dependencies.map((name) => ({ name, present: isOwned(name) }))
)

function isOwned(name: string): boolean {
  const owned = props.ownedPackages
  if (!owned || owned.size === 0) return true
  const stem = (value: string) => value.replace(/\.var$/i, '').toLowerCase()
  const key = stem(name)
  if (owned.has(key)) return true
  // `Creator.Pkg.latest` 与 `Creator.Pkg.12` 视为同一个包
  const base = key.replace(/\.latest$/, '')
  for (const entry of owned) {
    if (entry === key || entry.replace(/\.latest$/, '') === base) return true
  }
  return false
}

const drawerCategoryList = computed<string[]>(() => {
  const list = props.categoryList ?? []
  return list.length > 0 ? list : props.row?.category ? [props.row.category] : []
})

/** 原版抽屉「创建时间」格式：`2026/10/30`。 */
const drawerDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})
function formatDrawerDate(ms: number): string {
  return Number.isFinite(ms) && ms > 0 ? drawerDateFormatter.format(new Date(ms)) : '—'
}

const emit = defineEmits<{
  'update:show': [value: boolean]
  delete: [row: VarRow]
  addToCollection: [row: VarRow]
  rescan: [row: VarRow]
}>()

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()

const ratingValue = ref(0)
const contentOpen = ref(false)
const contentRows = ref<{ path: string; size: number }[]>([])
const contentLoading = ref(false)
const imagesOpen = ref(false)
const images = ref<string[]>([])
const imagesLoading = ref(false)
const depsOpen = ref(false)
const requiredOpen = ref(false)
const presetOpen = ref(false)
const completeOpen = ref(false)

watch(
  () => props.row?.filePath,
  async () => {
    ratingValue.value = props.row ? await loadVarRating(props.row.fileName) : 0
    contentOpen.value = false
    contentRows.value = []
    imagesOpen.value = false
    images.value = []
    depsOpen.value = false
    requiredOpen.value = false
    presetOpen.value = false
    completeOpen.value = false
  }
)

watch(
  () => props.show,
  (show) => {
    if (!show) completeOpen.value = false
  }
)

/** 评分写 `CollectionDatabase.varAnnotationTable`；清空（0）会删记录。 */
async function updateRating(value: number | null): Promise<void> {
  if (!props.row) return
  const next = Number(value) || 0
  ratingValue.value = next
  try {
    await saveVarRating(props.row.fileName, next)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

const statusOk = computed(() => props.row?.parsingStatus === 'Normal')
const installedPackages = computed(() => props.ownedPackages ?? new Set<string>())

/** 「补全依赖」：与 1.2.2 一致，没有依赖时直接提示，不打开下载清单。 */
function requestCompleteDeps(): void {
  if (props.depsLoading) return
  if (props.dependencies.length === 0) {
    message.warning(t('pages.varfile.drawerCompleteNoDeps'))
    return
  }
  completeOpen.value = true
}

async function copyPath(): Promise<void> {
  if (!props.row) return
  try {
    await navigator.clipboard.writeText(props.row.filePath)
    message.success(t('pages.varfile.drawerCopied'))
  } catch {
    message.error(t('pages.varfile.drawerCopyFailed'))
  }
}

/** 查看内容：列中央目录条目（路径 + 大小）。 */
async function toggleContent(): Promise<void> {
  if (!props.row) return
  if (contentOpen.value) {
    contentOpen.value = false
    return
  }
  contentOpen.value = true
  if (contentRows.value.length > 0) return
  contentLoading.value = true
  try {
    contentRows.value = (await api.var.content(props.row.filePath)) as {
      path: string
      size: number
    }[]
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    contentLoading.value = false
  }
}

/** 包内图片：读中央目录里的 png/jpg 条目名，按需展开。 */
async function toggleImages(): Promise<void> {
  if (!props.row) return
  if (imagesOpen.value) {
    imagesOpen.value = false
    return
  }
  imagesOpen.value = true
  if (images.value.length > 0) return
  imagesLoading.value = true
  try {
    images.value = (await api.var.allImages(props.row.filePath)) as string[]
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    imagesLoading.value = false
  }
}

async function openFile(): Promise<void> {
  if (!props.row) return
  await api.path.openFile(props.row.filePath).catch((error: unknown) => {
    message.error(error instanceof Error ? error.message : String(error))
  })
}

async function revealFile(): Promise<void> {
  if (!props.row) return
  await api.path.openFileLocation(props.row.filePath).catch((error: unknown) => {
    message.error(error instanceof Error ? error.message : String(error))
  })
}

/** 「复制到」进行中（按钮 loading）；同一时间只允许一次。 */
const copying = ref(false)

/**
 * 「复制到」（D-42 遗留）：弹目录选择器后复制 VAR。
 *
 * 与工具栏「导出」同一条通道（`fs.exportFiles`）：目标允许在库根外，
 * 源仍受库根守卫；文件名只取 basename，不覆盖其它路径。
 */
async function copyTo(): Promise<void> {
  const row = props.row
  if (!row) return
  copying.value = true
  try {
    const result = (await api.fs.exportFiles([{ from: row.filePath, name: row.fileName }])) as {
      done: number
      skipped: number
      failed: { path: string; reason?: string }[]
    }
    if (result.done > 0) {
      message.success(t('pages.varfile.drawerCopyToDone', { name: row.fileName }))
    } else if (result.skipped > 0) {
      message.info(t('pages.varfile.drawerCopyToSame'))
    } else if (result.failed.length > 0) {
      message.error(result.failed[0].reason ?? t('pages.varfile.drawerCopyFailed'))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    copying.value = false
  }
}

function confirmDelete(): void {
  const row = props.row
  if (!row) return
  dialog.warning({
    title: t('common.delete'),
    content: t('pages.varfile.drawerDeleteConfirm', { name: row.fileName }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: () => emit('delete', row)
  })
}
</script>

<template>
  <NDrawer
    :show="show"
    :width="480"
    placement="right"
    :mask-closable="true"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <NDrawerContent :title="t('pages.varfile.drawerTitle')" closable :native-scrollbar="false">
      <div v-if="row" class="var-drawer">
        <!-- 1. 头卡：缩略图 + 名称 + 分类标签 -->
        <section class="var-drawer__card var-drawer__head">
          <div class="var-drawer__thumb">
            <img v-if="thumbnail" :src="thumbnail" :alt="row.packageName" />
            <span v-else class="var-drawer__thumb-empty">
              <NIcon :size="22"><AppIcon name="cube" /></NIcon>
            </span>
          </div>
          <div class="var-drawer__head-body">
            <div class="var-drawer__title" :title="row.fileName">
              <span class="var-drawer__title-text">{{ row.fileName.replace(/\.var$/i, '') }}</span>
            </div>
            <!-- 原版头部多标签：首个 `category-tag` 实色，其余 `category-tag-plain` 浅灰底 -->
            <div class="var-drawer__tags">
              <span
                class="var-drawer__tag var-drawer__tag--solid"
                :style="{ background: categoryColor(row.category ?? 'other') }"
              >
                {{ t(`pages.varfile.categories.${row.category ?? 'other'}`) }}
              </span>
              <span
                v-for="type in drawerCategoryList.filter(
                  (item) => item !== (row?.category ?? 'other')
                )"
                :key="type"
                class="var-drawer__tag var-drawer__tag--plain"
              >
                {{ t(`pages.varfile.categories.${type}`) }}
              </span>
            </div>
          </div>
        </section>

        <!-- 2. 基本信息 -->
        <section class="var-drawer__card">
          <h3 class="var-drawer__section">{{ t('pages.varfile.drawerInfo') }}</h3>
          <dl class="var-drawer__kv">
            <div class="var-drawer__kv-row">
              <dt>{{ t('pages.varfile.drawerAuthor') }}</dt>
              <dd>{{ row.creator || '—' }}</dd>
            </div>
            <div class="var-drawer__kv-row">
              <dt>{{ t('pages.varfile.drawerSize') }}</dt>
              <dd>{{ formatBytes(row.size) }}</dd>
            </div>
            <div class="var-drawer__kv-row">
              <dt>{{ t('pages.varfile.drawerCreated') }}</dt>
              <dd>{{ formatDrawerDate(row.createTime ?? row.mtime) }}</dd>
            </div>
            <div class="var-drawer__kv-row">
              <dt>{{ t('pages.varfile.drawerStatus') }}</dt>
              <dd :class="statusOk ? 'var-drawer__ok' : 'var-drawer__warn'">
                {{ statusOk ? t('pages.varfile.statusNormal') : t('pages.varfile.statusAbnormal') }}
              </dd>
            </div>
            <div class="var-drawer__path-row">
              <span class="var-drawer__path-label">{{ t('pages.varfile.drawerPath') }}</span>
              <NButton
                text
                size="tiny"
                :aria-label="t('pages.varfile.drawerPath')"
                @click="copyPath"
              >
                <template #icon
                  ><NIcon :size="14"><AppIcon name="copy" /></NIcon
                ></template>
              </NButton>
            </div>
            <p class="var-drawer__path" :title="row.filePath">{{ row.filePath }}</p>
          </dl>
        </section>

        <!-- 3. 合集标注 -->
        <section class="var-drawer__card">
          <div class="var-drawer__section-row">
            <h3 class="var-drawer__section">{{ t('pages.varfile.drawerCollections') }}</h3>
            <NButton text size="tiny" @click="emit('addToCollection', row)">
              <template #icon
                ><NIcon :size="13"><AppIcon name="edit" /></NIcon
              ></template>
              {{ t('pages.varfile.drawerEdit') }}
            </NButton>
          </div>
          <p class="var-drawer__sub">{{ t('pages.varfile.drawerInCollections') }}</p>
          <div v-if="collections.length > 0" class="var-drawer__tags">
            <span v-for="name in collections" :key="name" class="var-drawer__chip">{{ name }}</span>
          </div>
          <p v-else class="var-drawer__muted">—</p>
          <NButton size="small" class="var-drawer__add" @click="emit('addToCollection', row)">
            {{ t('pages.varfile.drawerAddMore') }}
          </NButton>
          <div class="var-drawer__rating">
            <span class="var-drawer__rating-label">{{ t('pages.varfile.drawerRating') }}</span>
            <NRate :value="ratingValue" size="small" clearable @update:value="updateRating" />
          </div>
        </section>

        <!-- 4. 操作 -->
        <section class="var-drawer__card">
          <h3 class="var-drawer__section">{{ t('pages.varfile.drawerActions') }}</h3>
          <div class="var-drawer__actions">
            <NButton size="small" @click="toggleContent">
              <template #icon
                ><NIcon :size="14"><AppIcon name="file" /></NIcon
              ></template>
              {{ t('pages.varfile.drawerViewContent') }}
            </NButton>
            <NButton size="small" @click="openFile">
              <template #icon
                ><NIcon :size="14"><AppIcon name="link" /></NIcon
              ></template>
              {{ t('pages.varfile.drawerOpenDirect') }}
            </NButton>
            <NButton size="small" @click="revealFile">
              <template #icon
                ><NIcon :size="14"><AppIcon name="folder" /></NIcon
              ></template>
              {{ t('pages.varfile.drawerOpenLocation') }}
            </NButton>
            <NButton size="small" :loading="copying" @click="copyTo">
              <template #icon
                ><NIcon :size="14"><AppIcon name="export" /></NIcon
              ></template>
              {{ t('pages.varfile.drawerCopyTo') }}
            </NButton>
            <NButton size="small" @click="emit('addToCollection', row)">
              <template #icon
                ><NIcon :size="14"><AppIcon name="add" /></NIcon
              ></template>
              {{ t('pages.varfile.addToCollection') }}
            </NButton>
            <NButton size="small" :disabled="depsLoading" @click="requestCompleteDeps">
              {{ t('pages.varfile.drawerCompleteDeps') }}
            </NButton>
            <NButton size="small" type="error" @click="confirmDelete">
              <template #icon
                ><NIcon :size="14"><AppIcon name="trash" /></NIcon
              ></template>
              {{ t('common.delete') }}
            </NButton>
            <NButton size="small" @click="emit('rescan', row)">
              <template #icon
                ><NIcon :size="14"><AppIcon name="refresh" /></NIcon
              ></template>
              {{ t('pages.varfile.drawerRescan') }}
            </NButton>
          </div>

          <div v-if="contentOpen" class="var-drawer__list">
            <p v-if="contentLoading" class="var-drawer__muted">{{ t('common.loading') }}</p>
            <template v-else>
              <div
                v-for="entry in contentRows.slice(0, 200)"
                :key="entry.path"
                class="var-drawer__list-row"
              >
                <span class="var-drawer__list-path" :title="entry.path">{{ entry.path }}</span>
                <span class="var-drawer__list-size vt-num">{{ formatBytes(entry.size) }}</span>
              </div>
              <p v-if="contentRows.length === 0" class="var-drawer__muted">
                {{ t('pages.varfile.drawerExpand') }}
              </p>
            </template>
          </div>
        </section>

        <!-- 5. 包内图片 -->
        <section class="var-drawer__card">
          <div class="var-drawer__section-row">
            <h3 class="var-drawer__section">{{ t('pages.varfile.drawerImages') }}</h3>
            <div class="var-drawer__section-meta">
              <span class="var-drawer__muted vt-num">
                {{ t('pages.varfile.drawerImagesCount', { n: images.length }) }}
              </span>
              <NButton text size="tiny" @click="toggleImages">
                {{
                  imagesOpen ? t('pages.varfile.drawerCollapse') : t('pages.varfile.drawerExpand')
                }}
              </NButton>
            </div>
          </div>
          <div v-if="imagesOpen" class="var-drawer__list">
            <p v-if="imagesLoading" class="var-drawer__muted">{{ t('common.loading') }}</p>
            <template v-else>
              <div v-for="entry in images.slice(0, 100)" :key="entry" class="var-drawer__list-row">
                <span class="var-drawer__list-path" :title="entry">{{ entry }}</span>
              </div>
            </template>
          </div>
        </section>

        <!-- 6. 依赖关系 -->
        <section class="var-drawer__card">
          <div class="var-drawer__section-row">
            <h3 class="var-drawer__section">{{ t('pages.varfile.drawerDeps') }}</h3>
          </div>
          <!-- 原版：三个折叠面板（依赖列表 / 被谁需要 / 被预设需要），各自展开列表 -->
          <div class="var-drawer__collapse">
            <button
              type="button"
              class="var-drawer__collapse-head"
              :aria-expanded="depsOpen"
              @click="depsOpen = !depsOpen"
            >
              <NIcon
                :size="14"
                class="var-drawer__caret"
                :class="{ 'var-drawer__caret--open': depsOpen }"
              >
                <AppIcon name="caret" />
              </NIcon>
              {{ t('pages.varfile.drawerDepsList') }} ({{ dependencies.length }})
            </button>
            <!-- 原版依赖列表：`n-list`（行 47 高 / 12px 20px 内距 / 分隔线 / hover 高亮），
                 左包名 ellipsis + 右「拥有 / 缺失」状态 tag -->
            <ul v-if="depsOpen && dependencies.length > 0" class="var-drawer__list">
              <li v-for="dep in dependencyRows" :key="dep.name" class="var-drawer__list-row">
                <span class="var-drawer__list-path" :title="dep.name">{{ dep.name }}</span>
                <span
                  class="var-drawer__status"
                  :class="dep.present ? 'var-drawer__status--ok' : 'var-drawer__status--missing'"
                >
                  {{
                    dep.present
                      ? t('pages.varfile.drawerDepOwned')
                      : t('pages.varfile.drawerDepMissing')
                  }}
                </span>
              </li>
            </ul>
            <p v-if="depsOpen && dependencies.length === 0" class="var-drawer__muted">
              {{ t('pages.varfile.drawerDepsEmpty') }}
            </p>
            <button
              type="button"
              class="var-drawer__collapse-head"
              :aria-expanded="requiredOpen"
              @click="requiredOpen = !requiredOpen"
            >
              <NIcon
                :size="14"
                class="var-drawer__caret"
                :class="{ 'var-drawer__caret--open': requiredOpen }"
              >
                <AppIcon name="caret" />
              </NIcon>
              {{ t('pages.varfile.drawerRequiredBy') }} ({{ dependents.length }})
            </button>
            <ul v-if="requiredOpen && dependents.length > 0" class="var-drawer__list">
              <li v-for="name in dependents" :key="name" class="var-drawer__list-row">
                <span class="var-drawer__list-path" :title="name">{{ name }}</span>
              </li>
            </ul>
            <p v-if="requiredOpen && dependents.length === 0" class="var-drawer__muted">
              {{ t('pages.varfile.drawerDepsEmpty') }}
            </p>
            <button
              type="button"
              class="var-drawer__collapse-head"
              :aria-expanded="presetOpen"
              @click="presetOpen = !presetOpen"
            >
              <NIcon
                :size="14"
                class="var-drawer__caret"
                :class="{ 'var-drawer__caret--open': presetOpen }"
              >
                <AppIcon name="caret" />
              </NIcon>
              {{ t('pages.varfile.drawerRequiredByPreset') }} ({{ requiredByPresets }})
            </button>
            <div v-if="presetOpen && requiredByPresets === 0" class="var-drawer__list">
              <p class="var-drawer__muted">{{ t('pages.varfile.drawerPresetEmpty') }}</p>
            </div>
          </div>
        </section>
      </div>
    </NDrawerContent>

    <DownloadListModal
      v-if="row"
      v-model:show="completeOpen"
      :dependencies="dependencies"
      :installed="installedPackages"
    />
  </NDrawer>
</template>

<style scoped>
.var-drawer {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding-bottom: 16px;
}

.var-drawer__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

/* 头卡：缩略图 60 + 名称 16px + 标签行 */
.var-drawer__head {
  flex-direction: row;
  gap: 12px;
  align-items: center;
}

.var-drawer__thumb {
  flex: none;
  width: 60px;
  height: 60px;
  overflow: hidden;
  background: #000;
  border-radius: 4px;
}

.var-drawer__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.var-drawer__thumb-empty {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  color: rgb(255 255 255 / 50%);
}

.var-drawer__head-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.var-drawer__title {
  overflow: hidden;
  font-size: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-drawer__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

/* 原版 `.category-tag`：12px / 600 / `0 7px` / 高 22 / 圆角 2；`.category-tag-plain`：12/400、
   bg rgb(250,250,252)、无边框、文字 rgb(51,54,57) */
.var-drawer__tag {
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  line-height: 22px;
  color: var(--vt-text-primary);
  background: var(--vt-bg-elevated);
  border: 0;
  border-radius: 2px;
}

.var-drawer__tag--solid {
  font-weight: 600;
  color: #fff;
}

.var-drawer__section {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  color: var(--vt-text-primary);
}

.var-drawer__section-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.var-drawer__section-meta {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

/* 基本信息：标签左、值右 */
.var-drawer__kv {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.var-drawer__kv-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: baseline;
  justify-content: space-between;
  font-size: 14px;
}

.var-drawer__kv-row dt {
  color: var(--vt-text-secondary);
}

.var-drawer__kv-row dd {
  margin: 0;
  color: var(--vt-text-primary);
}

.var-drawer__ok {
  color: var(--vt-success);
}

.var-drawer__warn {
  color: var(--vt-warning);
}

.var-drawer__path-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-top: 4px;
}

.var-drawer__path-label {
  font-size: 14px;
  color: var(--vt-text-secondary);
}

.var-drawer__path {
  margin: 0;
  overflow: hidden;
  font-size: 12px;
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-drawer__sub {
  margin: 0;
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.var-drawer__chip {
  padding: 0 8px;
  font-size: 12px;
  line-height: 20px;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 14%, transparent);
  border-radius: 2px;
}

.var-drawer__add {
  align-self: flex-start;
}

/* 评分行：原版标注卡内的星级控件 */
.var-drawer__rating {
  display: flex;
  gap: 12px;
  align-items: center;
  margin-top: 12px;
}

.var-drawer__rating-label {
  font-size: 13px;
  color: var(--vt-text-secondary);
}

/* 操作按钮：原版 2 行 + 独立一行「重新扫描」 */
.var-drawer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* 原版 n-list：无外框；分隔线在行下；行 12px 20px；hover 高亮 */
.var-drawer__list {
  max-height: 260px;
  margin: 0;
  padding: 0;
  overflow: auto;
  font-size: 14px;
  list-style: none;
  background: transparent;
  border: 0;
}

.var-drawer__list-row {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid var(--vt-divider);
  border-radius: 3px;
}

.var-drawer__list-row:last-child {
  border-bottom: 0;
}

.var-drawer__list-row:hover {
  background: var(--vt-bg-hover);
}

.var-drawer__list-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-drawer__list-size {
  flex: none;
  color: var(--vt-text-tertiary);
}

/* 状态 tag：原版 n-tag，22 高 / 12px / 2 圆角 / 12% 透明底 + 30% 边框 */
.var-drawer__status {
  flex: none;
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  line-height: 22px;
  white-space: nowrap;
  border-radius: 2px;
}

.var-drawer__status--ok {
  color: #18a058;
  background: rgb(24 160 88 / 12%);
  border: 1px solid rgb(24 160 88 / 30%);
}

.var-drawer__status--missing {
  color: #d03050;
  background: rgb(208 48 80 / 12%);
  border: 1px solid rgb(208 48 80 / 30%);
}

.var-drawer__muted {
  margin: 0;
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.var-drawer__deps-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
}

/* 依赖关系：原版 n-collapse，三项堆叠，头行 22 高、展开区与头行间隔 12 */
.var-drawer__collapse {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.var-drawer__collapse-head {
  display: flex;
  gap: 6px;
  align-items: center;
  height: 22px;
  padding: 0;
  font: inherit;
  color: var(--vt-text-primary);
  cursor: pointer;
  background: none;
  border: 0;
}

.var-drawer__collapse-head:hover {
  color: var(--vt-primary-text);
}

.var-drawer__caret {
  color: var(--vt-text-tertiary);
  transition: transform 0.15s;
}

.var-drawer__caret--open {
  transform: rotate(90deg);
}
</style>
