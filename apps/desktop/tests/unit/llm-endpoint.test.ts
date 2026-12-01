import { describe, expect, it } from 'vitest'
import { resolveChatEndpoint } from '../../main/services/llm'

/**
 * 端点规范化（alignment-plan B4）。
 *
 * 用户可能填裸主机、带 `/v1`、或完整路径三种形态。任一形态拼错都会表现成
 * 「配置不生效」，是最难 debug 的一类问题，所以三种都必须覆盖。
 */
describe('resolveChatEndpoint', () => {
  it('裸主机补 /v1/chat/completions', () => {
    expect(resolveChatEndpoint('http://127.0.0.1:11434')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions'
    )
  })

  it('带 /v1 只补 /chat/completions', () => {
    expect(resolveChatEndpoint('https://api.example.com/v1')).toBe(
      'https://api.example.com/v1/chat/completions'
    )
  })

  it('完整路径原样返回', () => {
    expect(resolveChatEndpoint('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/chat/completions'
    )
  })

  it('尾斜杠被去掉', () => {
    expect(resolveChatEndpoint('http://127.0.0.1:11434/')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions'
    )
    expect(resolveChatEndpoint('https://api.example.com/v1/')).toBe(
      'https://api.example.com/v1/chat/completions'
    )
  })

  it('带版本号的子路径（/v2）也按版本前缀处理', () => {
    expect(resolveChatEndpoint('https://api.example.com/v2')).toBe(
      'https://api.example.com/v2/chat/completions'
    )
  })
})
