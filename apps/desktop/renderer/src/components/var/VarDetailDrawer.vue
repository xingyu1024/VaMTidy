<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NButtonGroup,
  NCard,
  NDrawer,
  NDrawerContent,
  NIcon,
  NImage,
  useDialog,
  useMessage
} from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import DownloadListModal from '../common/DownloadListModal.vue'
import VarAnnotationModal from './VarAnnotationModal.vue'
import { api } from '../../api'
import { queryPresetRefsForPackage } from '../../db/repositories'
import type { VarImageEntry, VarPackageInfo } from '@vamtidy/contracts'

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

const contentOpen = ref(false)
const contentRows = ref<{ path: string; size: number }[]>([])
const contentLoading = ref(false)
const imagesOpen = ref(false)
const images = ref<VarImageEntry[]>([])
const imagesLoading = ref(false)
const presetRefs = ref<{ filepath: string; filename: string; thumbnail: string }[]>([])
const presetRefsLoading = ref(false)
const depsOpen = ref(false)
const requiredOpen = ref(false)
const presetOpen = ref(false)
const completeOpen = ref(false)
const annotationOpen = ref(false)

watch(
  () => props.row?.filePath,
  async () => {
    const filePath = props.row?.filePath
    contentOpen.value = false
    contentRows.value = []
    imagesOpen.value = false
    images.value = []
    imagesLoading.value = false
    presetRefs.value = []
    presetRefsLoading.value = false
    depsOpen.value = false
    requiredOpen.value = false
    presetOpen.value = false
    completeOpen.value = false
    annotationOpen.value = false
    contentLoading.value = false
    if (filePath) {
      void loadImages(filePath)
      void loadPresetRefs(filePath)
    }
  },
  { immediate: true }
)

watch(
  () => props.show,
  (show) => {
    if (!show) completeOpen.value = false
  }
)

const statusOk = computed(() => props.row?.parsingStatus === 'Normal')
/** 折叠态只预览前 4 张（原版一行），展开后显示全部。 */
const visibleImages = computed(() => (imagesOpen.value ? images.value : images.value.slice(0, 4)))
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

async function copyFileName(): Promise<void> {
  if (!props.row) return
  try {
    await navigator.clipboard.writeText(props.row.fileName)
    message.success(t('pages.varfile.drawerCopiedName'))
  } catch {
    message.error(t('pages.varfile.drawerCopyFailed'))
  }
}

/** 查看内容：列中央目录条目（路径 + 大小）。 */
async function toggleContent(): Promise<void> {
  const row = props.row
  if (!row) return
  if (contentOpen.value) {
    contentOpen.value = false
    return
  }
  contentOpen.value = true
  if (contentRows.value.length > 0) return
  contentLoading.value = true
  try {
    const rows = (await api.var.content(row.filePath)) as {
      path: string
      size: number
    }[]
    if (props.row?.filePath === row.filePath) contentRows.value = rows
  } catch (error) {
    if (props.row?.filePath === row.filePath) {
      message.error(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (props.row?.filePath === row.filePath) contentLoading.value = false
  }
}

/**
 * 包内图片（对齐 1.2.2 `var:get-all-images`）：
 * 主进程只返回 `.jpg` 且尺寸/宽高比合格的图片（JPEG data URL），
 * 抽屉打开时预加载，用来显示「N 张」。
 */
async function loadImages(filePath: string): Promise<void> {
  imagesLoading.value = true
  try {
    const list = await api.var.allImages(filePath)
    if (props.row?.filePath === filePath) images.value = list
  } catch (error) {
    if (props.row?.filePath === filePath) {
      message.error(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (props.row?.filePath === filePath) imagesLoading.value = false
  }
}

function toggleImages(): void {
  imagesOpen.value = !imagesOpen.value
}

/**
 * 「被预设需要」列表（对齐 1.2.2 `VarFileDetail`）：
 * 从 `PresetDatabase.basePresetTable.package_names` 反查引用当前包的预设，
 * 再按原版 `preset:get-thumbnail-base64` 取同名缩略图。
 */
async function loadPresetRefs(filePath: string): Promise<void> {
  presetRefsLoading.value = true
  try {
    const refs = await queryPresetRefsForPackage(props.row?.fileName ?? '')
    if (props.row?.filePath !== filePath) return
    presetRefs.value = refs.map((ref) => ({ ...ref, thumbnail: '' }))
    await Promise.all(
      presetRefs.value.map(async (ref) => {
        try {
          ref.thumbnail = (await api.preset.thumbnailBase64(ref.filepath)) ?? ''
        } catch {
          ref.thumbnail = ''
        }
      })
    )
  } catch {
    if (props.row?.filePath === filePath) presetRefs.value = []
  } finally {
    if (props.row?.filePath === filePath) presetRefsLoading.value = false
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
    <NDrawerContent :title="t('pages.varfile.drawerTitle')" closable class="var-drawer-content">
      <div v-if="row" class="var-drawer">
        <!-- 1. 头卡：缩略图 64 + 标题（复制文件名）+ 多分类标签 -->
        <NCard size="small" class="var-drawer__head-card">
          <div class="var-drawer__head">
            <div class="var-drawer__thumb">
              <img v-if="thumbnail" :src="thumbnail" :alt="row.packageName" />
              <span v-else class="var-drawer__thumb-empty">
                <NIcon :size="22"><AppIcon name="cube" /></NIcon>
              </span>
            </div>
            <div class="var-drawer__head-body">
              <div class="var-drawer__title-row">
                <NButton
                  text
                  size="tiny"
                  class="var-drawer__copy-btn"
                  :aria-label="t('pages.varfile.drawerCopyName')"
                  @click="copyFileName"
                >
                  <template #icon>
                    <NIcon :size="14"><AppIcon name="copy" /></NIcon>
                  </template>
                </NButton>
                <span class="var-drawer__title-text" :title="row.fileName">
                  {{ row.fileName.replace(/\.var$/i, '') }}
                </span>
              </div>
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
          </div>
        </NCard>

        <!-- 2. 基本信息：作者 / 大小 / 创建时间 / 解析状态 / 文件路径 -->
        <NCard size="small" :title="t('pages.varfile.drawerInfo')">
          <div class="var-drawer__info">
            <div class="var-drawer__kv-row">
              <span class="var-drawer__kv-label">{{ t('pages.varfile.drawerAuthor') }}</span>
              <span class="var-drawer__kv-value">{{ row.creator || '—' }}</span>
            </div>
            <div class="var-drawer__kv-row var-drawer__kv-row--mono">
              <span class="var-drawer__kv-label">{{ t('pages.varfile.drawerSize') }}</span>
              <span class="var-drawer__kv-value var-drawer__mono">
                {{ formatBytes(row.size, { digits: 2, space: false, maxUnit: 4 }) }}
              </span>
            </div>
            <div class="var-drawer__kv-row var-drawer__kv-row--mono">
              <span class="var-drawer__kv-label">{{ t('pages.varfile.drawerCreated') }}</span>
              <span class="var-drawer__kv-value var-drawer__mono">
                {{ formatDrawerDate(row.createTime ?? row.mtime) }}
              </span>
            </div>
            <div class="var-drawer__kv-row">
              <span class="var-drawer__kv-label">{{ t('pages.varfile.drawerStatus') }}</span>
              <span
                class="var-drawer__kv-value var-drawer__status"
                :class="statusOk ? 'var-drawer__ok' : 'var-drawer__warn'"
              >
                {{ statusOk ? t('pages.varfile.statusNormal') : t('pages.varfile.statusAbnormal') }}
                <NIcon v-if="statusOk" :size="14" class="var-drawer__status-icon">
                  <AppIcon name="info" />
                </NIcon>
              </span>
            </div>
            <div class="var-drawer__divider" />
            <div class="var-drawer__path-group">
              <div class="var-drawer__path-head">
                <span class="var-drawer__kv-label">{{ t('pages.varfile.drawerPath') }}</span>
                <NButton
                  text
                  size="tiny"
                  class="var-drawer__copy-btn"
                  :aria-label="t('pages.varfile.drawerCopyPath')"
                  @click="copyPath"
                >
                  <template #icon>
                    <NIcon :size="14"><AppIcon name="copy" /></NIcon>
                  </template>
                </NButton>
              </div>
              <span class="var-drawer__path var-drawer__mono" :title="row.filePath">
                {{ row.filePath }}
              </span>
            </div>
          </div>
        </NCard>

        <!-- 3. 合集标注 -->
        <NCard size="small" :title="t('pages.varfile.drawerCollections')" segmented>
          <template #header-extra>
            <NButton text size="small" @click="annotationOpen = true">
              <template #icon>
                <NIcon :size="18"><AppIcon name="edit" /></NIcon>
              </template>
              {{ t('pages.varfile.drawerEdit') }}
            </NButton>
          </template>
          <div class="var-drawer__collections">
            <p class="var-drawer__sub">{{ t('pages.varfile.drawerInCollections') }}</p>
            <div v-if="collections.length > 0" class="var-drawer__chips">
              <span v-for="name in collections" :key="name" class="var-drawer__chip">{{
                name
              }}</span>
            </div>
            <p v-else class="var-drawer__muted">—</p>
            <NButton size="small" class="var-drawer__add" @click="emit('addToCollection', row)">
              {{ t('pages.varfile.drawerAddMore') }}
            </NButton>
          </div>
        </NCard>

        <!-- 4. 操作 -->
        <NCard size="small" :title="t('pages.varfile.drawerActions')">
          <div class="var-drawer__actions">
            <NButton @click="toggleContent">{{ t('pages.varfile.drawerViewContent') }}</NButton>
            <NButtonGroup>
              <NButton @click="openFile">
                <template #icon>
                  <NIcon :size="18"><AppIcon name="export" /></NIcon>
                </template>
                {{ t('pages.varfile.drawerOpenDirect') }}
              </NButton>
              <NButton @click="revealFile">
                <template #icon>
                  <NIcon :size="18"><AppIcon name="folder" /></NIcon>
                </template>
                {{ t('pages.varfile.drawerOpenLocation') }}
              </NButton>
            </NButtonGroup>
            <NButton :loading="copying" @click="copyTo">
              {{ t('pages.varfile.drawerCopyTo') }}
            </NButton>
            <NButton :disabled="depsLoading" @click="requestCompleteDeps">
              <template #icon>
                <NIcon :size="18"><AppIcon name="download" /></NIcon>
              </template>
              {{ t('pages.varfile.drawerCompleteDeps') }}
            </NButton>
            <NButton @click="confirmDelete">{{ t('common.delete') }}</NButton>
            <NButton @click="emit('addToCollection', row)">
              <template #icon>
                <NIcon :size="18"><AppIcon name="add" /></NIcon>
              </template>
              {{ t('pages.varfile.addToCollection') }}
            </NButton>
            <NButton @click="emit('rescan', row)">
              <template #icon>
                <NIcon :size="18"><AppIcon name="refresh" /></NIcon>
              </template>
              {{ t('pages.varfile.drawerRescan') }}
            </NButton>
          </div>
          <div v-if="contentOpen" class="var-drawer__content-list">
            <p v-if="contentLoading" class="var-drawer__muted">{{ t('common.loading') }}</p>
            <template v-else>
              <div
                v-for="entry in contentRows.slice(0, 200)"
                :key="entry.path"
                class="var-drawer__list-row"
              >
                <span class="var-drawer__list-path" :title="entry.path">{{ entry.path }}</span>
                <span class="var-drawer__list-size var-drawer__mono">
                  {{ formatBytes(entry.size) }}
                </span>
              </div>
              <p v-if="contentRows.length === 0" class="var-drawer__muted">
                {{ t('pages.varfile.drawerExpand') }}
              </p>
            </template>
          </div>
        </NCard>

        <!-- 5. 包内图片：折叠态显示首行 4 张，展开显示全部 -->
        <NCard size="small" :title="t('pages.varfile.drawerImages')">
          <template #header-extra>
            <div class="var-drawer__images-extra">
              <span class="var-drawer__images-count">
                {{ t('pages.varfile.drawerImagesCount', { n: images.length }) }}
              </span>
              <NButton text size="tiny" @click="toggleImages">
                <template #icon>
                  <NIcon
                    :size="14"
                    class="var-drawer__chevron"
                    :class="{ 'var-drawer__chevron--open': imagesOpen }"
                  >
                    <AppIcon name="chevron-down" />
                  </NIcon>
                </template>
                {{
                  imagesOpen ? t('pages.varfile.drawerCollapse') : t('pages.varfile.drawerExpand')
                }}
              </NButton>
            </div>
          </template>
          <div v-if="visibleImages.length > 0" class="var-drawer__image-grid">
            <div
              v-for="image in visibleImages"
              :key="image.path"
              class="var-drawer__image-square"
              :title="image.path"
            >
              <NImage
                :src="image.data"
                :alt="image.path"
                object-fit="cover"
                width="100%"
                height="100%"
              />
            </div>
          </div>
        </NCard>

        <!-- 6. 依赖关系 -->
        <NCard size="small" :title="t('pages.varfile.drawerDeps')">
          <div class="var-drawer__collapse">
            <div class="var-drawer__collapse-item">
              <button
                type="button"
                class="var-drawer__collapse-head"
                :aria-expanded="depsOpen"
                @click="depsOpen = !depsOpen"
              >
                <NIcon
                  :size="18"
                  class="var-drawer__caret"
                  :class="{ 'var-drawer__caret--open': depsOpen }"
                >
                  <AppIcon name="caret" />
                </NIcon>
                {{ t('pages.varfile.drawerDepsList') }} ({{ dependencies.length }})
              </button>
              <div v-if="depsOpen" class="var-drawer__collapse-body">
                <ul v-if="dependencies.length > 0" class="var-drawer__list">
                  <li v-for="dep in dependencyRows" :key="dep.name" class="var-drawer__list-row">
                    <span class="var-drawer__list-path" :title="dep.name">{{ dep.name }}</span>
                    <span
                      class="var-drawer__dep-tag"
                      :class="
                        dep.present ? 'var-drawer__dep-tag--ok' : 'var-drawer__dep-tag--missing'
                      "
                    >
                      {{
                        dep.present
                          ? t('pages.varfile.drawerDepOwned')
                          : t('pages.varfile.drawerDepMissing')
                      }}
                    </span>
                  </li>
                </ul>
                <p v-else class="var-drawer__muted">{{ t('pages.varfile.drawerDepsEmpty') }}</p>
              </div>
            </div>
            <div class="var-drawer__collapse-item">
              <button
                type="button"
                class="var-drawer__collapse-head"
                :aria-expanded="requiredOpen"
                @click="requiredOpen = !requiredOpen"
              >
                <NIcon
                  :size="18"
                  class="var-drawer__caret"
                  :class="{ 'var-drawer__caret--open': requiredOpen }"
                >
                  <AppIcon name="caret" />
                </NIcon>
                {{ t('pages.varfile.drawerRequiredBy') }} ({{ dependents.length }})
              </button>
              <div v-if="requiredOpen" class="var-drawer__collapse-body">
                <ul v-if="dependents.length > 0" class="var-drawer__list">
                  <li v-for="name in dependents" :key="name" class="var-drawer__list-row">
                    <span class="var-drawer__list-path" :title="name">{{ name }}</span>
                  </li>
                </ul>
                <p v-else class="var-drawer__muted">{{ t('pages.varfile.drawerDepsEmpty') }}</p>
              </div>
            </div>
            <div class="var-drawer__collapse-item">
              <button
                type="button"
                class="var-drawer__collapse-head"
                :aria-expanded="presetOpen"
                @click="presetOpen = !presetOpen"
              >
                <NIcon
                  :size="18"
                  class="var-drawer__caret"
                  :class="{ 'var-drawer__caret--open': presetOpen }"
                >
                  <AppIcon name="caret" />
                </NIcon>
                {{ t('pages.varfile.drawerRequiredByPreset') }} ({{ presetRefs.length }})
              </button>
              <div v-if="presetOpen" class="var-drawer__collapse-body">
                <div v-if="presetRefs.length > 0" class="var-drawer__preset-grid">
                  <div
                    v-for="preset in presetRefs"
                    :key="preset.filepath"
                    class="var-drawer__preset-card"
                    :title="preset.filename"
                  >
                    <div class="var-drawer__preset-thumb">
                      <img
                        v-if="preset.thumbnail"
                        :src="preset.thumbnail"
                        :alt="preset.filename"
                        loading="lazy"
                      />
                      <span v-else class="var-drawer__preset-empty">
                        <NIcon :size="18"><AppIcon name="cube" /></NIcon>
                      </span>
                    </div>
                    <div class="var-drawer__preset-name">{{ preset.filename }}</div>
                  </div>
                </div>
                <p v-else-if="presetRefsLoading" class="var-drawer__muted">
                  {{ t('common.loading') }}
                </p>
              </div>
            </div>
          </div>
        </NCard>
      </div>
    </NDrawerContent>

    <DownloadListModal
      v-if="row"
      v-model:show="completeOpen"
      :dependencies="dependencies"
      :installed="installedPackages"
    />
  </NDrawer>

  <VarAnnotationModal
    v-if="row"
    v-model:show="annotationOpen"
    :filename="row.fileName"
    :package-name="row.packageName"
    :thumbnail="thumbnail"
  />
</template>

<style scoped>
/* 抽屉令牌：浅色取 1.2.2 实测色值，深色沿用本仓语义令牌 */
.var-drawer-content {
  --vd-text: var(--vt-text-primary);
  --vd-text-2: var(--vt-text-tertiary);
  --vd-title: var(--vt-text-primary);
  --vd-border: var(--vt-divider);
  --vd-divider: var(--vt-divider);
  --vd-card-bg: var(--vt-bg-card);
  --vd-plain-tag-bg: var(--vt-bg-action);
  --vd-hover: var(--vt-bg-hover);
  --vd-ok: var(--vt-success);
  --vd-err: var(--vt-error);
  --vd-chip-color: #2080f0;
  --vd-chip-bg: rgb(32 128 240 / 12%);
}

:global(html[data-theme='light'] .var-drawer-content) {
  --vd-text: #333639;
  --vd-text-2: #767c82;
  --vd-title: #1f2225;
  --vd-border: #efeff5;
  --vd-divider: #efeff5;
  --vd-card-bg: #ffffff;
  --vd-plain-tag-bg: #fafafc;
  --vd-hover: rgb(0 0 0 / 4%);
  --vd-ok: #18a058;
  --vd-err: #d03050;
}

/* 标题栏与滚动条：原版 18/500 #1f2225；滚动条轨道 17px（卡片内容宽 411） */
.var-drawer-content :deep(.n-drawer-header) {
  color: var(--vd-title);
}

.var-drawer-content :deep(.n-drawer-header__main) {
  color: var(--vd-title);
}

.var-drawer-content :deep(.n-drawer-body-content-wrapper)::-webkit-scrollbar,
.var-drawer-content :deep(.n-drawer-body)::-webkit-scrollbar {
  width: 17px;
}

.var-drawer-content :deep(.n-drawer-body-content-wrapper)::-webkit-scrollbar-thumb,
.var-drawer-content :deep(.n-drawer-body)::-webkit-scrollbar-thumb {
  border-width: 4.5px;
}

.var-drawer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  /* 原版 `.var-file-detail` 右侧留 4px（卡片宽 411） */
  padding-right: 4px;
  padding-bottom: 16px;
  color: var(--vd-text);
}

/* 卡片：原版 n-card 3px 圆角 / #efeff5 描边 / 标题 16px 400 */
.var-drawer :deep(.n-card) {
  --n-color: var(--vd-card-bg) !important;
  --n-border-color: var(--vd-border) !important;
  --n-text-color: var(--vd-text) !important;
  --n-title-text-color: var(--vd-text) !important;
  --n-title-font-weight: 400 !important;
  --n-title-font-size: 16px !important;
  --n-font-size: 14px !important;
  --n-line-height: 1.6 !important;
  --n-border-radius: 3px !important;
  color: var(--vd-text);
}

.var-drawer :deep(.n-card-header) {
  color: var(--vd-text);
}

/* 抽屉内按钮文字统一到原版 #333639（浅色）；hover 跟随主色 */
.var-drawer :deep(.n-button) {
  --n-text-color: var(--vd-text) !important;
  --n-text-color-hover: var(--vt-primary-text) !important;
  --n-text-color-pressed: var(--vt-primary-text) !important;
  --n-text-color-focus: var(--vt-primary-text) !important;
}

/* 1. 头卡：64 缩略图 + 标题行 + 标签 */
.var-drawer__head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.var-drawer__thumb {
  flex: none;
  width: 64px;
  height: 64px;
  overflow: hidden;
  background: #000;
  border-radius: 4px;
}

.var-drawer__thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.var-drawer__thumb-empty {
  display: grid;
  width: 100%;
  height: 100%;
  color: rgb(255 255 255 / 50%);
  place-items: center;
}

.var-drawer__head-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.var-drawer__title-row {
  display: flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
}

.var-drawer__copy-btn {
  flex: none;
  width: 14px;
  height: 14px;
  padding: 0;
  margin-right: 4px;
  color: var(--vd-text);
}

.var-drawer__title-text {
  min-width: 0;
  overflow: hidden;
  font-size: 16px;
  line-height: 1.6;
  color: var(--vd-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-drawer__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.var-drawer__tag {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  line-height: 1;
  border-radius: 2px;
}

.var-drawer__tag--solid {
  font-weight: 600;
  color: #fff;
}

.var-drawer__tag--plain {
  color: var(--vd-text);
  background: var(--vd-plain-tag-bg);
}

/* 2. 基本信息 */
.var-drawer__info {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.var-drawer__kv-row {
  display: flex;
  gap: 12px;
  align-items: baseline;
  justify-content: space-between;
  font-size: 14px;
  line-height: 1.6;
}

/* 原版 JetBrains Mono 的行盒比中文行高约 1px（23.4 vs 22.4） */
.var-drawer__kv-row--mono {
  line-height: 23.4px;
}

.var-drawer__kv-label {
  color: var(--vd-text-2);
}

.var-drawer__kv-value {
  color: var(--vd-text);
}

.var-drawer__mono {
  font-family: var(--vt-font-mono);
}

.var-drawer__status {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}

.var-drawer__status-icon {
  opacity: 0.5;
}

.var-drawer__ok {
  color: var(--vd-ok);
}

.var-drawer__warn {
  color: #f0a020;
}

.var-drawer__divider {
  height: 1px;
  margin: 4px 0;
  background: var(--vd-divider);
}

.var-drawer__path-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.var-drawer__path-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.var-drawer__path {
  font-size: 12px;
  line-height: 22.4px;
  color: var(--vd-text);
  overflow-wrap: anywhere;
}

/* 3. 合集标注 */
.var-drawer__collections {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
}

.var-drawer__sub {
  margin: 0;
  font-size: 13px;
  line-height: 22.4px;
  color: var(--vd-text-2);
}

.var-drawer__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-height: 23px;
}

.var-drawer__chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  line-height: 1;
  color: var(--vd-chip-color);
  background: var(--vd-chip-bg);
  border-radius: 2px;
}

.var-drawer__muted {
  margin: 0;
  font-size: 12px;
  color: var(--vd-text-2);
}

.var-drawer__add {
  align-self: flex-start;
}

/* 4. 操作：原版 n-space 换行，横向 12 / 纵向 8，按钮 medium */
.var-drawer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.var-drawer__content-list {
  max-height: 280px;
  margin-top: 12px;
  overflow: auto;
  border-top: 1px solid var(--vd-divider);
}

/* 5. 包内图片 */
.var-drawer__images-extra {
  display: flex;
  gap: 8px;
  align-items: center;
}

.var-drawer__images-count {
  font-size: 12px;
  line-height: 1.6;
  color: var(--vd-text-2);
}

.var-drawer__images-extra :deep(.n-button) {
  height: 26px;
  color: var(--vd-text);
}

.var-drawer__chevron {
  transition: transform 0.15s;
}

.var-drawer__chevron--open {
  transform: rotate(180deg);
}

.var-drawer__image-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.var-drawer__image-square {
  aspect-ratio: 1;
  overflow: hidden;
  background: #000;
  border-radius: 4px;
}

.var-drawer__image-square :deep(.n-image) {
  display: block;
  width: 100%;
  height: 100%;
}

/* 6. 依赖关系：原版 n-collapse 三项，项间 16px，内容顶部 16px */
.var-drawer__collapse {
  display: flex;
  flex-direction: column;
}

.var-drawer__collapse-item + .var-drawer__collapse-item {
  /* 原版 n-collapse：项间 margin-top 16 + 头部 padding-top 16 + 1px 分隔线 */
  padding-top: 16px;
  margin-top: 16px;
  border-top: 1px solid var(--vd-divider);
}

.var-drawer__collapse-head {
  display: flex;
  gap: 0;
  align-items: center;
  min-height: 22.4px;
  padding: 0;
  font: inherit;
  font-size: 14px;
  line-height: 22.4px;
  color: var(--vd-title);
  text-align: left;
  cursor: pointer;
  background: none;
  border: 0;
}

.var-drawer__collapse-head:hover {
  color: var(--vt-primary-text);
}

.var-drawer__caret {
  flex: none;
  margin-right: 4px;
  color: var(--vd-text);
  transition: transform 0.15s;
}

.var-drawer__caret--open {
  transform: rotate(90deg);
}

.var-drawer__collapse-body {
  padding-top: 16px;
}

.var-drawer__list {
  margin: 0;
  padding: 0;
  font-size: 14px;
  list-style: none;
}

.var-drawer__list-row {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid var(--vd-divider);
  border-radius: 3px;
}

.var-drawer__list-row:last-child {
  border-bottom: 0;
}

.var-drawer__list-row:hover {
  background: var(--vd-hover);
}

.var-drawer__list-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-drawer__list-size {
  flex: none;
  color: var(--vd-text-2);
}

/* 依赖状态 tag：原版 n-tag，22 高 / 12px / 2 圆角 / 12% 透明底 + 30% 边框 */
.var-drawer__dep-tag {
  flex: none;
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
  border-radius: 2px;
}

.var-drawer__dep-tag--ok {
  color: var(--vd-ok);
  background: color-mix(in srgb, var(--vd-ok) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--vd-ok) 30%, transparent);
}

.var-drawer__dep-tag--missing {
  color: var(--vd-err);
  background: color-mix(in srgb, var(--vd-err) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--vd-err) 30%, transparent);
}

/* 被预设需要：原版 4 列方图卡（圆角 6 / 黑底 / 底部渐变文件名条） */
.var-drawer__preset-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.var-drawer__preset-card {
  position: relative;
  aspect-ratio: 1;
  overflow: hidden;
  background: #000;
  border-radius: 6px;
}

.var-drawer__preset-thumb {
  width: 100%;
  height: 100%;
  background: #000;
}

.var-drawer__preset-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.var-drawer__preset-empty {
  display: grid;
  width: 100%;
  height: 100%;
  color: rgb(255 255 255 / 50%);
  place-items: center;
}

.var-drawer__preset-name {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 6px 6px 6px 12px;
  overflow: hidden;
  font-size: 14px;
  line-height: 1.6;
  color: #fff;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: linear-gradient(rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.5));
}
</style>
