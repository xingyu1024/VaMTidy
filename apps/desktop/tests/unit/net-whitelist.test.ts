import { afterEach, describe, expect, it } from 'vitest'
import {
  assertHostAllowed,
  clearRuntimeHosts,
  isHostAllowed,
  registerRuntimeHost,
  runtimeHostList,
  ALLOWED_HOSTS
} from '../../main/net/whitelist'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'

describe('网络白名单', () => {
  it('允许 VaM Hub、GitHub API 与 Hub 下载 CDN', () => {
    expect(isHostAllowed('https://hub.virtamate.com/citizenx/api.php')).toBe(true)
    expect(isHostAllowed('https://api.github.com/repos/x/y/releases/latest')).toBe(true)
    expect(isHostAllowed('https://github.com/owner/repo/releases/latest')).toBe(true)
    expect(
      isHostAllowed('https://1424104733.rsc.cdn77.org/internal_data/attachments/26/x.data')
    ).toBe(true)
  })

  it('允许白名单主机的子域', () => {
    expect(isHostAllowed('https://cdn.hub.virtamate.com/a.png')).toBe(true)
  })

  it('拒绝 CDN 域名的后缀拼接攻击', () => {
    expect(isHostAllowed('https://rsc.cdn77.org.attacker.net/x')).toBe(false)
    expect(isHostAllowed('https://evirsc.cdn77.org.attacker.net/x')).toBe(false)
  })

  it('拒绝原版私有服务端', () => {
    expect(isHostAllowed('http://vambox.top:3000/api')).toBe(false)
    expect(isHostAllowed('http://159.75.111.154:3000/api')).toBe(false)
    expect(isHostAllowed('http://localhost:3000/api')).toBe(false)
  })

  it('拒绝相似但不同的域名（后缀拼接攻击）', () => {
    expect(isHostAllowed('https://evihub.virtamate.com.attacker.net/x')).toBe(false)
    expect(isHostAllowed('https://nothub.virtamate.com.evil.io/x')).toBe(false)
  })

  it('仅允许 https，拒绝 http', () => {
    expect(isHostAllowed('http://hub.virtamate.com/api')).toBe(false)
  })

  it('非法 URL 返回 false 而非抛异常', () => {
    expect(isHostAllowed('not-a-url')).toBe(false)
    expect(isHostAllowed('')).toBe(false)
  })

  it('assertHostAllowed 对非白名单抛 hostNotAllowed', () => {
    try {
      assertHostAllowed('https://vambox.top/api')
      throw new Error('应当抛出')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe(ERROR_CODE.hostNotAllowed)
      expect((err as AppError).hint).toContain('hub.virtamate.com')
    }
  })

  it('拒绝 DELETE 等方法', () => {
    expect(() => assertHostAllowed('https://api.github.com/x', 'DELETE')).toThrow(AppError)
  })

  it('白名单只有四个主机，防止无意扩大', () => {
    expect(ALLOWED_HOSTS).toHaveLength(4)
  })
})

/**
 * 运行时追加白名单（alignment-plan B4，LLM 自建端点）。
 *
 * 内置清单是代码常量、任何时候不变；只有用户**显式配置**过的 host 才进运行时
 * 集合。这里守住三件：内置主机仍必须 https、运行时主机允许 http、
 * 未登记的 host 依旧拒绝。
 */
describe('运行时白名单（LLM 自建端点）', () => {
  afterEach(() => {
    clearRuntimeHosts()
  })

  it('登记后的自建端点放行，且允许 http', () => {
    expect(isHostAllowed('http://127.0.0.1:11434/api/chat')).toBe(false)
    expect(registerRuntimeHost('http://127.0.0.1:11434')).toBe('127.0.0.1')
    expect(isHostAllowed('http://127.0.0.1:11434/api/chat')).toBe(true)
    expect(isHostAllowed('https://127.0.0.1:11434/api/chat')).toBe(true)
  })

  it('只放行登记过的 host，其它仍然拒绝', () => {
    registerRuntimeHost('https://llm.internal.example')
    expect(isHostAllowed('https://llm.internal.example/v1/chat')).toBe(true)
    expect(isHostAllowed('https://other.internal.example/v1/chat')).toBe(false)
  })

  it('内置主机不受运行时登记影响，仍强制 https', () => {
    registerRuntimeHost('https://hub.virtamate.com')
    expect(isHostAllowed('http://hub.virtamate.com/api')).toBe(false)
    expect(isHostAllowed('https://hub.virtamate.com/api')).toBe(true)
  })

  it('非法 URL 登记失败返回 null，且不污染白名单', () => {
    expect(registerRuntimeHost('not-a-url')).toBeNull()
    expect(registerRuntimeHost('ftp://example.com')).toBeNull()
    expect(runtimeHostList()).toEqual([])
  })

  it('clearRuntimeHosts 清空后旧端点重新被拒', () => {
    registerRuntimeHost('http://127.0.0.1:8080')
    expect(isHostAllowed('http://127.0.0.1:8080/x')).toBe(true)
    clearRuntimeHosts()
    expect(isHostAllowed('http://127.0.0.1:8080/x')).toBe(false)
  })

  it('内置主机清单不因运行时登记而增长', () => {
    registerRuntimeHost('https://anything.example')
    expect(ALLOWED_HOSTS).toHaveLength(4)
  })
})
