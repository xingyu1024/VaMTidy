import { describe, expect, it } from 'vitest'
import {
  ALL_BUSINESS_ROUTES,
  BUSINESS_ROUTE,
  CHANNEL,
  CHANNEL_COUNT,
  MENU,
  PUSH,
  PUSH_COUNT,
  ROUTE_TO_SECTION,
  STORE_KEY
} from '../src/index'

describe('通道表', () => {
  /** 通道基线：188 个 handler，由契约测试守护。 */
  it('基线为 188 个 handler', () => {
    expect(CHANNEL_COUNT).toBe(188)
  })

  /** 推送事件基线：17 条，由契约测试守护。 */
  it('推送事件为 17 条', () => {
    expect(PUSH_COUNT).toBe(17)
  })

  it('通道值全局唯一', () => {
    const values = Object.values(CHANNEL)
    expect(new Set(values).size).toBe(values.length)
  })

  it('通道名不含冒号，统一点分层级', () => {
    for (const value of Object.values(CHANNEL)) {
      expect(value).not.toContain(':')
      expect(value).toMatch(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/)
    }
  })

  it('通道与推送事件的 wire 名不重叠', () => {
    const channelValues = new Set(Object.values(CHANNEL) as string[])
    for (const push of Object.values(PUSH)) {
      expect(channelValues.has(push)).toBe(false)
    }
  })
})

describe('路由表', () => {
  it('17 条业务路由，与 1.2.2 实测一致', () => {
    expect(ALL_BUSINESS_ROUTES).toHaveLength(17)
  })

  it('三个分区依次为 launch / resources / more', () => {
    expect(MENU.map((s) => s.section)).toEqual(['launch', 'resources', 'more'])
  })

  it('分区子项数量为 6 / 8 / 3', () => {
    expect(MENU.map((s) => s.children.length)).toEqual([6, 8, 3])
  })

  it('每个分区的 defaultChild 属于自身子项', () => {
    for (const section of MENU) {
      const keys = section.children.map((c) => c.route)
      expect(keys).toContain(section.defaultChild)
    }
  })

  it('业务路由枚举与菜单表完全对应，无遗漏无多余', () => {
    const fromMenu = new Set(ALL_BUSINESS_ROUTES)
    const fromEnum = new Set(Object.values(BUSINESS_ROUTE))
    expect(fromMenu).toEqual(fromEnum)
  })

  it('不存在 1.2.1 遗留的 addon / localization 路由', () => {
    const names = ALL_BUSINESS_ROUTES as readonly string[]
    expect(names).not.toContain('addon')
    expect(names).not.toContain('localization')
  })

  it('路由到分区的反查完整', () => {
    for (const route of ALL_BUSINESS_ROUTES) {
      expect(ROUTE_TO_SECTION[route]).toBeTruthy()
    }
  })
})

describe('配置键', () => {
  it('键名统一命名空间前缀，不复用原版短码', () => {
    for (const key of Object.values(STORE_KEY)) {
      expect(key).toMatch(/^[a-zA-Z]+(\.[a-zA-Z]+)+$/)
      expect(key).not.toMatch(/^s:/)
    }
  })

  it('键值唯一', () => {
    const values = Object.values(STORE_KEY)
    expect(new Set(values).size).toBe(values.length)
  })
})
