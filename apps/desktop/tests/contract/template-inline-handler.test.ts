import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const RENDERER_SRC = resolve(__dirname, '../../renderer/src')

/**
 * 模板内联处理器跨行时必须带分号。
 *
 * 回归（2026-12-10，全仓 Prettier 格式化时踩到）：
 * Vue 模板里的内联表达式由 `@vue/compiler-sfc` 单独解析，**不会自动补分号**。
 * 一行 `@click="a = 1; b()"` 被 Prettier 折成
 *
 * ```
 * @click="
 *   a = 1
 *   b()
 * "
 * ```
 *
 * 时，分号被丢掉，`b()` 就变成一个孤立的表达式语句紧跟在 `a = 1` 后面——
 * 编译期直接 `Error parsing JavaScript expression: Unexpected token`，
 * 整个构建失败。`tsc` / `vue-tsc` / `eslint` 都不会报，只有真的 build 才暴露
 * （vue-tsc 不解析模板内联表达式的语句边界）。
 *
 * 规则：多行内联属性（`@x="` 后换行）里出现多行时，非最后一条语句必须以
 * `;` 或 `,` 结尾。单行内联不受限制。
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

interface Violation {
  file: string
  line: number
  snippet: string
}

/**
 * 判断一组「值跨行」的行是否构成**多条语句**。
 *
 * 难点：单个表达式也会跨行（三元、`&&`、下标、模板字符串），不能只看行数。
 * 判据是「上一行已经能独立结束一个表达式，而下一行又开始了新表达式」——
 * 也就是上一行不以运算符 / 开括号 / 逗号 / 反斜杠结尾，且括号深度已归零。
 */
function countTopLevelStatements(lines: string[]): string[] {
  let depth = 0
  let inString: string | null = null
  const finished: string[] = []
  let buffer = ''
  let sawContent = false

  /** 下一行是否以运算符开头（说明当前表达式还没结束）。 */
  const nextStartsWithOperator = (from: number): boolean => {
    for (let j = from + 1; j < lines.length; j++) {
      const next = (lines[j] ?? '').trim()
      if (next === '' || next.startsWith('//')) continue
      return /^[?:.&|+\-*/%<>=]/.test(next)
    }
    return false
  }

  for (let index = 0; index < lines.length; index++) {
    const text = (lines[index] ?? '').trim()
    if (text === '' || text.startsWith('//')) continue

    // 逐字符跟踪括号与字符串，判断表达式是否在同一行收口
    for (let k = 0; k < text.length; k++) {
      const ch = text[k]
      if (inString) {
        if (ch === '\\') {
          k += 1
          continue
        }
        if (ch === inString) inString = null
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = ch
        continue
      }
      if ('([{'.includes(ch)) depth += 1
      else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1)
    }

    buffer = buffer === '' ? text : `${buffer} ${text}`
    sawContent = true

    // 行尾是续行信号时不结束当前语句
    const continues =
      depth > 0 ||
      inString !== null ||
      /[+\-*/%&|?:=<>,(.\\]$/.test(text) ||
      /\b(return|typeof|await)$/.test(text) ||
      /=>$/.test(text) ||
      // 下一行以三元 / 逻辑 / 成员运算符开头，说明当前表达式还没完
      // （Prettier 折三元时把 `?` / `:` 放在行首）
      nextStartsWithOperator(index)

    if (!continues) {
      finished.push(buffer)
      buffer = ''
    }
  }

  if (buffer !== '' && sawContent) finished.push(buffer)
  return finished
}
function findMultilineInlineHandlers(source: string): Violation[] {
  const violations: Violation[] = []
  const lines = source.split('\n')

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    // 属性名 + `="` 之后就没有内容了 → 值在下一行开始
    if (!/(?:@[\w.:-]+|v-[\w:.-]+|:[\w.:-]+)="$/.test(line.trimEnd())) continue

    // 收集到收尾的 `"`（可能独占一行，也可能在语句末尾）
    const body: string[] = []
    let end = -1
    for (let j = i + 1; j < lines.length; j++) {
      const current = lines[j] ?? ''
      if (current.trim() === '"') {
        end = j
        break
      }
      body.push(current)
      // 值在同一行收尾（`  b()"`）
      if (/"(?:\s|>|$)/.test(current) && current.includes('"')) {
        end = j
        break
      }
    }
    if (end < 0) continue

    // 用括号深度 + 续行符判断到底有几条独立语句。
    // 单个表达式的跨行（三元、`&&`、下标、模板串）不算多语句。
    const statements = countTopLevelStatements(body)

    // 单条语句不需要分号
    if (statements.length <= 1) {
      i = end
      continue
    }

    for (const statement of statements.slice(0, -1)) {
      if (!/[;,]$/.test(statement)) {
        violations.push({
          file: '',
          line: i + 1,
          snippet: statement.slice(0, 80)
        })
        break
      }
    }
    i = end
  }

  return violations
}

describe('模板内联处理器', () => {
  it('多行内联表达式里，非末条语句必须以分号结尾', () => {
    const problems: string[] = []
    for (const file of collectVueFiles(RENDERER_SRC)) {
      const source = readFileSync(file, 'utf-8')
      for (const violation of findMultilineInlineHandlers(source)) {
        problems.push(
          `${file.replace(RENDERER_SRC, '').replace(/\\/g, '/')}:${violation.line} → ${violation.snippet}`
        )
      }
    }
    expect(problems, `以下内联处理器缺分号，构建会失败：\n${problems.join('\n')}`).toEqual([])
  })

  it('检测器能识别缺分号的写法（防止规则本身失效）', () => {
    // 正例：Prettier 折行后丢分号的形态
    const bad = [
      '<NButton',
      '  @click="',
      '    showBackup = false',
      "    router.push('/launch/demand')",
      '  "',
      '>'
    ].join('\n')
    expect(findMultilineInlineHandlers(bad)).toHaveLength(1)

    // 反例：带分号
    const good = [
      '<NButton',
      '  @click="',
      '    showBackup = false;',
      "    router.push('/launch/demand')",
      '  "',
      '>'
    ].join('\n')
    expect(findMultilineInlineHandlers(good)).toHaveLength(0)

    // 反例：单条语句不需要分号
    const single = ['<NButton', '  @click="', '    doSomething()', '  "', '>'].join('\n')
    expect(findMultilineInlineHandlers(single)).toHaveLength(0)
  })
})
