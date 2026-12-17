/**
 * 原版 `var:get-all-images` 的尺寸过滤（1.2.2 `VarService.getAllImages`）：
 * - 只收 `.jpg`（大小写不敏感）；
 * - 宽×高 > 1280×720 的图跳过；
 * - 宽 > 高×3 的超宽图跳过。
 *
 * 单独成文件（不 import electron），便于单测。
 */
export const VAR_IMAGE_MAX_PIXELS = 1280 * 720
export const VAR_IMAGE_MAX_ASPECT = 3

export function shouldIncludeVarImage(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false
  if (width <= 0 || height <= 0) return false
  return width * height <= VAR_IMAGE_MAX_PIXELS && width <= height * VAR_IMAGE_MAX_ASPECT
}
