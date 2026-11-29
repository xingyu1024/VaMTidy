import { h, type VNode } from 'vue'
import { NIcon } from 'naive-ui'
import AppIcon from './AppIcon.vue'

/**
 * 菜单图标映射。
 *
 * 键是 **icons.ts 里的图标名**（取自 contracts 的 MenuChild.icon），不是路由名——
 * 早先按路由名取表导致全部落到 `dot` 兜底，侧栏看起来像一排小圆点。
 * 图标全部为自绘内联 SVG（见 AppIcon.vue），不引用第三方图标库。
 */
const ICON_ALIASES: Record<string, string> = {
  // 分区的图标在 MenuSection 上没有 icon 字段，按语义就近映射
  launch: 'rocket',
  resources: 'folder',
  more: 'settings'
}

export function renderMenuIcon(key: string, size?: number): () => VNode {
  const name = ICON_ALIASES[key] ?? key
  return () => h(NIcon, { size }, { default: () => h(AppIcon, { name }) })
}
