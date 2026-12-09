<script setup lang="ts">
import { computed, onMounted, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { joinRoot } from '../../utils/path'

/**
 * 我的游戏本体（原版 gameBody）。
 *
 * 对齐原版 1.2.2 实测布局：标题下「录入游戏本体」主按钮；每个本体一张卡，
 * 头部图标 + 名称 + 打开位置/修改/删除按钮，中部 VaM.exe 路径条，底部
 * 「路径有效/无效」徽章。本仓以库根作为一个本体，exe 取根目录下 VaM.exe，
 * 有效性按该 exe 是否存在判定（原版另有 NTFS 硬盘标签，本仓不做文件系统
 * 类型探测，见 D-23）。
 */

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const roots = computed(() => appStore.gameRoots)

const exePath = reactive<Record<string, string>>({})
const valid = reactive<Record<string, boolean>>({})
/** 原版「NTFS 硬盘」标签：按 exe 所在卷探测（`system.checkNtfs`，主进程带缓存）。 */
const ntfs = reactive<Record<string, boolean>>({})

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

async function loadBody(root: string): Promise<void> {
  const exe = joinRoot(root, 'VaM.exe')
  exePath[root] = exe
  try {
    valid[root] = (await api.fs.exists(exe)) as boolean
  } catch {
    valid[root] = false
  }
  try {
    ntfs[root] = (await api.system.checkNtfs(exe)) as boolean
  } catch {
    ntfs[root] = false
  }
}

function loadAll(): void {
  for (const root of roots.value) void loadBody(root)
}

onMounted(loadAll)
watch(roots, loadAll)

async function addBody(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked) return
  await appStore.addGameRoot(picked)
  message.success(t('pages.gameBody.bodyAdded', { path: picked }))
}

async function editBody(oldPath: string): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked || picked === oldPath) return
  const wasActive = appStore.activeGameRoot === oldPath
  await appStore.removeGameRoot(oldPath)
  await appStore.addGameRoot(picked)
  if (wasActive) await appStore.setActiveRoot(picked)
}

async function removeBody(path: string): Promise<void> {
  await appStore.removeGameRoot(path)
}

async function openLocation(path: string): Promise<void> {
  await api.path.openFolder(path)
}
</script>

<template>
  <section class="body-page">
    <PageTitle :title="t('pages.gameBody.title')" />

    <div class="body-page__toolbar">
      <NButton type="primary" size="small" @click="addBody">
        <template #icon
          ><NIcon><AppIcon name="cube" /></NIcon
        ></template>
        {{ t('pages.gameBody.addBody') }}
      </NButton>
    </div>

    <div class="body-page__body">
      <div v-if="roots.length > 0" class="body-list">
        <article v-for="root in roots" :key="root" class="body-card">
          <header class="body-card__head">
            <span class="body-card__icon">
              <NIcon size="18"><AppIcon name="cube" /></NIcon>
            </span>
            <span class="body-card__name">{{ rootName(root) }}</span>
            <div class="body-card__actions">
              <NButton size="small" @click="openLocation(root)">
                <template #icon
                  ><NIcon><AppIcon name="folder" /></NIcon
                ></template>
                {{ t('pages.gameBody.openLocation') }}
              </NButton>
              <NButton size="small" @click="editBody(root)">
                {{ t('pages.gameBody.edit') }}
              </NButton>
              <NButton size="small" quaternary type="error" @click="removeBody(root)">
                {{ t('pages.gameBody.delete') }}
              </NButton>
            </div>
          </header>

          <div class="body-card__path" :title="exePath[root]">
            <NIcon size="14" class="body-card__path-icon"><AppIcon name="file" /></NIcon>
            <span class="body-card__path-text">{{ exePath[root] ?? root }}</span>
          </div>

          <div class="body-card__tags">
            <span class="body-tag" :class="valid[root] ? 'body-tag--ok' : 'body-tag--bad'">
              {{ valid[root] ? t('pages.gameBody.pathValid') : t('pages.gameBody.pathInvalid') }}
            </span>
            <!-- 原版同款：NTFS 卷才显示绿色「NTFS 硬盘」标签 -->
            <span v-if="ntfs[root]" class="body-tag body-tag--ok">
              {{ t('pages.gameBody.ntfsDisk') }}
            </span>
          </div>
        </article>
      </div>

      <EmptyState v-else :description="t('pages.gameBody.notDetected')">
        <template #action>
          <NButton type="primary" @click="addBody">{{ t('pages.gameBody.addBody') }}</NButton>
        </template>
      </EmptyState>
    </div>
  </section>
</template>

<style scoped>
.body-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  height: 100%;
  min-height: 0;
}

.body-page__toolbar {
  display: flex;
  flex: none;
}

.body-page__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.body-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding-bottom: var(--vt-space-5);
}

.body-card {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-4);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.body-card__head {
  display: flex;
  gap: var(--vt-space-2-5);
  align-items: center;
}

.body-card__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 15%, transparent);
  border-radius: var(--vt-radius-lg);
}

.body-card__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.body-card__actions {
  display: flex;
  flex: none;
  gap: var(--vt-space-2);
}

.body-card__path {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 6px 10px;
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-md);
}

.body-card__path-icon {
  flex: none;
  color: var(--vt-text-tertiary);
}

.body-card__path-text {
  width: 100%;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.8;
}

.body-card__tags {
  display: flex;
  gap: var(--vt-space-2);
}

.body-tag {
  padding: 2px 10px;
  font-size: var(--vt-font-size-xs);
  border-radius: var(--vt-radius-sm);
}

.body-tag--ok {
  color: var(--vt-success);
  background: color-mix(in srgb, var(--vt-success) 14%, transparent);
}

.body-tag--bad {
  color: var(--vt-error);
  background: color-mix(in srgb, var(--vt-error) 14%, transparent);
}
</style>
