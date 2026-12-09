<script setup lang="ts">
import { computed, onMounted, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import type { DirDetailEntry } from '@vamtidy/contracts'
import { joinRoot } from '../../utils/path'

/**
 * 库目录管理（原版 libraryDir）。
 *
 * 对齐原版 1.2.2 实测布局：标题下左对齐「添加库目录」描边按钮；每张目录卡
 * 头部为图标 + 名称 + 修改/删除图标按钮，中部路径条，底部左侧「N VARs +
 * 有效/无效」徽章、右侧「打开」按钮。VAR 计数取 AddonPackages 顶层 .var
 * 文件数（轻量 readDir，不做递归扫描）；有效性按库根是否存在判定。
 */

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const roots = computed(() => appStore.gameRoots)

interface RootInfo {
  valid: boolean
  count: number | null
}
const info = reactive<Record<string, RootInfo>>({})

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

async function loadInfo(root: string): Promise<void> {
  try {
    const valid = (await api.fs.exists(root)) as boolean
    let count: number | null = null
    if (valid) {
      const addonDir = joinRoot(root, 'AddonPackages')
      try {
        const entries = (await api.fs.readDir(addonDir)) as DirDetailEntry[]
        count = entries.filter(
          (e) => !e.isDirectory && e.name.toLowerCase().endsWith('.var')
        ).length
      } catch {
        count = 0
      }
    }
    info[root] = { valid, count }
  } catch {
    info[root] = { valid: false, count: null }
  }
}

function loadAll(): void {
  for (const root of roots.value) void loadInfo(root)
}

onMounted(loadAll)
watch(roots, loadAll)

async function addRoot(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked) return
  await appStore.addGameRoot(picked)
  message.success(t('pages.libraryDir.rootAdded', { path: picked }))
}

async function editRoot(oldPath: string): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked !== 'string' || !picked || picked === oldPath) return
  const wasActive = appStore.activeGameRoot === oldPath
  await appStore.removeGameRoot(oldPath)
  await appStore.addGameRoot(picked)
  if (wasActive) await appStore.setActiveRoot(picked)
}

async function removeRoot(path: string): Promise<void> {
  await appStore.removeGameRoot(path)
}

async function setActive(path: string): Promise<void> {
  await appStore.setActiveRoot(path)
}

async function openRoot(path: string): Promise<void> {
  await api.path.openFolder(path)
}
</script>

<template>
  <section class="library-page">
    <PageTitle :title="t('pages.libraryDir.title')" />

    <div class="library-page__toolbar">
      <NButton size="small" @click="addRoot">
        <template #icon
          ><NIcon><AppIcon name="folder" /></NIcon
        ></template>
        {{ t('pages.libraryDir.addRoot') }}
      </NButton>
    </div>

    <div class="library">
      <div v-if="roots.length > 0" class="library__grid">
        <article
          v-for="root in roots"
          :key="root"
          class="library__card"
          :class="{ 'library__card--active': root === appStore.activeGameRoot }"
        >
          <header class="library__head">
            <span class="library__icon">
              <NIcon size="18"><AppIcon name="folder" /></NIcon>
            </span>
            <span class="library__name">{{ rootName(root) }}</span>
            <span v-if="root === appStore.activeGameRoot" class="library__badge">
              {{ t('pages.libraryDir.active') }}
            </span>
            <NButton
              quaternary
              circle
              size="tiny"
              :aria-label="t('pages.libraryDir.editRoot')"
              @click="editRoot(root)"
            >
              <template #icon
                ><NIcon size="15"><AppIcon name="settings" /></NIcon
              ></template>
            </NButton>
            <NButton
              quaternary
              circle
              size="tiny"
              type="error"
              :aria-label="t('pages.libraryDir.removeRoot')"
              @click="removeRoot(root)"
            >
              <template #icon
                ><NIcon size="15"><AppIcon name="sweep" /></NIcon
              ></template>
            </NButton>
          </header>

          <div class="library__body">
            <div class="library__path" :title="root">
              <span class="library__path-text">{{ root }}</span>
            </div>
          </div>

          <footer class="library__foot">
            <div class="library__meta">
              <span class="library__count vt-num">{{ info[root]?.count ?? '—' }}</span>
              <span class="library__unit">{{ t('pages.libraryDir.varsUnit') }}</span>
              <span
                class="library__valid"
                :class="info[root]?.valid ? 'library__valid--ok' : 'library__valid--bad'"
              >
                {{
                  info[root]?.valid ? t('pages.libraryDir.valid') : t('pages.libraryDir.invalid')
                }}
              </span>
            </div>
            <div class="library__actions">
              <NButton
                size="small"
                :disabled="root === appStore.activeGameRoot"
                @click="setActive(root)"
              >
                {{ t('pages.libraryDir.setActive') }}
              </NButton>
              <NButton size="small" @click="openRoot(root)">
                <template #icon
                  ><NIcon><AppIcon name="folder" /></NIcon
                ></template>
                {{ t('pages.libraryDir.open') }}
              </NButton>
            </div>
          </footer>
        </article>
      </div>

      <EmptyState v-else :description="t('pages.start.noRoot')" :hint="t('bootstrap.helloHint')">
        <template #action>
          <NButton type="primary" @click="addRoot">{{ t('pages.libraryDir.addRoot') }}</NButton>
        </template>
      </EmptyState>
    </div>
  </section>
</template>

<style scoped>
.library-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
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

.library__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: var(--vt-space-4);
  padding-bottom: var(--vt-space-5);
}

.library__card {
  display: flex;
  flex-direction: column;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition: border-color 0.2s ease;
}

.library__card--active {
  border-color: color-mix(in srgb, var(--vt-primary) 42%, transparent);
}

.library__head {
  display: flex;
  gap: var(--vt-space-2-5);
  align-items: center;
  padding: var(--vt-space-4) var(--vt-space-4) 0;
}

.library__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: #18a058;
  background: rgb(24 160 88 / 15%);
  border-radius: var(--vt-radius-lg);
}

.library__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library__badge {
  flex-shrink: 0;
  padding: 2px 8px;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 16%, transparent);
  border-radius: var(--vt-radius-sm);
}

.library__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding: var(--vt-space-3) var(--vt-space-4) var(--vt-space-4);
}

.library__path {
  display: flex;
  align-items: center;
  padding: 6px 10px;
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-md);
}

.library__path-text {
  width: 100%;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.8;
}

.library__foot {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--vt-space-4) var(--vt-space-4);
}

.library__meta {
  display: flex;
  gap: var(--vt-space-2);
  align-items: baseline;
}

.library__count {
  font-size: var(--vt-font-size-xl);
  font-weight: 400;
}

.library__unit {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.library__valid {
  padding: 2px 8px;
  font-size: var(--vt-font-size-xs);
  border-radius: var(--vt-radius-sm);
}

.library__valid--ok {
  color: var(--vt-success);
  background: color-mix(in srgb, var(--vt-success) 14%, transparent);
}

.library__valid--bad {
  color: var(--vt-error);
  background: color-mix(in srgb, var(--vt-error) 14%, transparent);
}

.library__actions {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}
</style>
