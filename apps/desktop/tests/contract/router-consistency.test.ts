import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { ALL_BUSINESS_ROUTES, MENU, SHELL_ROUTE } from '@vamtidy/contracts'

const RENDERER_SRC = resolve(__dirname, '../../renderer/src')

const routerSource = readFileSync(resolve(RENDERER_SRC, 'router/index.ts'), 'utf8')

describe('路由与契约一致性', () => {
  it('router 的 PAGE_COMPONENTS 覆盖全部 17 条业务路由', () => {
    for (const route of ALL_BUSINESS_ROUTES) {
      expect(routerSource.includes(`BUSINESS_ROUTE.${route}]`), `缺少页面映射：${route}`).toBe(true)
    }
  })

  it('5 条 shell 路由全部声明', () => {
    for (const shell of Object.values(SHELL_ROUTE)) {
      expect(routerSource.includes(`SHELL_ROUTE.${shell}`), `缺少 shell 路由：${shell}`).toBe(true)
    }
  })

  it('不存在 1.2.1 遗留的 addon / localization 映射', () => {
    expect(routerSource).not.toContain('addon')
    expect(routerSource).not.toContain('localization')
  })

  it('使用 hash 路由（与 1.2.2 一致）', () => {
    expect(routerSource).toContain('createWebHashHistory')
  })
})

describe('页面文件存在性', () => {
  const PAGE_DIRS = {
    launch: [
      'StartPage',
      'GameBodyPage',
      'DemandPage',
      'HubPage',
      'DataStatisticsPage',
      'UpdatesPage'
    ],
    resources: [
      'LibraryDirPage',
      'VarFilePage',
      'CollectionPage',
      'DownloadPage',
      'ClothingPage',
      'SweepPage',
      'PresetPage',
      'FavoritesPage'
    ],
    more: ['SettingPage', 'ThemePage', 'AboutPage']
  }

  it('launch 段 6 个页面文件齐全', () => {
    const files = readdirSync(resolve(RENDERER_SRC, 'pages/launch'))
    for (const name of PAGE_DIRS.launch) expect(files).toContain(`${name}.vue`)
  })

  it('resources 段 8 个页面文件齐全', () => {
    const files = readdirSync(resolve(RENDERER_SRC, 'pages/resources'))
    for (const name of PAGE_DIRS.resources) expect(files).toContain(`${name}.vue`)
  })

  it('more 段 3 个页面文件齐全', () => {
    const files = readdirSync(resolve(RENDERER_SRC, 'pages/more'))
    for (const name of PAGE_DIRS.more) expect(files).toContain(`${name}.vue`)
  })

  it('shell 段 5 个页面文件齐全', () => {
    const files = readdirSync(resolve(RENDERER_SRC, 'pages/shell'))
    expect(files.sort()).toEqual(
      [
        'BootstrapRecoveryPage.vue',
        'BootstrapSecurityPage.vue',
        'BootstrapUpdatePage.vue',
        'HelloPage.vue',
        'LoadingPage.vue'
      ].sort()
    )
  })
})

describe('菜单渲染', () => {
  it('ShellLayout 从 contracts 的 MENU 生成菜单，无硬编码路由', () => {
    const layout = readFileSync(resolve(RENDERER_SRC, 'layouts/ShellLayout.vue'), 'utf8')
    expect(layout).toContain("from '@vamtidy/contracts'")
    expect(layout).toContain('MENU.map')
  })

  /**
   * 两级菜单（与 1.2.2 实测一致）：
   *   顶栏水平菜单 = 分区，key 用裸分区名；
   *   侧栏 = 当前分区的叶子项，key 用 `/section/leaf` 路径。
   * 两套 key 落在不同 NMenu 实例里，不存在冲突。
   */
  it('顶栏按分区生成、侧栏按当前分区叶子生成', () => {
    const layout = readFileSync(resolve(RENDERER_SRC, 'layouts/ShellLayout.vue'), 'utf8')
    // 顶栏：分区 key
    expect(layout).toMatch(/key:\s*section\.section/)
    // 侧栏：叶子 key 为 `/section/leaf`
    expect(layout).toContain('`/${section.section}/${child.route}`')
    // 侧栏只取当前分区
    expect(layout).toContain('currentSection')
  })

  it('每个分区都有 defaultChild，可生成默认跳转', () => {
    for (const section of MENU) {
      expect(section.defaultChild).toBeTruthy()
    }
  })
})
