import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { STORE_KEY } from '@vamtidy/contracts'

/**
 * 配置键白名单守卫。
 *
 * 回归（P0）：`ui.primaryColor` 曾只在渲染层使用、没登记进 STORE_KEY，
 * 结果每次改主色 `store.set` 都抛 `invalid_argument`，界面已变色但重启回退。
 * 这类漂移必须在测试期暴露，而不是等用户发现设置不保存。
 */

const RENDERER_SRC = resolve(__dirname, '../../renderer/src')
const MAIN_SRC = resolve(__dirname, '../../main')
const ALLOWED = new Set(Object.values(STORE_KEY) as string[])

function walkTs(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      out.push(...walkTs(full))
      continue
    }
    if (/\.(ts|vue)$/.test(name)) out.push(full)
  }
  return out
}

/** 抓 `api.store.get('x')` / `set('x', …)` / `delete('x')` 的字面量键。 */
function literalStoreKeys(source: string): string[] {
  const keys: string[] = []
  for (const match of source.matchAll(/api\.store\.(?:get|set|delete)\(\s*([^,)]+)/g)) {
    const arg = match[1].trim()
    const literal = /^['"]([^'"]+)['"]$/.exec(arg)
    if (literal) keys.push(literal[1])
  }
  return keys
}

describe('配置键纪律', () => {
  it('STORE_KEY 内键值唯一且带命名空间前缀', () => {
    const values = Object.values(STORE_KEY) as string[]
    expect(new Set(values).size).toBe(values.length)
    for (const key of values) expect(key).toMatch(/^[a-zA-Z]+(\.[a-zA-Z]+)+$/)
  })

  it('渲染层只用 STORE_KEY 常量，不写裸键字符串', () => {
    const offenders: string[] = []
    for (const file of walkTs(RENDERER_SRC)) {
      const source = readFileSync(file, 'utf8')
      const literals = literalStoreKeys(source)
      if (literals.length > 0) {
        offenders.push(`${file}: ${literals.join(', ')}`)
      }
    }
    expect(offenders, `请改用 STORE_KEY.*：\n${offenders.join('\n')}`).toEqual([])
  })

  it('渲染层引用的 STORE_KEY 成员都已登记', () => {
    const known = new Set(Object.keys(STORE_KEY))
    for (const file of walkTs(RENDERER_SRC)) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/STORE_KEY\.(\w+)/g)) {
        expect(known.has(match[1]), `${file} 引用了未登记键 STORE_KEY.${match[1]}`).toBe(true)
      }
    }
  })

  it('主进程 store schema 覆盖全部 STORE_KEY（无遗漏默认值）', () => {
    const source = readFileSync(resolve(MAIN_SRC, 'store/index.ts'), 'utf8')
    for (const member of Object.keys(STORE_KEY)) {
      expect(source.includes(`[STORE_KEY.${member}]`), `store 缺少默认值：${member}`).toBe(true)
    }
  })

  it('白名单与契约键集合一致（防止两边各写一份）', () => {
    // 主进程 ALLOWED 直接由 STORE_KEY 派生；这里断言派生逻辑没被改写。
    const source = readFileSync(resolve(MAIN_SRC, 'store/index.ts'), 'utf8')
    expect(source).toContain('new Set(Object.values(STORE_KEY) as string[])')
    expect(ALLOWED.size).toBe(Object.values(STORE_KEY).length)
  })
})
