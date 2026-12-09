<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NModal, NSpin, NTag } from 'naive-ui'
import type { ClothingItem, ClothingLooseResult } from '@vamtidy/contracts'
import EmptyState from '../common/EmptyState.vue'
import ClothingCard from '../clothing/ClothingCard.vue'
import { api } from '../../api'
import { formatBytes } from '../../utils/format'
import { joinRoot } from '../../utils/path'

/**
 * 本地散装服饰盘点（服饰设计 §4.6 / P-9）。
 *
 * 散装 = 游戏目录 `Custom/Clothing/<性别>/<作者>/<物品>/` 下的 `.vam`，
 * 不装在 VAR 里。数据走 `clothing.parseCustom`，与 VAR 索引**分开**：
 * 索引主键是 varPath，散装条目没有包。
 *
 * 只读：列清单、汇总体积、打开所在目录。不提供「搬进 AddonPackages」的
 * 一键操作 —— 散装目录的引用路径会写进场景/预设，搬动会让已有引用失配。
 */
const props = defineProps<{
  show: boolean
  gameRoot: string
}>()

const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>()

const { t } = useI18n()

const loading = ref(false)
const loaded = ref(false)
const items = ref<ClothingItem[]>([])
const invalid = ref(0)
const error = ref('')
/** 散装条目的缩略图：走 `image.compressThumbnail` 直接读磁盘文件。 */
const thumbs = ref<Record<string, string>>({})

const totalBytes = computed(() => items.value.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0))

const genderGroups = computed(() => {
  const map = new Map<string, ClothingItem[]>()
  for (const item of items.value) {
    const bucket = map.get(item.gender)
    if (bucket) bucket.push(item)
    else map.set(item.gender, [item])
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([gender, list]) => ({ gender, items: list }))
})

function keyOf(item: ClothingItem): string {
  return `${item.varPath}|${item.vamPath ?? item.internalPath}`
}

async function loadThumb(item: ClothingItem): Promise<void> {
  if (!item.thumbnailPath || !props.gameRoot) return
  const key = keyOf(item)
  if (thumbs.value[key]) return
  try {
    // `thumbnailPath` 是相对库根的正斜杠路径；散装文件在磁盘上真实存在。
    const absolute = joinRoot(props.gameRoot, item.thumbnailPath)
    const result = (await api.image.compressThumbnail(absolute)) as {
      base64: string
      mime: string
    } | null
    if (result)
      thumbs.value = { ...thumbs.value, [key]: `data:${result.mime};base64,${result.base64}` }
  } catch {
    // 单张缩略图失败不影响清单
  }
}

async function scan(): Promise<void> {
  if (!props.gameRoot) return
  loading.value = true
  error.value = ''
  try {
    const result = (await api.clothing.parseCustom(props.gameRoot)) as ClothingLooseResult
    items.value = result.items
    invalid.value = result.invalid
    loaded.value = true
    void Promise.all(result.items.map((item) => loadThumb(item)))
  } catch (caught) {
    error.value = t('pages.clothing.loose.failed', {
      message: caught instanceof Error ? caught.message : String(caught)
    })
    items.value = []
    invalid.value = 0
  } finally {
    loading.value = false
  }
}

function close(): void {
  emit('update:show', false)
}

async function openFolder(item: ClothingItem): Promise<void> {
  await api.path.openFolder(item.varPath).catch(() => undefined)
}

watch(
  () => props.show,
  (show) => {
    if (show && !loaded.value) void scan()
  },
  { immediate: true }
)
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('pages.clothing.loose.title')"
    style="width: 720px"
    @update:show="
      (value: boolean) => {
        if (!value) close()
      }
    "
  >
    <div class="loose">
      <p class="loose__hint">{{ t('pages.clothing.loose.hint') }}</p>

      <div class="loose__bar">
        <span class="loose__count vt-num">
          {{ t('pages.clothing.loose.count', { n: items.length }) }} ·
          {{ formatBytes(totalBytes) }}
        </span>
        <NTag v-if="invalid > 0" size="small" type="warning" :bordered="false">
          {{ t('pages.clothing.loose.invalid', { n: invalid }) }}
        </NTag>
        <div class="loose__spacer" />
        <NButton size="small" secondary :loading="loading" @click="scan">
          {{ t('pages.clothing.loose.rescan') }}
        </NButton>
      </div>

      <p v-if="error" class="loose__error">{{ error }}</p>

      <NSpin :show="loading">
        <div v-if="items.length > 0" class="loose__groups">
          <section v-for="group in genderGroups" :key="group.gender" class="loose__group">
            <header class="loose__group-head">
              <span class="loose__gender">{{ group.gender }}</span>
              <span class="loose__group-count vt-num">{{ group.items.length }}</span>
            </header>
            <div class="loose__grid">
              <ClothingCard
                v-for="item in group.items"
                :key="keyOf(item)"
                :item="item"
                :thumb="thumbs[keyOf(item)]"
                loose
                @toggle="void openFolder(item)"
                @raw="void openFolder(item)"
              />
            </div>
          </section>
        </div>
        <EmptyState
          v-else-if="!loading"
          :description="t('pages.clothing.loose.empty')"
          :hint="t('pages.clothing.loose.emptyHint')"
        >
          <template #action>
            <NButton size="small" secondary :loading="loading" @click="scan">
              {{ t('pages.clothing.loose.rescan') }}
            </NButton>
          </template>
        </EmptyState>
      </NSpin>
    </div>

    <template #footer>
      <div class="loose__footer">
        <NButton size="small" @click="close">{{ t('pages.clothing.loose.close') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.loose {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  max-height: 62vh;
  overflow: auto;
}

.loose__hint {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.6;
  color: var(--vt-text-tertiary);
}

.loose__bar {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.loose__count {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.loose__spacer {
  flex: 1;
}

.loose__error {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-error);
}

.loose__groups {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
}

.loose__group-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding-bottom: var(--vt-space-1);
  border-bottom: 1px solid var(--vt-divider);
}

.loose__gender {
  font-size: var(--vt-font-size-base);
  font-weight: 400;
  color: var(--vt-text-primary);
}

.loose__group-count {
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.loose__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: var(--vt-space-3);
  margin-top: var(--vt-space-2);
}

.loose__footer {
  display: flex;
  justify-content: flex-end;
}
</style>
