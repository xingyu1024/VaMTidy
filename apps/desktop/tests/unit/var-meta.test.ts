import { describe, expect, it } from 'vitest'
import { parseJsonText } from '../../main/ipc/var'

/**
 * 回归：真实 VaM 库里大量 meta.json 以 UTF-8 BOM 开头（社区工具导出）。
 * Node 的 JSON.parse 不接受 BOM，会在第一个字符就抛
 * `SyntaxError: Unexpected token '﻿'`，导致这些包的元数据整包丢失。
 */
describe('parseJsonText', () => {
  it('解析普通 JSON', () => {
    expect(parseJsonText('{"a":1}')).toEqual({ a: 1 })
  })

  it('剥离 UTF-8 BOM 后解析', () => {
    expect(parseJsonText('\uFEFF{"a":1}')).toEqual({ a: 1 })
  })

  it('保留字符串内部的 BOM（只剥开头一个）', () => {
    expect(parseJsonText('{"a":"x\uFEFFy"}')).toEqual({ a: 'x\uFEFFy' })
  })

  it('非法 JSON 仍然抛错，不静默吞掉', () => {
    expect(() => parseJsonText('{ broken')).toThrow()
  })

  it('空字符串抛错', () => {
    expect(() => parseJsonText('')).toThrow()
  })
})
