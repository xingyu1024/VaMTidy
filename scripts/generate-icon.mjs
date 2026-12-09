/**
 * 生成应用图标：`build/icon.png`（256）与 `build/icon.ico`（16..256 多尺寸）。
 *
 * 为什么自己画：仓库里原来的 icon 是占位蓝方块。图标属于品牌资产，
 * 又不能从原版 vambox 复制（合规边界），所以用纯几何自绘并保留生成脚本——
 * 只要改这里的坐标就能重出全套尺寸，不需要外部美术工具或图像库。
 *
 * 用法：`node scripts/generate-icon.mjs`
 *
 * 实现要点：
 * - 4× 超采样后面积平均降采样，边缘不锯齿；
 * - PNG 用 zlib 手写（IHDR/IDAT/IEND），不依赖第三方编码器；
 * - ICO 用 BMP（DIB）条目承载 ≤128px，256px 用 PNG 条目——与 electron-builder
 *   打包 Windows 资源时的期望一致（只有 256 允许内嵌 PNG）。
 */

import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT_DIR = join(fileURLToPath(new URL('..', import.meta.url)), 'build')

/** 画布边长（主稿）。所有几何坐标都用 0..SIZE 的比例描述。 */
const SIZE = 1024
const SS = 4
const RENDER = SIZE * SS

/** 主色到深色的竖直渐变（与应用主色 #FF7692 同族）。 */
const GRADIENT_TOP = [0xff, 0x76, 0x92]
const GRADIENT_BOTTOM = [0xd8, 0x3f, 0x6d]
/** 顶部菱形面上「勾」的颜色：深一档，压在白面上才够清楚。 */
const CHECK = [0xd6, 0x36, 0x67]

// ── 光栅化基础设施 ────────────────────────────────────────────────

/** RGBA 画布。 */
function createCanvas(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) }
}

/** 源覆盖混合（非预乘 alpha）。 */
function blendPixel(canvas, x, y, r, g, b, a) {
  if (a <= 0 || x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return
  const alpha = a / 255
  const i = (y * canvas.width + x) * 4
  const dst = canvas.data
  const na = alpha + (dst[i + 3] / 255) * (1 - alpha)
  if (na <= 0) return
  dst[i] = (r * alpha + dst[i] * (dst[i + 3] / 255) * (1 - alpha)) / na
  dst[i + 1] = (g * alpha + dst[i + 1] * (dst[i + 3] / 255) * (1 - alpha)) / na
  dst[i + 2] = (b * alpha + dst[i + 2] * (dst[i + 3] / 255) * (1 - alpha)) / na
  dst[i + 3] = na * 255
}

function bboxOf(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return {
    minX: Math.max(0, Math.floor(minX)),
    minY: Math.max(0, Math.floor(minY)),
    maxX: Math.min(RENDER - 1, Math.ceil(maxX)),
    maxY: Math.min(RENDER - 1, Math.ceil(maxY))
  }
}

/**
 * 填充多边形（偶奇规则，像素中心采样）。
 * `colorAt(x, y)` 返回 `[r,g,b,a]`，供渐变填充复用同一套扫描线。
 */
function fillPolygon(canvas, points, colorAt) {
  const { minX, minY, maxX, maxY } = bboxOf(points)
  const edges = points.map((point, index) => [point, points[(index + 1) % points.length]])
  for (let y = minY; y <= maxY; y += 1) {
    const sampleY = y + 0.5
    const crossings = []
    for (const [[x1, y1], [x2, y2]] of edges) {
      if (y1 === y2) continue
      if ((sampleY >= y1 && sampleY < y2) || (sampleY >= y2 && sampleY < y1)) {
        crossings.push(x1 + ((sampleY - y1) / (y2 - y1)) * (x2 - x1))
      }
    }
    if (crossings.length < 2) continue
    crossings.sort((a, b) => a - b)
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const from = Math.max(minX, Math.ceil(crossings[index] - 0.5))
      const to = Math.min(maxX, Math.floor(crossings[index + 1] - 0.5))
      for (let x = from; x <= to; x += 1) {
        const [r, g, b, a] = colorAt(x + 0.5, sampleY)
        blendPixel(canvas, x, y, r, g, b, a)
      }
    }
  }
}

/** 圆角矩形（用四段圆弧离散成多边形，避免逐像素做距离判定）。 */
function roundedRectPath(left, top, width, height, radius, segments = 24) {
  const points = []
  const corners = [
    [left + width - radius, top + radius, -Math.PI / 2],
    [left + width - radius, top + height - radius, 0],
    [left + radius, top + height - radius, Math.PI / 2],
    [left + radius, top + radius, Math.PI]
  ]
  for (const [cx, cy, start] of corners) {
    for (let step = 0; step <= segments; step += 1) {
      const angle = start + (step / segments) * (Math.PI / 2)
      points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius])
    }
  }
  return points
}

/** 粗折线（圆头）：按「到线段的距离」判定，只扫 bbox。 */
function fillThickPolyline(canvas, points, width, color) {
  const half = width / 2
  const padded = []
  for (const [x, y] of points) {
    padded.push([x - half, y - half], [x + half, y + half])
  }
  const { minX, minY, maxX, maxY } = bboxOf(padded)
  const segments = points.slice(0, -1).map((point, index) => [point, points[index + 1]])
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5
      const py = y + 0.5
      for (const [[x1, y1], [x2, y2]] of segments) {
        const dx = x2 - x1
        const dy = y2 - y1
        const lengthSq = dx * dx + dy * dy
        const t =
          lengthSq === 0
            ? 0
            : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSq))
        const cx = x1 + t * dx
        const cy = y1 + t * dy
        if ((px - cx) ** 2 + (py - cy) ** 2 <= half * half) {
          blendPixel(canvas, x, y, color[0], color[1], color[2], color[3] ?? 255)
          break
        }
      }
    }
  }
}

// ── 面积平均降采样 ─────────────────────────────────────────────────

/** 从 source 按面积权重缩放到 targetW×targetH（支持非整数倍）。 */
function resample(source, targetW, targetH) {
  const target = createCanvas(targetW, targetH)
  const scaleX = source.width / targetW
  const scaleY = source.height / targetH
  for (let y = 0; y < targetH; y += 1) {
    const y0 = y * scaleY
    const y1 = y0 + scaleY
    for (let x = 0; x < targetW; x += 1) {
      const x0 = x * scaleX
      const x1 = x0 + scaleX
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let total = 0
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy += 1) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy)
        if (wy <= 0) continue
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx += 1) {
          const wx = Math.min(x1, sx + 1) - Math.max(x0, sx)
          if (wx <= 0) continue
          const weight = wx * wy
          const i = (sy * source.width + sx) * 4
          const alpha = source.data[i + 3] / 255
          // 预乘后累加，避免透明边缘把颜色拉黑
          r += source.data[i] * alpha * weight
          g += source.data[i + 1] * alpha * weight
          b += source.data[i + 2] * alpha * weight
          a += alpha * weight
          total += weight
        }
      }
      const index = (y * targetW + x) * 4
      if (total > 0 && a > 0) {
        target.data[index] = r / a
        target.data[index + 1] = g / a
        target.data[index + 2] = b / a
        target.data[index + 3] = (a / total) * 255
      }
    }
  }
  return target
}

// ── 图标绘制 ───────────────────────────────────────────────────────

/** 把 0..1 比例坐标换算到渲染分辨率。 */
const at = (u, v) => [u * RENDER, v * RENDER]

function drawIcon() {
  const canvas = createCanvas(RENDER, RENDER)

  // 1) 圆角底：主色竖直渐变（22.6% 圆角，接近 Windows 11 图标规范）
  const tile = roundedRectPath(0, 0, RENDER, RENDER, RENDER * 0.226)
  fillPolygon(canvas, tile, (_x, y) => {
    const t = y / RENDER
    return [
      Math.round(GRADIENT_TOP[0] + (GRADIENT_BOTTOM[0] - GRADIENT_TOP[0]) * t),
      Math.round(GRADIENT_TOP[1] + (GRADIENT_BOTTOM[1] - GRADIENT_TOP[1]) * t),
      Math.round(GRADIENT_TOP[2] + (GRADIENT_BOTTOM[2] - GRADIENT_TOP[2]) * t),
      255
    ]
  })

  // 2) 等轴测立方体（VAR 包 = zip 箱），三面用不同白度做体积
  const top = at(0.5, 0.235)
  const right = at(0.775, 0.383)
  const bottom = at(0.5, 0.531)
  const left = at(0.225, 0.383)
  const leftBottom = at(0.225, 0.69)
  const frontBottom = at(0.5, 0.838)
  const rightBottom = at(0.775, 0.69)

  fillPolygon(canvas, [top, right, bottom, left], () => [255, 255, 255, 255])
  fillPolygon(canvas, [left, bottom, frontBottom, leftBottom], () => [255, 255, 255, 214])
  fillPolygon(canvas, [right, bottom, frontBottom, rightBottom], () => [255, 255, 255, 158])

  // 3) 顶面「勾」：白色菱形上压深色，表示已整理
  fillThickPolyline(
    canvas,
    [at(0.408, 0.377), at(0.472, 0.437), at(0.596, 0.313)],
    RENDER * 0.052,
    [...CHECK, 255]
  )

  return canvas
}

// ── PNG / ICO 编码 ─────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function encodePng(canvas) {
  const raw = Buffer.alloc((canvas.width * 4 + 1) * canvas.height)
  for (let y = 0; y < canvas.height; y += 1) {
    const rowStart = y * (canvas.width * 4 + 1)
    raw[rowStart] = 0 // filter: none
    Buffer.from(canvas.data.buffer, y * canvas.width * 4, canvas.width * 4).copy(raw, rowStart + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(canvas.width, 0)
  ihdr.writeUInt32BE(canvas.height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** 32 位 BMP 条目（ICO 里的 DIB）：BITMAPINFOHEADER + BGRA 行 + 1bpp AND 掩码。 */
function encodeBmpEntry(canvas) {
  const width = canvas.width
  const height = canvas.height
  const xorStride = width * 4
  const xor = Buffer.alloc(xorStride * height)
  for (let y = 0; y < height; y += 1) {
    const sourceY = height - 1 - y // BMP 自下而上
    for (let x = 0; x < width; x += 1) {
      const src = (sourceY * width + x) * 4
      const dst = y * xorStride + x * 4
      xor[dst] = canvas.data[src + 2]
      xor[dst + 1] = canvas.data[src + 1]
      xor[dst + 2] = canvas.data[src]
      xor[dst + 3] = canvas.data[src + 3]
    }
  }
  const maskStride = Math.ceil(width / 32) * 4
  const mask = Buffer.alloc(maskStride * height)
  for (let y = 0; y < height; y += 1) {
    const sourceY = height - 1 - y
    for (let x = 0; x < width; x += 1) {
      if (canvas.data[(sourceY * width + x) * 4 + 3] !== 0) continue
      mask[y * maskStride + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(width, 4)
  header.writeInt32LE(height * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(0, 16)
  header.writeUInt32LE(xor.length + mask.length, 20)
  return Buffer.concat([header, xor, mask])
}

function encodeIco(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  let offset = 6 + entries.length * 16
  const directory = []
  const payloads = []
  for (const entry of entries) {
    const dir = Buffer.alloc(16)
    dir[0] = entry.size >= 256 ? 0 : entry.size
    dir[1] = entry.size >= 256 ? 0 : entry.size
    dir[2] = 0
    dir[3] = 0
    dir.writeUInt16LE(1, 4)
    dir.writeUInt16LE(32, 6)
    dir.writeUInt32LE(entry.data.length, 8)
    dir.writeUInt32LE(offset, 12)
    offset += entry.data.length
    directory.push(dir)
    payloads.push(entry.data)
  }
  return Buffer.concat([header, ...directory, ...payloads])
}

// ── 主流程 ─────────────────────────────────────────────────────────

const master = resample(drawIcon(), SIZE, SIZE)

mkdirSync(OUT_DIR, { recursive: true })

const pngPath = join(OUT_DIR, 'icon.png')
writeFileSync(pngPath, encodePng(resample(master, 256, 256)))

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
const icoEntries = ICO_SIZES.map((size) => {
  const scaled = resample(master, size, size)
  return { size, data: size >= 256 ? encodePng(scaled) : encodeBmpEntry(scaled) }
})
writeFileSync(join(OUT_DIR, 'icon.ico'), encodeIco(icoEntries))

console.log(`icon.png  -> ${pngPath}`)
console.log(`icon.ico  -> ${ICO_SIZES.join('/')} px`)
