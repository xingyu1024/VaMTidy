import { describe, expect, it } from 'vitest'
import { assertHostAllowed, isHostAllowed, ALLOWED_HOSTS } from '../../main/net/whitelist'
import { AppError, ERROR_CODE } from '@vamtidy/contracts'

describe('网络白名单', () => {
  it('允许 VaM Hub 与 GitHub API', () => {
    expect(isHostAllowed('https://hub.virtamate.com/citizenx/api.php')).toBe(true)
    expect(
      isHostAllowed('https://api.github.com/repos/x/y/releases/latest')
    ).toBe(true)
  })

  it('允许白名单主机的子域', () => {
    expect(isHostAllowed('https://cdn.hub.virtamate.com/a.png')).toBe(true)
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

  it('白名单只有两个主机，防止无意扩大', () => {
    expect(ALLOWED_HOSTS).toHaveLength(2)
  })
})
