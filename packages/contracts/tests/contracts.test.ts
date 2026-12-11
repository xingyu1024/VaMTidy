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
  /**
   * 基线从 182 → 177（2026-11-30，alignment-plan C1）。
   *
   * 删掉的 5 条 `app.get*` 是**纯死通道**：主进程恒返回 `[]`、preload 没暴露、
   * 渲染层零调用。1.2.2 有 182 条是事实，但本仓不需要靠复制死通道来对齐——
   * 保留它们只会让「契约未覆盖」检查失去意义。见 deviations D-27。
   *
   * 新增 `fs.readTextFile`（备份导入读 JSON）与 `var.readText`（服饰原文）→ 177 + 2 = 179。
   */
  it('基线为 188 个 handler（原版 182 − 5 死通道 + 2 读取通道 + 分类执行 + 服饰洞察/变体/批量扫描 + 批量对比取消 + 变形包列表 + 按需启动同步/清空 + 导出/移动到目录）', () => {
    expect(CHANNEL_COUNT).toBe(188)
  })

  /**
   * 17 → 16（2026-11-30，alignment-plan C6）：`push.session.expired` 在本仓
   * 没有会话语义（不做登录/授权），既不发也不订，删掉。
   * 其余 15 条空转推送**保留**——它们的语义在 A1 下载管线里会用到，
   * 提前删掉会让那时又要加回来。
   */
  it('推送事件为 17 条（+ 服饰批量扫描进度）', () => {
    expect(PUSH_COUNT).toBe(17)
  })

  it('通道值全局唯一', () => {
    const values = Object.values(CHANNEL)
    expect(new Set(values).size).toBe(values.length)
  })

  it('通道名不含冒号（原版短码形态），统一点分层级', () => {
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
