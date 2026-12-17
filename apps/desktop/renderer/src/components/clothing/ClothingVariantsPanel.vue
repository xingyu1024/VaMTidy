<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NIcon, NInput, NPagination, NSpin, NTag, useMessage } from 'naive-ui'
import type { ClothingVariantEntry, ClothingVariantPageResult } from '@vamtidy/contracts'
import AppIcon from '../common/AppIcon.vue'
import EmptyState from '../common/EmptyState.vue'
import { api } from '../../api'
import { mapConcurrent } from '../../utils/concurrency'

/**
 * C-2 变体浏览：一个 `.vap` 一张卡，缩略图优先取 `.vap` 同名图
 * （实测 `..._Black.vap` ↔ `..._Black.jpg`），没有则回退物品缩略图。
 *
 * 12,711 个变体不能一次铺开，服务端分页 24/页；图片按页并发取，
 * 单张失败只影响自己。
 */
const { t } = useI18n()
const message = useMessage()

const keyword = ref('')
const page = ref(1)
const pageSize = ref(24)
const total = ref(0)
const loading = ref(false)
const variants = ref<ClothingVariantEntry[]>([])
const thumbs = reactive<Record<string, string>>({})

function thumbKey(variant: ClothingVariantEntry, entryPath: string): string {
  return `${variant.varPath}|${entryPath}`
}

async function loadThumbs(list: ClothingVariantEntry[]): Promise<void> {
  await mapConcurrent(list, 6, async (variant) => {
    const entryPath = variant.thumbnailPath ?? variant.fallbackThumbnailPath
    if (!entryPath) return
    const key = thumbKey(variant, entryPath)
    if (thumbs[key]) return
    try {
      const result = (await api.clothing.getThumbnail(variant.varPath, entryPath)) as {
        base64: string
        mime: string
      } | null
      if (result) thumbs[key] = `data:${result.mime};base64,${result.base64}`
    } catch {
      // 单张缩略图失败不影响卡片列表
    }
  })
}

let loadSeq = 0

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  try {
    const result = (await api.clothing.getVariants({
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize: pageSize.value
    })) as ClothingVariantPageResult
    if (seq !== loadSeq) return
    variants.value = result.variants
    total.value = result.total
    await loadThumbs(result.variants)
  } catch (error) {
    if (seq === loadSeq) message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

let keywordTimer: ReturnType<typeof setTimeout> | undefined
watch(keyword, () => {
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(() => {
    page.value = 1
    void load()
  }, 300)
})
watch([page, pageSize], () => {
  void load()
})

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  clearTimeout(keywordTimer)
  keywordTimer = undefined
})
</script>

<template>
  <div class="variants">
    <div class="variants__toolbar">
      <NInput
        v-model:value="keyword"
        :placeholder="t('pages.clothing.variantSearchPlaceholder')"
        :input-props="{ 'aria-label': t('pages.clothing.variantSearchPlaceholder') }"
        clearable
        size="medium"
        class="variants__search"
      />
      <span class="variants__count vt-num">
        {{ t('pages.clothing.variantCount', { n: total }) }}
      </span>
    </div>

    <NSpin :show="loading">
      <div v-if="variants.length > 0" class="variants__grid">
        <article
          v-for="variant in variants"
          :key="`${variant.varPath}|${variant.variantPath}`"
          class="variants__card"
          :title="variant.variantPath"
        >
          <div class="variants__thumb">
            <img
              v-if="
                thumbs[
                  thumbKey(variant, variant.thumbnailPath ?? variant.fallbackThumbnailPath ?? '')
                ]
              "
              :src="
                thumbs[
                  thumbKey(variant, variant.thumbnailPath ?? variant.fallbackThumbnailPath ?? '')
                ]
              "
              :alt="variant.name"
              loading="lazy"
            />
            <span v-else class="variants__thumb-empty">
              <NIcon size="22"><AppIcon name="shirt" /></NIcon>
            </span>
            <NTag size="tiny" :bordered="false" class="variants__gender">
              {{ variant.gender }}
            </NTag>
          </div>
          <div class="variants__name">{{ variant.name }}</div>
          <div class="variants__item" :title="variant.itemInternalPath">{{ variant.itemName }}</div>
          <div class="variants__meta" :title="variant.varPath">
            {{ variant.uid ?? variant.varPath.replace(/\\/g, '/').split('/').pop() }}
          </div>
        </article>
      </div>

      <EmptyState
        v-else-if="!loading"
        :description="t('pages.clothing.variantEmpty')"
        :hint="t('pages.clothing.variantEmptyHint')"
      />
    </NSpin>

    <NPagination
      v-if="total > 0"
      v-model:page="page"
      v-model:page-size="pageSize"
      :item-count="total"
      :page-sizes="[12, 24, 48]"
      show-size-picker
      size="small"
      class="variants__pagination"
    />
  </div>
</template>

<style scoped>
.variants {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
}

.variants__toolbar {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.variants__search {
  max-width: 360px;
}

.variants__count {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.variants__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: var(--vt-space-3);
}

.variants__card {
  min-width: 0;
  padding: var(--vt-space-2);
  border: 1px solid var(--vt-border-1);
  border-radius: var(--vt-radius-md);
}

.variants__thumb {
  position: relative;
  height: 120px;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm);
}

.variants__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.variants__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 45%);
}

.variants__gender {
  position: absolute;
  top: 5px;
  left: 6px;
}

.variants__name,
.variants__item,
.variants__meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.variants__name {
  margin-top: 6px;
  font-weight: 500;
}

.variants__item,
.variants__meta {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.variants__pagination {
  align-self: flex-end;
}
</style>
