import { createApp } from 'vue'
import { createPinia } from 'pinia'
import {
  NConfigProvider,
  NMessageProvider,
  NDialogProvider,
  NNotificationProvider,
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
              default: () =>
                h(NDialogProvider, null, {
                  default: () => h(NNotificationProvider, null, { default: () => h(App) })
                })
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

/**
 * IndexedDB 持久化：5 个库承载全部索引与用户数据（方案、合集、快照）。
 * Chromium 在磁盘压力下会清理「best-effort」来源的存储，那会表现为
 * 「莫名要全量重扫」。申请 `persistent` 后由浏览器保证不主动回收；
 * 授权取决于站点参与度，失败也不影响功能（只是退回默认策略）。
 */
void navigator.storage?.persist?.().catch(() => undefined)

/**
 * 组件异常兜底：默认实现只往 console 打一条，界面会静默白屏。
 * 这里至少留一条可排查的日志（渲染层无 logger 域，走 console.error 与本仓一致）。
 */
app.config.errorHandler = (error, _instance, info) => {
  console.error('[renderer] 组件异常', { error, info })
}

// store 需要在 pinia 挂载后才能取用
const appStore = useAppStore(pinia)
void appStore.hydrate().then(() => appStore.applyNoImageMode())

app.mount('#app')
