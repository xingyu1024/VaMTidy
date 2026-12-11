<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NTag } from 'naive-ui'
import { VAR_CATEGORY_ORDER, type VarCategory } from '@vamtidy/vam-formats'

/**
 * VAR 类型标签（对齐 1.2.2 `CategoryTag`，`assets/AllAddonTreeSelect-*.js`）。
 *
 * 原版实测：`bordered: false`，底色 = 分类色 + 按亮度算出的 alpha 后缀，
 * 文字色 = 分类色本身。色板取自原版（与本仓 `VAR_CATEGORY_COLORS` 不同——
 * 那是 Var 列表的标签色，这里是「缺失依赖」行里的小标签，两套都是原版真实值）：
 * 外观 #FF7484 / 服饰 #7D74FF / 发型 #00922C / 场景 #FF7E7E /
 * 插件 #006AFF / 姿势 #3B84B1 / 资产 #FFAF69 / 其他 #828282。
 *
 * 原版 `_0x316a1f` 按 `Looks`/`Clothes`/... 大写首字母匹配；本仓分类键是小写
 * （`looks`/`clothes`/…），故先做一次大小写无关的归一。
 */

const props = defineProps<{
  /** 本仓分类键（`looks`/`clothes`/…）或原版写法（`Looks`/`Clothes`/…） */
  category?: string | null
}>()

const { t } = useI18n()

/** 原版 `MissingDeps` 标签色板（实测值，勿与列表标签色混用）。 */
const TAG_COLORS: Readonly<Record<string, string>> = {
  looks: '#FF7484',
  clothes: '#7D74FF',
  hair: '#00922C',
  scene: '#FF7E7E',
  plugin: '#006AFF',
  pose: '#3B84B1',
  assets: '#FFAF69',
  other: '#828282'
}

/** 原版 `_0x1aa8bb`：按感知亮度（0.2126R+0.7152G+0.0722B）给底色补 alpha。 */
function withAlpha(hex: string): string {
  if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) return hex
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  let alpha: number
  if (luminance > 200) alpha = 50
  else if (luminance > 150) alpha = 40
  else if (luminance > 100) alpha = 30
  else if (luminance > 50) alpha = 24
  else alpha = 20
  return `${hex}${alpha.toString(16).padStart(2, '0')}`
}

const normalized = computed<VarCategory>(() => {
  const raw = (props.category ?? '').trim().toLowerCase()
  return (VAR_CATEGORY_ORDER as readonly string[]).includes(raw) ? (raw as VarCategory) : 'other'
})

const color = computed(() => TAG_COLORS[normalized.value] ?? TAG_COLORS.other)
const background = computed(() => withAlpha(color.value))
const label = computed(() => t(`pages.varfile.categories.${normalized.value}`))
</script>

<template>
  <NTag
    size="small"
    :bordered="false"
    class="category-tag"
    :style="{ background, color }"
    :color="{ color: background, textColor: color }"
  >
    {{ label }}
  </NTag>
</template>

<style scoped>
.category-tag {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
}
</style>
