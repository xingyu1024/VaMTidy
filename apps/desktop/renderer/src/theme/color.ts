/**
 * 主题色派生 —— 与 vambox 1.2.2 的 `getThemeColor` / `mixColors` 同算法。
 *
 * 取证（见 docs/parity/ui-ux-design.md §1.2）：原版只覆盖 Naive UI 的 `common`，
 * 由用户选定的主色派生出三个状态色：
 *
 *   primaryColorHover   = mix(primary, #FFFFFF, 0.6)
 *   primaryColorPressed = mix(primary, #FFFFFF, 0.95)
 *   primaryColorSuppl   = mix(primary, #FFFFFF, 0.5)
 *
 * mix(a, b, t) 逐 RGB 通道 floor(a*t + b*(1-t))，输出大写十六进制。
 * 注意它是「混白」而非调亮度，所以任何主色都能得到协调的一组状态色。
 */

const HEX_RE = /^#?([0-9a-fA-F]{6})$/

export interface Rgb {
  r: number
  g: number
  b: number
}

/** 解析 `#RRGGBB`（允许省略 `#`，大小写不敏感）；非法输入返回 null。 */
export function parseHex(input: string): Rgb | null {
  const matched = HEX_RE.exec(input.trim())
  if (!matched) return null
  const digits = matched[1]
  return {
    r: parseInt(digits.slice(0, 2), 16),
    g: parseInt(digits.slice(2, 4), 16),
    b: parseInt(digits.slice(4, 6), 16)
  }
}

function channelToHex(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(value)))
  return clamped.toString(16).padStart(2, '0')
}

/** RGB 转 `#RRGGBB`（大写）。 */
export function toHex({ r, g, b }: Rgb): string {
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`.toUpperCase()
}

/**
 * 按权重混合两色：`t` 是 `a` 的占比。
 *
 * 与原版一致用 `floor` 而非四舍五入——同输入必须得到同输出，
 * 否则主题色会与基准差 1 个通道值，截图对拍时会被误判为偏差。
 */
export function mixHex(a: string, b: string, t: number): string {
  const left = parseHex(a)
  const right = parseHex(b)
  if (!left || !right) return a
  const clamped = Math.max(0, Math.min(1, t))
  return toHex({
    r: Math.floor(left.r * clamped + right.r * (1 - clamped)),
    g: Math.floor(left.g * clamped + right.g * (1 - clamped)),
    b: Math.floor(left.b * clamped + right.b * (1 - clamped))
  })
}

export interface PrimaryScale {
  primaryColor: string
  primaryColorHover: string
  primaryColorPressed: string
  primaryColorSuppl: string
}

/**
 * 主色 → 四个 Naive UI 状态色。
 *
 * 深色主题（base 为白）严格照搬原版系数：hover 0.6 / pressed 0.95 / suppl 0.5，
 * 三者都是「混白」，所以 hover 最浅、pressed 最接近原色。
 *
 * 浅色主题（base 为黑）不能照搬——白底上「越悬越白」会看不见。此时改用
 * 反向系数：hover 0.8 / pressed 0.7 / suppl 0.85，让 hover 略深于原色、
 * pressed 更深，形成「悬停变深、按下更深」的可读层次。
 *
 * @param primary 用户主色（`#RRGGBB`）
 * @param base    混入的基色：深色主题 `#FFFFFF`，浅色主题 `#000000`
 */
export function primaryScale(primary: string, base = '#FFFFFF'): PrimaryScale {
  const darkBase = base.toUpperCase().replace('#', '') === 'FFFFFF'
  const [hoverT, pressedT, supplT] = darkBase ? [0.6, 0.95, 0.5] : [0.8, 0.7, 0.85]
  return {
    primaryColor: primary,
    primaryColorHover: mixHex(primary, base, hoverT),
    primaryColorPressed: mixHex(primary, base, pressedT),
    primaryColorSuppl: mixHex(primary, base, supplT)
  }
}

function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex)
  if (!rgb) return 0
  const channels = [rgb.r, rgb.g, rgb.b].map((value) => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

export function contrastRatio(a: string, b: string): number {
  const left = relativeLuminance(a)
  const right = relativeLuminance(b)
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
}

export function readablePrimaryText(primary: string, dark: boolean): string {
  const background = dark ? '#101014' : '#FFFFFF'
  const target = dark ? '#FFFFFF' : '#000000'
  for (let step = 0; step <= 100; step += 1) {
    const candidate = mixHex(primary, target, step / 100)
    if (contrastRatio(candidate, background) >= 4.5) return candidate
  }
  return target
}

export function primaryForeground(primary: string): string {
  return contrastRatio(primary, '#000000') >= contrastRatio(primary, '#FFFFFF')
    ? '#000000'
    : '#FFFFFF'
}

/** 1.2.2 默认主色（主题页 `DEFAULT_PRIMARY` 实测值）。 */
export const DEFAULT_PRIMARY = '#FF7692'

/** 主题页预设色板（原版 1.2.2 实测 10 色，顺序与色值照搬）。 */
export const PRESET_PRIMARY_COLORS: readonly { key: string; color: string }[] = [
  { key: 'sakura', color: '#FF7692' },
  { key: 'vigor', color: '#FF8F1F' },
  { key: 'sky', color: '#18A0FB' },
  { key: 'mint', color: '#00D4AA' },
  { key: 'violet', color: '#8B5CF6' },
  { key: 'sunset', color: '#EF4444' },
  { key: 'tech', color: '#3B82F6' },
  { key: 'forest', color: '#10B981' },
  { key: 'gold', color: '#F59E0B' },
  { key: 'cyan', color: '#06B6D4' }
]
