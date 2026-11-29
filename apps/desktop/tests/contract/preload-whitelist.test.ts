import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CHANNEL, PUSH } from '@vamtidy/contracts'

const PRELOAD_SOURCE = resolve(
  __dirname,
  '../../preload/index.ts'
)

const source = readFileSync(PRELOAD_SOURCE, 'utf8')

/** 去掉行注释与块注释，只留可执行代码，避免文档里提到 electronAPI 就误报。 */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('preload 白名单纪律', () => {
  it('不出现裸 ipcRenderer.invoke 的字符串通道（必须经 CHANNEL 常量）', () => {
    // 允许 invoke(CHANNEL.xxx,...)，禁止 invoke('literal', ...)
    const literal = /invoke\(\s*['"`]/.exec(source)
    expect(literal).toBeNull()
  })

  it('不出现裸 ipcRenderer.on 的字符串通道（必须经 PUSH 常量）', () => {
    const literal = /\.on\(\s*['"`](?![\w$.])/.exec(source)
    expect(literal).toBeNull()
  })

  it('引用的 CHANNEL 成员全部存在于契约', () => {
    const members = [...source.matchAll(/CHANNEL\.(\w+)/g)].map((m) => m[1])
    const known = new Set(Object.keys(CHANNEL))
    for (const member of members) {
      expect(known.has(member), `未知通道常量：${member}`).toBe(true)
    }
  })

  it('引用的 PUSH 成员全部存在于契约', () => {
    const members = [...source.matchAll(/PUSH\.(\w+)/g)].map((m) => m[1])
    const known = new Set(Object.keys(PUSH))
    for (const member of members) {
      expect(known.has(member), `未知推送常量：${member}`).toBe(true)
    }
  })

  it('不直接暴露 ipcRenderer 本体给渲染层', () => {
    expect(source).not.toMatch(/exposeInMainWorld\(['"]ipcRenderer['"]/)
  })

  /**
   * 回归（P0）：曾用 `@electron-toolkit/preload` 的 electronAPI 暴露 `electron`
   * 命名空间，它含完整 `ipcRenderer.invoke` 与 `process.env`，一条
   * `window.electron.ipcRenderer.invoke('任意通道')` 即可绕过整个白名单桥。
   * 现在只允许暴露 `api` 一个命名空间。
   */
  it('只暴露 api 一个命名空间，不透传 electronAPI', () => {
    expect(code).not.toContain('electronAPI')
    expect(code).not.toMatch(/exposeInMainWorld\(['"]electron['"]/)
    expect(code).toContain("exposeInMainWorld('api'")
  })

  it('不暴露 process.env 或其它 Node 全局', () => {
    expect(code).not.toMatch(/exposeInMainWorld\(\s*['"](process|require|global)['"]/)
  })
})
