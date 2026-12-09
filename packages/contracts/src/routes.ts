/**
 * 路由键表 — 与 1.2.2 实测一致：3 个分区、17 个叶子路由、5 个 shell 路由。
 *
 * 取证：`evidence/static/routes.json`（对 app.asar 的 renderer 入口 chunk 提取）。
 * 与旧文档的差异：1.2.2 的 HIDDEN_MENU_ITEMS 为空、不存在 addon / localization
 * 页（旧草案把 1.2.1 的 probe 数据当成了 1.2.2）。见 deviations D-02。
 */

/** 业务分区（侧栏一级）。 */
export const ROUTE_SECTION = {
  launch: 'launch',
  resources: 'resources',
  more: 'more'
} as const

export type RouteSection = (typeof ROUTE_SECTION)[keyof typeof ROUTE_SECTION]

/** 业务叶子路由（侧栏二级，共 17 条）。 */
export const BUSINESS_ROUTE = {
  start: 'start',
  gameBody: 'gameBody',
  demand: 'demand',
  hub: 'hub',
  dataStatistics: 'dataStatistics',
  updates: 'updates',
  libraryDir: 'libraryDir',
  varfile: 'varfile',
  collection: 'collection',
  download: 'download',
  clothing: 'clothing',
  sweep: 'sweep',
  preset: 'preset',
  favorites: 'favorites',
  setting: 'setting',
  theme: 'theme',
  about: 'about'
} as const

export type BusinessRoute = (typeof BUSINESS_ROUTE)[keyof typeof BUSINESS_ROUTE]

/** 引导流程路由（不进侧栏）。 */
export const SHELL_ROUTE = {
  loading: 'loading',
  hello: 'hello',
  bootstrapRecovery: 'bootstrapRecovery',
  bootstrapUpdate: 'bootstrapUpdate',
  bootstrapSecurity: 'bootstrapSecurity'
} as const

export type ShellRoute = (typeof SHELL_ROUTE)[keyof typeof SHELL_ROUTE]

export interface MenuChild {
  route: BusinessRoute
  /** i18n 键，与 1.2.2 的 navigation.items.* 同形，便于文案对齐 */
  labelKey: string
  icon: string
}

export interface MenuSection {
  section: RouteSection
  labelKey: string
  defaultChild: BusinessRoute
  children: readonly MenuChild[]
}

/** 侧栏菜单表。顺序与 1.2.2 一致。 */
export const MENU: readonly MenuSection[] = [
  {
    section: ROUTE_SECTION.launch,
    labelKey: 'navigation.top.launch',
    defaultChild: BUSINESS_ROUTE.start,
    children: [
      { route: BUSINESS_ROUTE.start, labelKey: 'navigation.items.start', icon: 'rocket' },
      { route: BUSINESS_ROUTE.gameBody, labelKey: 'navigation.items.gameBody', icon: 'cube' },
      { route: BUSINESS_ROUTE.demand, labelKey: 'navigation.items.demand', icon: 'symlink' },
      { route: BUSINESS_ROUTE.hub, labelKey: 'navigation.items.hub', icon: 'globe' },
      {
        route: BUSINESS_ROUTE.dataStatistics,
        labelKey: 'navigation.items.dataStatistics',
        icon: 'chart'
      },
      { route: BUSINESS_ROUTE.updates, labelKey: 'navigation.items.updates', icon: 'refresh' }
    ]
  },
  {
    section: ROUTE_SECTION.resources,
    labelKey: 'navigation.top.resources',
    defaultChild: BUSINESS_ROUTE.libraryDir,
    children: [
      { route: BUSINESS_ROUTE.libraryDir, labelKey: 'navigation.items.libraryDir', icon: 'folder' },
      { route: BUSINESS_ROUTE.varfile, labelKey: 'navigation.items.varfile', icon: 'file' },
      {
        route: BUSINESS_ROUTE.collection,
        labelKey: 'navigation.items.collection',
        icon: 'collection'
      },
      { route: BUSINESS_ROUTE.download, labelKey: 'navigation.items.download', icon: 'download' },
      { route: BUSINESS_ROUTE.clothing, labelKey: 'navigation.items.clothing', icon: 'shirt' },
      { route: BUSINESS_ROUTE.sweep, labelKey: 'navigation.items.sweep', icon: 'sweep' },
      { route: BUSINESS_ROUTE.preset, labelKey: 'navigation.items.preset', icon: 'preset' },
      { route: BUSINESS_ROUTE.favorites, labelKey: 'navigation.items.favorites', icon: 'star' }
    ]
  },
  {
    section: ROUTE_SECTION.more,
    labelKey: 'navigation.top.more',
    defaultChild: BUSINESS_ROUTE.setting,
    children: [
      { route: BUSINESS_ROUTE.setting, labelKey: 'navigation.items.setting', icon: 'settings' },
      { route: BUSINESS_ROUTE.theme, labelKey: 'navigation.items.theme', icon: 'palette' },
      { route: BUSINESS_ROUTE.about, labelKey: 'navigation.items.about', icon: 'info' }
    ]
  }
] as const

/** 17 条业务路由的平铺清单（用于守卫与测试）。 */
export const ALL_BUSINESS_ROUTES: readonly BusinessRoute[] = MENU.flatMap((s) =>
  s.children.map((c) => c.route)
)

/** 路由 → 所属分区的反查表。 */
export const ROUTE_TO_SECTION: Readonly<Record<BusinessRoute, RouteSection>> = Object.fromEntries(
  MENU.flatMap((s) => s.children.map((c) => [c.route, s.section] as const))
) as Record<BusinessRoute, RouteSection>
