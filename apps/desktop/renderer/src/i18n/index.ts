import { createI18n } from 'vue-i18n'
import zhCN from './locales/zh-CN'
import enUS from './locales/en-US'
import type { LocaleCode } from '@vamtidy/contracts'

export const SUPPORTED_LOCALES: readonly LocaleCode[] = ['zh-CN', 'en-US']

/**
 * i18n 键与 1.2.2 的 `navigation.top.*` / `navigation.items.*` 同名，
 * 便于与基线逐字对照；其余文案自主撰写。
 */
export const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',
  fallbackLocale: 'zh-CN',
  messages: {
    'zh-CN': zhCN,
    'en-US': enUS
  }
})

export function setLocale(locale: LocaleCode): void {
  i18n.global.locale.value = locale
  document.documentElement.setAttribute('lang', locale)
}
