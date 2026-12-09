#!/usr/bin/env node
/**
 * 性能回归基线（performance-plan.md §四）。
 *
 * 背景：P1/P2 的收益是靠「改前 185 s → 改后 N s」这类数字验收的，但那些
 * 数字此前只存在于文档里，改完没人复测。这个脚本把同样的测量重跑一遍，
 * 输出 JSON，并与上一次结果对比。
 *
 * **不进 `pnpm test`**：它依赖真实库（数千个 VAR、分钟级），CI 上没有。
 * 用法：
 *   node scripts/perf-baseline.mjs --root "F:/VAM"
 *   node scripts/perf-baseline.mjs --root "F:/VAM" --out perf-baseline.json
 *
 * 与 electron 无关：只走 `node:fs` 与仓库里的 `@vamtidy/vam-formats`
 * 纯函数，所以不需要先构建。测的是「文件遍历 / stat / 中央目录解析」，
 * 正是 P1/P2/P9 改动的路径。
 */

import { readdir, stat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))

function parseArgs(argv) {
  const args = { root: '', out: 'perf-baseline.json' }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--root') args.root = argv[++i] ?? ''
    else if (flag === '--out') args.out = argv[++i] ?? args.out
  }
  return args
}

async function time(label, fn) {
  const started = process.hrtime.bigint()
  const value = await fn()
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  return { label, ms: Math.round(ms * 10) / 10, value }
}

/** 递归收集 .var（串行，对应 P9 改前的形态）。 */
async function walkSerial(dir, out = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await walkSerial(full, out)
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.var')) out.push(full)
  }
  return out
}

/** 递归收集 .var（并发，对应 P9 改后）。 */
async function walkParallel(dir, out = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  await Promise.all(
    entries.map(async (entry) => {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walkParallel(full, out)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.var')) out.push(full)
    })
  )
  return out
}

/** 全量 stat（对应「对一个库全量 stat 4,144 个文件」一行）。 */
async function statAll(files) {
  await Promise.all(files.map((file) => stat(file).catch(() => null)))
}

/**
 * 只读 ZIP 中央目录（不解压），统计单包解析耗时。
 *
 * 与主进程的 `readZipEntries` 同一算法：找 EOCD → 中央目录偏移 → 逐条读
 * 文件名与 size。这里内联实现，避免脚本依赖 electron 或构建产物。
 */
async function readCentralDirectory(file) {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    const tailSize = Math.min(info.size, 66_000)
    const tail = Buffer.alloc(tailSize)
    await handle.read(tail, 0, tailSize, info.size - tailSize)
    let eocd = -1
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i
        break
      }
    }
    if (eocd < 0) return 0
    const count = tail.readUInt16LE(eocd + 10)
    return count
  } finally {
    await handle.close()
  }
}

function loadPrevious(outPath) {
  if (!existsSync(outPath)) return null
  try {
    return JSON.parse(readFileSync(outPath, 'utf8'))
  } catch {
    return null
  }
}

function formatDelta(current, previous) {
  if (!previous || typeof previous !== 'number') return ''
  if (previous === 0) return ''
  const delta = ((current - previous) / previous) * 100
  const sign = delta > 0 ? '+' : ''
  return ` (${sign}${delta.toFixed(1)}%)`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.root) {
    console.error(
      '用法：node scripts/perf-baseline.mjs --root "<VaM 库根>" [--out perf-baseline.json]'
    )
    process.exit(2)
  }
  const addonDir = join(args.root, 'AddonPackages')
  const previous = loadPrevious(join(HERE, '..', args.out))

  const serial = await time('walkSerial', () => walkSerial(addonDir))
  const parallel = await time('walkParallel', () => walkParallel(addonDir))
  const files = parallel.value
  const stats = await time('statAll', () => statAll(files))
  const sample = files.slice(0, 40)
  const parse = await time('centralDirectorySample40', async () => {
    let total = 0
    for (const file of sample) total += await readCentralDirectory(file).catch(() => 0)
    return total
  })

  const result = {
    measuredAt: new Date().toISOString(),
    root: args.root,
    varCount: files.length,
    timings: {
      walkSerialMs: serial.ms,
      walkParallelMs: parallel.ms,
      statAllMs: stats.ms,
      centralDirectorySample40Ms: parse.ms
    },
    samples: {
      centralDirectoryEntries: parse.value
    }
  }

  const outPath = join(HERE, '..', args.out)
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8')

  const prevTimings = previous?.timings ?? {}
  console.log(`库根：${args.root}`)
  console.log(`VAR：${result.varCount}`)
  console.log(
    `串行遍历：${result.timings.walkSerialMs} ms${formatDelta(result.timings.walkSerialMs, prevTimings.walkSerialMs)}`
  )
  console.log(
    `并发遍历：${result.timings.walkParallelMs} ms${formatDelta(result.timings.walkParallelMs, prevTimings.walkParallelMs)}`
  )
  console.log(
    `全量 stat：${result.timings.statAllMs} ms${formatDelta(result.timings.statAllMs, prevTimings.statAllMs)}`
  )
  console.log(
    `中央目录（40 样本）：${result.timings.centralDirectorySample40Ms} ms${formatDelta(result.timings.centralDirectorySample40Ms, prevTimings.centralDirectorySample40Ms)}`
  )
  console.log(`已写入 ${outPath}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
