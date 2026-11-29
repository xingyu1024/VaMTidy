import { describe, expect, it } from 'vitest'
import { normalizeDependencyScanMode } from '../src/types'

describe('依赖扫描模式', () => {
  it('保留三态值', () => {
    expect(normalizeDependencyScanMode('off')).toBe('off')
    expect(normalizeDependencyScanMode('full')).toBe('full')
    expect(normalizeDependencyScanMode('fallback')).toBe('fallback')
  })

  it('迁移旧布尔配置', () => {
    expect(normalizeDependencyScanMode(true)).toBe('full')
    expect(normalizeDependencyScanMode(false)).toBe('fallback')
  })

  it('未知值回退到 fallback', () => {
    expect(normalizeDependencyScanMode(undefined)).toBe('fallback')
    expect(normalizeDependencyScanMode('precise')).toBe('fallback')
    expect(normalizeDependencyScanMode(1)).toBe('fallback')
  })
})
