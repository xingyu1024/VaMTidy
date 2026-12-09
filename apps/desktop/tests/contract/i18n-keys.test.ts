import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { globSync } from 'node:fs'
import { resolve } from 'node:path'
import zhCN from '../../renderer/src/i18n/locales/zh-CN'
import enUS from '../../renderer/src/i18n/locales/en-US'

const RENDERER_SRC = resolve(__dirname, '../../renderer/src')

/**
 * 静态 `t('a.b.c')` 调用的键必须在 zh-CN 与 en-US 两份 locale 里都解析到字符串。
 *
 * vue-i18n 对缺键不报错，只会把键名原样渲染到界面上
 * （2026-12-02 实测：`common.more`、`pages.demand.backup.title` 都曾以字面量上屏）。
 */
function flatten(obj: Record<string, unknown>, prefix = '', out = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object') flatten(value as Record<string, unknown>, path, out)
    else out.add(path)
  }
  return out
}

const zhKeys = flatten(zhCN as Record<string, unknown>)
const enKeys = flatten(enUS as Record<string, unknown>)

function collectStaticKeys(): { file: string; key: string }[] {
  const files = globSync('**/*.{vue,ts}', { cwd: RENDERER_SRC }).filter(
    (f) => !f.includes('i18n/locales')
  )
  const out: { file: string; key: string }[] = []
  for (const file of files) {
    const source = readFileSync(resolve(RENDERER_SRC, file), 'utf8')
    for (const m of source.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g))
      out.push({ file, key: m[1] })
  }
  return out
}

describe('i18n 键一致性', () => {
  const used = collectStaticKeys()

  it('静态 t() 键在 zh-CN 中全部解析到字符串', () => {
    const missing = used.filter((u) => !zhKeys.has(u.key)).map((u) => `${u.file} → ${u.key}`)
    expect(missing, `zh-CN 缺键：\n${missing.join('\n')}`).toEqual([])
  })

  it('静态 t() 键在 en-US 中全部解析到字符串', () => {
    const missing = used.filter((u) => !enKeys.has(u.key)).map((u) => `${u.file} → ${u.key}`)
    expect(missing, `en-US 缺键：\n${missing.join('\n')}`).toEqual([])
  })
})
