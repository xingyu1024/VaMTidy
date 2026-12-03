import { createApp } from 'vue'
import { createPinia } from 'pinia'
import {
  NConfigProvider,
  NMessageProvider,
  NDialogProvider,
  darkTheme,
  dateEnUS,
  dateZhCN,
  enUS,
  zhCN
} from 'naive-ui'
import { computed, defineComponent, h, watchEffect } from 'vue'
import App from './App.vue'
import { router } from './router'
import { i18n } from './i18n'
import { useAppStore } from './stores/app'
import { applyPrimaryVars, themeOverrides } from './theme/naive'
import './theme/tokens.css'

const Root = defineComponent({
  name: 'VaMTidyRoot',
  setup() {
    const appStore = useAppStore()
    const theme = computed(() => (appStore.isDark ? darkTheme : null))
    // 主色变化时重新派生 hover/pressed，并同步给自绘部分的 CSS 变量
    const overrides = computed(() => themeOverrides(appStore.primaryColor, appStore.isDark))
    // 内置控件文案（分页「/ 页」、空态、日期选择器）跟随界面语言：
    // 原版 1.2.2 是中文界面，分页显示「60 / 页」而不是「60 / page」。
    const naiveLocale = computed(() => (appStore.locale === 'en-US' ? enUS : zhCN))
    const naiveDateLocale = computed(() => (appStore.locale === 'en-US' ? dateEnUS : dateZhCN))
    watchEffect(() => applyPrimaryVars(appStore.primaryColor, appStore.isDark))
    return () =>
      h(
        NConfigProvider,
        {
          theme: theme.value,
          themeOverrides: overrides.value,
          locale: naiveLocale.value,
          dateLocale: naiveDateLocale.value
        },
        {
          default: () =>
            h(NMessageProvider, null, {
              default: () => h(NDialogProvider, null, { default: () => h(App) })
            })
        }
      )
  }
})

const app = createApp(Root)
const pinia = createPinia()

app.use(pinia)
app.use(router)
app.use(i18n)

// store 需要在 pinia 挂载后才能取用
const appStore = useAppStore(pinia)
void appStore.hydrate().then(() => appStore.applyNoImageMode())

app.mount('#app')
