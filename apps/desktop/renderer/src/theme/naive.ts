import type { GlobalThemeOverrides } from 'naive-ui'
import { DEFAULT_PRIMARY, primaryForeground, primaryScale, readablePrimaryText } from './color'

/**
 * Naive UI 主题覆盖。
 *
 * 与原版 vambox 1.2.2 一致：**只覆盖 `common`**，不逐组件定制；主色的三个
 * 状态色由 `primaryScale` 派生（原版 `getThemeColor` 同算法）。这样用户
 * 在主题页改主色后，hover / pressed 会自动协调，不需要手写三份。
 *
 * 背景层级取原版实测值：body #101014 / card #18181c / modal #2c2c32 /
 * popover #48484e（docs/parity/ui-ux-design.md §1.1）。
 */

/** 深色主题：文本用白色 alpha 阶梯，主色混白派生。 */
function darkCommon(primary: string): GlobalThemeOverrides['common'] {
  const scale = primaryScale(primary, '#FFFFFF')
  return {
    ...scale,
    bodyColor: '#101014',
    cardColor: '#18181c',
    modalColor: '#2c2c32',
    popoverColor: '#48484e',
    tableColor: '#18181c',
    inputColor: '#18181c',
    borderColor: 'rgba(255, 255, 255, 0.12)',
    dividerColor: 'rgba(255, 255, 255, 0.09)',
    textColorBase: 'rgba(255, 255, 255, 0.9)',
    textColor1: 'rgba(255, 255, 255, 0.9)',
    textColor2: 'rgba(255, 255, 255, 0.82)',
    textColor3: 'rgba(255, 255, 255, 0.52)',
    textColorDisabled: 'rgba(255, 255, 255, 0.38)',
    placeholderColor: 'rgba(255, 255, 255, 0.38)',
    hoverColor: 'rgba(255, 255, 255, 0.06)',
    // 原版未自定义语义色，沿用 Naive 深色默认
    successColor: '#63e2b7',
    warningColor: '#f2c97d',
    errorColor: '#e88080',
    infoColor: '#70c0e8',
    borderRadius: '3px',
    borderRadiusSmall: '2px'
  }
}

/** 浅色主题：文本用黑色 alpha 阶梯，主色混黑派生（否则悬停会变白看不见）。 */
function lightCommon(primary: string): GlobalThemeOverrides['common'] {
  const scale = primaryScale(primary, '#000000')
  return {
    ...scale,
    bodyColor: '#ffffff',
    cardColor: '#ffffff',
    modalColor: '#ffffff',
    popoverColor: '#ffffff',
    tableColor: '#ffffff',
    inputColor: '#ffffff',
    borderColor: 'rgba(0, 0, 0, 0.12)',
    dividerColor: 'rgba(0, 0, 0, 0.09)',
    textColorBase: 'rgba(0, 0, 0, 0.9)',
    textColor1: 'rgba(0, 0, 0, 0.9)',
    textColor2: 'rgba(0, 0, 0, 0.82)',
    textColor3: 'rgba(0, 0, 0, 0.6)',
    textColorDisabled: 'rgba(0, 0, 0, 0.38)',
    placeholderColor: 'rgba(0, 0, 0, 0.38)',
    hoverColor: 'rgba(0, 0, 0, 0.04)',
    successColor: '#18a058',
    warningColor: '#f0a020',
    errorColor: '#d03050',
    infoColor: '#2080f0',
    borderRadius: '3px',
    borderRadiusSmall: '2px'
  }
}

export function themeOverrides(
  primary: string = DEFAULT_PRIMARY,
  dark = true
): GlobalThemeOverrides {
  const foreground = primaryForeground(primary)
  const primaryText = readablePrimaryText(primary, dark)
  return {
    common: dark ? darkCommon(primary) : lightCommon(primary),
    Button: {
      textColorPrimary: foreground,
      textColorHoverPrimary: foreground,
      textColorPressedPrimary: foreground,
      textColorFocusPrimary: foreground,
      textColorDisabledPrimary: foreground,
      textColorTextPrimary: primaryText,
      textColorTextHoverPrimary: primaryText,
      textColorTextPressedPrimary: primaryText,
      textColorTextFocusPrimary: primaryText
    },
    Typography: { textColorPrimary: primaryText },
    Tag: { textColorPrimary: primaryText }
  }
}

/** 兼容旧导出：默认主色下的深/浅覆盖。 */
export const darkOverrides: GlobalThemeOverrides = themeOverrides(DEFAULT_PRIMARY, true)
export const lightOverrides: GlobalThemeOverrides = themeOverrides(DEFAULT_PRIMARY, false)

/**
 * 把主色写进 CSS 变量，供自绘部分（非 Naive 组件）跟随。
 * 与 `tokens.css` 里的同名变量对应。
 */
export function applyPrimaryVars(primary: string, dark = true): void {
  const scale = primaryScale(primary, dark ? '#FFFFFF' : '#000000')
  const root = document.documentElement
  root.style.setProperty('--vt-primary', scale.primaryColor.toLowerCase())
  root.style.setProperty('--vt-primary-text', readablePrimaryText(primary, dark).toLowerCase())
  root.style.setProperty('--vt-on-primary', primaryForeground(primary).toLowerCase())
  root.style.setProperty('--vt-primary-hover', scale.primaryColorHover.toLowerCase())
  root.style.setProperty('--vt-primary-pressed', scale.primaryColorPressed.toLowerCase())
  root.style.setProperty('--vt-primary-suppl', scale.primaryColorSuppl.toLowerCase())
}
