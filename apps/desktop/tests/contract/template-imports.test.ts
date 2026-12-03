import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const RENDERER_SRC = resolve(__dirname, '../../renderer/src')

/**
 * 模板里用到的 Naive UI 组件 / AppIcon 必须在 `<script>` 里导入。
 *
 * Vue 的编译器对未导入的 `<NIcon>` 不报错——它会当成自定义元素原样输出
 * `<nicon>`，结果就是图标整块消失但 typecheck / lint 全绿
 * （2026-12-02 一次就撞到三页：Demand / Clothing / Sweep）。
 */
function collectVueFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...collectVueFiles(full))
    else if (name.endsWith('.vue')) out.push(full)
  }
  return out
}

describe('模板组件导入守护', () => {
  it('所有 .vue 的 <template> 用到的 N* 组件与 AppIcon 都在 script 中导入', () => {
    const missing: string[] = []
    for (const file of collectVueFiles(RENDERER_SRC)) {
      const source = readFileSync(file, 'utf8')
      const tplStart = source.indexOf('<template>')
      if (tplStart < 0) continue
      const used = new Set(
        Array.from(
          source.slice(tplStart).matchAll(/<(N[A-Z][A-Za-z]+|AppIcon)\b/g),
          (m) => m[1]
        )
      )
      if (used.size === 0) continue
      const scriptPart = source.slice(0, tplStart)
      const imported = new Set(
        Array.from(scriptPart.matchAll(/\b(N[A-Z][A-Za-z]+|AppIcon)\b/g), (m) => m[1])
      )
      for (const name of used) {
        if (!imported.has(name)) {
          missing.push(`${file.slice(RENDERER_SRC.length + 1)} → <${name}>`)
        }
      }
    }
    expect(missing, `未导入的模板组件：\n${missing.join('\n')}`).toEqual([])
  })
})
