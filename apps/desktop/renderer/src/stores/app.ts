import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  ALL_BUSINESS_ROUTES,
  MENU,
  STORE_KEY,
  type BusinessRoute,
  type LocaleCode,
  type ThemeMode
} from '@vamtidy/contracts'
import { api } from '../api'
import { setLocale } from '../i18n'
import { DEFAULT_PRIMARY } from '../theme/color'

/** 主色格式守卫：只接受 `#RRGGBB`。 */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/**
 * 应用级 store：主题、语言、库根、门控状态。
 *
 * 与 1.2.2 的差异（D-10）：原版启动后由服务端下发 authorizedRouteIds 再动态
 * 安装路由；本仓路由全量安装（本地恒放行），store 只负责记录 UI 状态。
 */
export const useAppStore = defineStore('app', () => {
  const theme = ref<ThemeMode>('dark')
  const systemDark = ref(
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  )
  const locale = ref<LocaleCode>('zh-CN')
  /** 主色：与原版一致由用户自选，默认 #FF7692（1.2.2 实测默认值） */
  const primaryColor = ref<string>(DEFAULT_PRIMARY)
  /** 底部状态栏灰色背景（原版个性化页开关；默认 false 即主色实底） */
  const statusBarGray = ref(false)
  const gameRoots = ref<string[]>([])
  const activeGameRoot = ref('')
  const ready = ref(false)

  /** 实际生效的深浅色：`auto` 跟随系统，其余取自身。 */
  const effectiveTheme = computed<'dark' | 'light'>(() => {
    if (theme.value !== 'auto') return theme.value
    return systemDark.value ? 'dark' : 'light'
  })

  const isDark = computed(() => effectiveTheme.value === 'dark')

  /** 当前可访问的业务路由：本仓恒为全量。 */
  const authorizedRoutes = computed<readonly BusinessRoute[]>(() => ALL_BUSINESS_ROUTES)

  function applyThemeAttr(): void {
    document.documentElement.setAttribute('data-theme', effectiveTheme.value)
  }

  async function hydrate(): Promise<void> {
    // 逐键容错：任一键读取失败（未登记 / 类型异常）不再让后面的键全部丢失。
    const read = async (key: string): Promise<unknown> => {
      try {
        return await api.store.get(key)
      } catch {
        return undefined
      }
    }
    const [storedTheme, storedLocale, roots, active, primary, grayBar] = await Promise.all([
      read(STORE_KEY.theme),
      read(STORE_KEY.locale),
      read(STORE_KEY.gameRoots),
      read(STORE_KEY.activeGameRoot),
      read(STORE_KEY.primaryColor),
      read(STORE_KEY.statusBarGray)
    ])

    if (storedTheme === 'dark' || storedTheme === 'light' || storedTheme === 'auto') {
      theme.value = storedTheme
    }
    if (storedLocale === 'zh-CN' || storedLocale === 'en-US') {
      locale.value = storedLocale
      setLocale(storedLocale)
    }
    if (Array.isArray(roots)) gameRoots.value = roots as string[]
    if (typeof active === 'string') activeGameRoot.value = active
    if (typeof primary === 'string' && HEX_COLOR.test(primary)) primaryColor.value = primary
    if (typeof grayBar === 'boolean') statusBarGray.value = grayBar

    applyThemeAttr()
    // `auto` 模式下系统切换深浅色要跟着变，否则 CSS 变量与 Naive 主题会脱节。
    if (typeof window !== 'undefined' && window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
        systemDark.value = event.matches
        if (theme.value === 'auto') applyThemeAttr()
      })
    }
    ready.value = true
  }

  async function setTheme(next: ThemeMode): Promise<void> {
    theme.value = next
    applyThemeAttr()
    await api.store.set(STORE_KEY.theme, next)
  }

  /**
   * 改主色：立即生效并持久化。Naive 与 CSS 变量都跟随。
   *
   * 持久化失败必须上报（配置键未登记时 `store.set` 会抛 invalid_argument）：
   * 界面已经变色但重启后回退，静默吞错会让用户以为是随机行为。
   */
  async function setPrimaryColor(next: string): Promise<void> {
    if (!HEX_COLOR.test(next)) return
    const normalized = next.toUpperCase()
    const previous = primaryColor.value
    primaryColor.value = normalized
    try {
      await api.store.set(STORE_KEY.primaryColor, normalized)
    } catch (error) {
      primaryColor.value = previous
      throw error
    }
  }

  /** 底部状态栏灰色背景开关：立即生效并持久化（失败回滚，避免重启回退）。 */
  async function setStatusBarGray(next: boolean): Promise<void> {
    const previous = statusBarGray.value
    statusBarGray.value = next
    try {
      await api.store.set(STORE_KEY.statusBarGray, next)
    } catch (error) {
      statusBarGray.value = previous
      throw error
    }
  }

  async function setLocaleAndPersist(next: LocaleCode): Promise<void> {
    locale.value = next
    setLocale(next)
    await api.store.set(STORE_KEY.locale, next)
  }

  async function addGameRoot(path: string): Promise<void> {
    if (gameRoots.value.includes(path)) return
    gameRoots.value = [...gameRoots.value, path]
    await api.store.set(STORE_KEY.gameRoots, gameRoots.value)
    if (!activeGameRoot.value) await setActiveRoot(path)
  }

  async function removeGameRoot(path: string): Promise<void> {
    gameRoots.value = gameRoots.value.filter((r) => r !== path)
    await api.store.set(STORE_KEY.gameRoots, gameRoots.value)
    if (activeGameRoot.value === path) {
      const next = gameRoots.value[0] ?? ''
      activeGameRoot.value = next
      await api.store.set(STORE_KEY.activeGameRoot, next)
    }
  }

  async function setActiveRoot(path: string): Promise<void> {
    activeGameRoot.value = path
    await api.store.set(STORE_KEY.activeGameRoot, path)
  }

  /** 侧栏分区默认跳转目标。 */
  function defaultPathFor(section: string): string {
    const found = MENU.find((s) => s.section === section)
    return found ? `/${found.section}/${found.defaultChild}` : '/launch/start'
  }

  return {
    theme,
    locale,
    primaryColor,
    statusBarGray,
    gameRoots,
    activeGameRoot,
    ready,
    effectiveTheme,
    isDark,
    authorizedRoutes,
    hydrate,
    setTheme,
    setPrimaryColor,
    setStatusBarGray,
    setLocale: setLocaleAndPersist,
    addGameRoot,
    removeGameRoot,
    setActiveRoot,
    defaultPathFor,
    applyThemeAttr
  }
})
