import { describe, expect, it } from 'vitest'
import {
  VAR_IMAGE_MAX_ASPECT,
  VAR_IMAGE_MAX_PIXELS,
  shouldIncludeVarImage
} from '../../main/services/thumbnails/var-image-filter'

describe('shouldIncludeVarImage（原版 var:get-all-images 尺寸过滤）', () => {
  it('常规方图与竖图通过', () => {
    expect(shouldIncludeVarImage(512, 512)).toBe(true)
    expect(shouldIncludeVarImage(500, 500)).toBe(true)
    expect(shouldIncludeVarImage(720, 1280)).toBe(true)
  })

  it('超过 1280×720 像素总数跳过', () => {
    expect(VAR_IMAGE_MAX_PIXELS).toBe(1280 * 720)
    expect(shouldIncludeVarImage(1024, 1024)).toBe(false)
    expect(shouldIncludeVarImage(1281, 720)).toBe(false)
  })

  it('宽超过高×3 的超宽图跳过', () => {
    expect(VAR_IMAGE_MAX_ASPECT).toBe(3)
    expect(shouldIncludeVarImage(900, 300)).toBe(true)
    expect(shouldIncludeVarImage(901, 300)).toBe(false)
  })

  it('非法尺寸不通过', () => {
    expect(shouldIncludeVarImage(0, 0)).toBe(false)
    expect(shouldIncludeVarImage(Number.NaN, 512)).toBe(false)
  })
})
