import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PRIMARY,
  contrastRatio,
  mixHex,
  parseHex,
  primaryForeground,
  primaryScale,
  readablePrimaryText,
  toHex,
  PRESET_PRIMARY_COLORS
} from '../../renderer/src/theme/color'

describe('parseHex', () => {
  it('解析带 # 的六位十六进制', () => {
    expect(parseHex('#FF7692')).toEqual({ r: 255, g: 118, b: 146 })
  })

  it('允许省略 # 且大小写不敏感', () => {
    expect(parseHex('ff7692')).toEqual({ r: 255, g: 118, b: 146 })
  })

  it('拒绝三位缩写与非法字符', () => {
    expect(parseHex('#f76')).toBeNull()
    expect(parseHex('#GGGGGG')).toBeNull()
    expect(parseHex('')).toBeNull()
  })
})

describe('toHex', () => {
  it('输出大写六位', () => {
    expect(toHex({ r: 255, g: 118, b: 146 })).toBe('#FF7692')
  })

  it('越界通道被夹紧', () => {
    expect(toHex({ r: 300, g: -20, b: 12 })).toBe('#FF000C')
  })
})

describe('mixHex', () => {
  it('t=1 返回第一色，t=0 返回第二色', () => {
    expect(mixHex('#FF7692', '#FFFFFF', 1)).toBe('#FF7692')
    expect(mixHex('#FF7692', '#FFFFFF', 0)).toBe('#FFFFFF')
  })

  it('非法输入时回退为第一个参数', () => {
    expect(mixHex('#FF7692', 'not-a-color', 0.5)).toBe('#FF7692')
  })

  it('t 越界被夹紧到 [0,1]', () => {
    expect(mixHex('#FF7692', '#FFFFFF', 2)).toBe('#FF7692')
    expect(mixHex('#FF7692', '#FFFFFF', -1)).toBe('#FFFFFF')
  })
})

describe('primaryScale 与 1.2.2 实测值一致', () => {
  // 期望值来自原版 getThemeColor 的取值（docs/parity/ui-ux-design.md §1.1）
  it('默认主色 #FF7692 派生三个状态色', () => {
    const scale = primaryScale(DEFAULT_PRIMARY)
    expect(scale).toEqual({
      primaryColor: '#FF7692',
      primaryColorHover: '#FFACBD',
      primaryColorPressed: '#FF7C97',
      primaryColorSuppl: '#FFBAC8'
    })
  })

  it('换主色后仍按同一规则派生', () => {
    const scale = primaryScale('#18A0FB')
    expect(scale.primaryColor).toBe('#18A0FB')
    expect(mixHex('#18A0FB', '#FFFFFF', 0.6)).toBe(scale.primaryColorHover)
    expect(mixHex('#18A0FB', '#FFFFFF', 0.95)).toBe(scale.primaryColorPressed)
  })

  it('浅色主题混黑，层次为 pressed 更深于 hover', () => {
    const scale = primaryScale(DEFAULT_PRIMARY, '#000000')
    const lum = (hex: string): number => {
      const rgb = parseHex(hex)
      return rgb ? rgb.r + rgb.g + rgb.b : 0
    }
    // 浅底上必须「越悬越深」，否则看起来像褪色
    expect(lum(scale.primaryColorHover)).toBeLessThan(lum(scale.primaryColor))
    expect(lum(scale.primaryColorPressed)).toBeLessThan(lum(scale.primaryColorHover))
  })
})

describe('主题可访问性', () => {
  it('对比度计算符合黑白基准', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5)
  })

  it('所有预设主色在深浅背景下均有可读文字色', () => {
    for (const item of PRESET_PRIMARY_COLORS) {
      const darkText = readablePrimaryText(item.color, true)
      const lightText = readablePrimaryText(item.color, false)
      expect(contrastRatio(darkText, '#101014'), `${item.key} 深色文字`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(lightText, '#FFFFFF'), `${item.key} 浅色文字`).toBeGreaterThanOrEqual(
        4.5
      )
    }
  })

  it('主色填充自动选择对比度更高的前景色', () => {
    expect(primaryForeground(DEFAULT_PRIMARY)).toBe('#000000')
    expect(primaryForeground('#8A2BE2')).toBe('#FFFFFF')
  })
})

describe('预设色板', () => {
  it('全部为合法六位十六进制', () => {
    for (const item of PRESET_PRIMARY_COLORS) {
      expect(parseHex(item.color), item.key).not.toBeNull()
    }
  })

  it('首项就是 1.2.2 默认主色', () => {
    expect(PRESET_PRIMARY_COLORS[0].color).toBe(DEFAULT_PRIMARY)
  })
})
