import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { BUSINESS_ROUTE, MENU, SHELL_ROUTE } from '@vamtidy/contracts'

/**
 * 路由表。
 *
 * 形态与 1.2.2 一致：
 *   - hash 模式；
 *   - 5 条 shell 路由（/loading、/hello、/bootstrap-*）；
 *   - 3 个业务分区，每个分区 `/section/defaultChild` 为默认跳转；
 *   - 叶子路由 `/section/leaf`，另生成 `/leaf` 兼容跳转（原版同样保留 compat 路由）。
 *
 * 差异：原版按服务端下发的 routeIds 动态 addRoute；本仓一次性装全量（D-10）。
 */

const shellRoutes: RouteRecordRaw[] = [
  // 根路径先落到 loading：由 LoadingPage 读配置后决定去 /hello 还是业务页
  // （与 1.2.2 的启动顺序一致，不能在路由层直接跳业务页）
  { path: '/', redirect: `/${SHELL_ROUTE.loading}` },
  {
    path: `/${SHELL_ROUTE.loading}`,
    name: SHELL_ROUTE.loading,
    component: () => import('../pages/shell/LoadingPage.vue')
  },
  {
    path: `/${SHELL_ROUTE.hello}`,
    name: SHELL_ROUTE.hello,
    component: () => import('../pages/shell/HelloPage.vue')
  },
  {
    path: `/${SHELL_ROUTE.bootstrapRecovery}`,
    name: SHELL_ROUTE.bootstrapRecovery,
    component: () => import('../pages/shell/BootstrapRecoveryPage.vue')
  },
  {
    path: `/${SHELL_ROUTE.bootstrapUpdate}`,
    name: SHELL_ROUTE.bootstrapUpdate,
    component: () => import('../pages/shell/BootstrapUpdatePage.vue')
  },
  {
    path: `/${SHELL_ROUTE.bootstrapSecurity}`,
    name: SHELL_ROUTE.bootstrapSecurity,
    component: () => import('../pages/shell/BootstrapSecurityPage.vue')
  }
]

/** 业务页面组件映射。新增页面时在此加一行，菜单表在 contracts 里维护。 */
const PAGE_COMPONENTS: Record<string, () => Promise<unknown>> = {
  [BUSINESS_ROUTE.start]: () => import('../pages/launch/StartPage.vue'),
  [BUSINESS_ROUTE.gameBody]: () => import('../pages/launch/GameBodyPage.vue'),
  [BUSINESS_ROUTE.demand]: () => import('../pages/launch/DemandPage.vue'),
  [BUSINESS_ROUTE.hub]: () => import('../pages/launch/HubPage.vue'),
  [BUSINESS_ROUTE.dataStatistics]: () => import('../pages/launch/DataStatisticsPage.vue'),
  [BUSINESS_ROUTE.updates]: () => import('../pages/launch/UpdatesPage.vue'),
  [BUSINESS_ROUTE.libraryDir]: () => import('../pages/resources/LibraryDirPage.vue'),
  [BUSINESS_ROUTE.varfile]: () => import('../pages/resources/VarFilePage.vue'),
  [BUSINESS_ROUTE.collection]: () => import('../pages/resources/CollectionPage.vue'),
  [BUSINESS_ROUTE.download]: () => import('../pages/resources/DownloadPage.vue'),
  [BUSINESS_ROUTE.clothing]: () => import('../pages/resources/ClothingPage.vue'),
  [BUSINESS_ROUTE.sweep]: () => import('../pages/resources/SweepPage.vue'),
  [BUSINESS_ROUTE.preset]: () => import('../pages/resources/PresetPage.vue'),
  [BUSINESS_ROUTE.favorites]: () => import('../pages/resources/FavoritesPage.vue'),
  [BUSINESS_ROUTE.setting]: () => import('../pages/more/SettingPage.vue'),
  [BUSINESS_ROUTE.theme]: () => import('../pages/more/ThemePage.vue'),
  [BUSINESS_ROUTE.about]: () => import('../pages/more/AboutPage.vue')
}

export function buildBusinessRoutes(): RouteRecordRaw[] {
  return MENU.map((section) => ({
    path: `/${section.section}`,
    name: section.section,
    component: () => import('../layouts/ShellLayout.vue'),
    redirect: `/${section.section}/${section.defaultChild}`,
    children: section.children.map((child) => ({
      path: child.route,
      name: child.route,
      component: PAGE_COMPONENTS[child.route],
      meta: { section: section.section, labelKey: child.labelKey }
    }))
  }))
}

/** 原版为每个叶子额外提供 `/leaf` → `/section/leaf` 的兼容跳转。 */
export function buildCompatRoutes(): RouteRecordRaw[] {
  return MENU.flatMap((section) =>
    section.children.map((child) => ({
      path: `/${child.route}`,
      name: `compat-${child.route}`,
      redirect: `/${section.section}/${child.route}`
    }))
  )
}

export function createAppRouter() {
  return createRouter({
    history: createWebHashHistory(),
    routes: [...shellRoutes, ...buildBusinessRoutes(), ...buildCompatRoutes()]
  })
}

export const router = createAppRouter()

router.onError((error, to) => {
  console.error('路由导航失败', { error, to: to.fullPath })
})
