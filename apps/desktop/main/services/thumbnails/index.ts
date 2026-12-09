import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { ThumbnailResult } from '@vamtidy/contracts'

/**
 * 缩略图压缩（alignment-plan B3，用户选定 `pick-and-compress`）。
 *
 * 背景（实测量化，`F:/VAM` 399 个包抽样）：
 * - **0 个包**在根目录有 `screenshot.*` / `thumbnail.*`；
 * - 340/399（85%）回落到「任意第一张图」，其中大量是 `Eyes_LightBrown.png`、
 *   `limbsD.jpg` 这类**贴图**，不是预览图；
 * - 选中的图片体积中位数 25 KB，但 p90 942 KB、最大 **75.7 MB**。
 *
 * 所以要做两件事：
 * 1. **更会选图** —— 先找场景包里与包同名的图或 `Saves/scene` 下的图，
 *    再退到「不像贴图」的根目录图，贴图排最后；
 * 2. **压缩** —— 解码 → 缩到 256px 长边 → WebP q72。实测 256×256 PNG
 *    编码后 1.5 KB，比原图小两个数量级。
 *
 * WASM 走 `WebAssembly.compile` 预编译后注入：jsquash 的 `init()` 在 Node 里
 * 会先 `fetch(url)`，`fetch file://` 失败，所以必须自己读字节传 `Module`。
 */

/** 缩略图长边上限（px）。原版卡片最宽 160px，2 倍图足够。 */
const THUMB_EDGE = 256
const WEBP_QUALITY = 72
/** 低于这个体积的图直接返回原图，不做无意义的重编码。 */
export const DEFAULT_THUMBNAIL_MAX_BYTES = 512 * 1024
/** 超过这个尺寸的条目直接不压缩（解码要吃掉几百 MB 内存）。 */
export const MAX_THUMBNAIL_SOURCE_BYTES = 32 * 1024 * 1024
const MAX_DECODE_BYTES = MAX_THUMBNAIL_SOURCE_BYTES

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff])

/** 从文件头判断 mime，避免信任扩展名。 */
export function detectImageMime(buffer: Buffer): 'image/png' | 'image/jpeg' | null {
  if (buffer.subarray(0, 4).equals(PNG_SIG)) return 'image/png'
  if (buffer.subarray(0, 3).equals(JPEG_SIG)) return 'image/jpeg'
  return null
}

let ready: Promise<{
  decodePng: (data: ArrayBuffer) => Promise<ImageData>
  decodeJpeg: (data: ArrayBuffer) => Promise<ImageData>
  resize: (data: ImageData, options: { width: number; height: number }) => Promise<ImageData>
  encodeWebp: (data: ImageData, options: { quality: number }) => Promise<ArrayBuffer>
}> | null = null

/** 把包内相对路径转成可给 `createRequire` 用的绝对路径。 */
function resolveWasm(specifier: string): string {
  const requireFromHere = createRequire(import.meta.url)
  const pkg = requireFromHere.resolve(specifier)
  return pkg
}

/**
 * 初始化 WASM 模块（单例）。
 *
 * 三处 wasm 都要显式编译：jsquash 的默认 `init()` 不传参时走 `fetch(new URL(...))`，
 * 在 Electron 主进程里 `file://` fetch 不可用（实测 `fetch failed`）。
 */
async function ensureReady(): Promise<NonNullable<typeof ready>> {
  ready ??= (async () => {
    const [pngDecode, jpegDecode, resizeMod, webpEncode] = await Promise.all([
      import('@jsquash/png/decode.js'),
      import('@jsquash/jpeg/decode.js'),
      import('@jsquash/resize'),
      import('@jsquash/webp/encode.js')
    ])

    const [pngWasm, jpegWasm, resizeWasm, webpWasm] = await Promise.all([
      readFile(resolveWasm('@jsquash/png/codec/pkg/squoosh_png_bg.wasm')),
      readFile(resolveWasm('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
      readFile(resolveWasm('@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm')),
      readFile(resolveWasm('@jsquash/webp/codec/enc/webp_enc_simd.wasm'))
    ])

    await Promise.all([
      pngDecode.init(await WebAssembly.compile(pngWasm)),
      jpegDecode.init(await WebAssembly.compile(jpegWasm)),
      resizeMod.initResize(await WebAssembly.compile(resizeWasm)),
      webpEncode.init(await WebAssembly.compile(webpWasm))
    ])

    return {
      decodePng: async (data: ArrayBuffer) => pngDecode.default(data),
      decodeJpeg: async (data: ArrayBuffer) => jpegDecode.default(data),
      resize: async (data: ImageData, options: { width: number; height: number }) =>
        resizeMod.default(data, options),
      encodeWebp: async (data: ImageData, options: { quality: number }) =>
        webpEncode.default(data, options)
    }
  })()
  return ready
}

/**
 * 把任意 PNG/JPEG 压成 256px 长边的 WebP。
 *
 * 返回 `null` 表示这张图不能/不必压：
 * - 超过 32 MB（解码要吃几百 MB 内存，宁可返回原图）；
 * - 不是 PNG/JPEG（调用方已按扩展名筛过，这里兜底）；
 * - 解码失败（真实库里存在损坏图片）。
 *
 * **不抛错**：调用方是缩略图读取路径，一张坏图不该让整个列表报错。
 */
export async function compressThumbnail(
  data: Buffer,
  ext: 'png' | 'jpeg'
): Promise<ThumbnailResult | null> {
  if (data.byteLength > MAX_DECODE_BYTES) return null
  try {
    const tools = await ensureReady()
    const source = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength
    ) as ArrayBuffer
    const decoded = ext === 'png' ? await tools.decodePng(source) : await tools.decodeJpeg(source)
    if (!decoded.width || !decoded.height) return null

    const scale = Math.min(1, THUMB_EDGE / Math.max(decoded.width, decoded.height))
    const width = Math.max(1, Math.round(decoded.width * scale))
    const height = Math.max(1, Math.round(decoded.height * scale))
    // 已经够小就不放大（放大只会变大且更糊）
    const resized = scale < 1 ? await tools.resize(decoded, { width, height }) : decoded

    const encoded = await tools.encodeWebp(
      {
        data: new Uint8ClampedArray(resized.data),
        width: resized.width,
        height: resized.height
      } as ImageData,
      { quality: WEBP_QUALITY }
    )
    return {
      base64: Buffer.from(encoded).toString('base64'),
      mime: 'image/webp',
      width: resized.width,
      height: resized.height
    }
  } catch {
    return null
  }
}

/**
 * 从包内条目里挑最像「预览图」的一张（B3 的选图修正）。
 *
 * 实测结论驱动，按优先级：
 * 1. **根目录** `screenshot.*` / `thumbnail.*`（实测 0 例，但如果以后出现必选它）；
 * 2. **与包同名**的图（`Acme.Scene.1.var` → `.../Acme.Scene.1.jpg`）——
 *    作者给整包画的封面；
 * 3. `Saves/scene/**` 下的图 —— 场景包最常见的封面位置（实测 236 个包）；
 * 4. 根目录（深度 1）的图 —— 通常是包封面；
 * 5. 其余图里**排除明显的贴图**：文件名含 `normal`/`_n`/`diffuse`/`_d`/
 *    `spec`/`mask`/`alpha`/`eyes`/`limb`/`face`/`torso`/`heads`/`mouth` 等；
 * 6. 兜底取第一张图。
 *
 * 为什么不做「按体积挑最大的」：实测最大那张 75.7 MB，多半是未压缩贴图，
 * 挑它会直接卡死页面。
 */
export function pickThumbnailEntry(
  entries: readonly { path: string; size: number }[],
  packageStem: string
): { path: string; size: number } | null {
  const images = entries.filter((entry) => /\.(png|jpe?g)$/i.test(entry.path))
  if (images.length === 0) return null
  const lowerStem = packageStem.toLowerCase()

  const rootSpecial = images.find((entry) => {
    const lower = entry.path.toLowerCase()
    return !lower.includes('/') && /^(screenshot|thumbnail)\.(png|jpe?g)$/.test(lower)
  })
  if (rootSpecial) return rootSpecial

  const sameName = images.find((entry) => {
    const lower = entry.path.toLowerCase()
    const slash = lower.lastIndexOf('/')
    const stem = lower.slice(slash + 1).replace(/\.(png|jpe?g)$/, '')
    return stem === lowerStem
  })
  if (sameName) return sameName

  const sceneDir = images.find((entry) => entry.path.toLowerCase().startsWith('saves/scene/'))
  if (sceneDir) return sceneDir

  const rootImage = images
    .filter((entry) => !entry.path.includes('/'))
    .sort((a, b) => a.path.localeCompare(b.path))[0]
  if (rootImage) return rootImage

  // 贴图关键词：这些名字在实测里大量重复出现，基本都是材质贴图而非预览图
  const TEXTURE_RE =
    /(normal|_n\.|diffuse|_d\.|spec|mask|alpha|subdermal|eyes|limb|face|torso|heads?|mouth|teeth|tongue|nails?)/i
  const previews = images
    .filter((entry) => !TEXTURE_RE.test(entry.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  if (previews.length > 0) return previews[0]

  return [...images].sort((a, b) => a.path.localeCompare(b.path))[0]
}
