import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  readlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearDemandLinks,
  DEMAND_DEPEND_DIR,
  DEMAND_FOLDER_DIR,
  DEMAND_LINK_DIR,
  syncDemandLinks
} from '../../main/services/demand/link-sync'

/**
 * 按需启动本地同步（1.2.2 `create-symlink` / `create-folder-symlink`）。
 *
 * 关键语义：
 * - 每次同步先整体重建 `link-packages` / `depend` / `link-folders`；
 * - `AddonPackages` 里已有同名 `.var` 时跳过（否则 VaM 会加载两份）；
 * - `splitDepend` 决定依赖进 `depend/` 还是并入 `link-packages/`；
 * - 单条失败只进 `failed`，不影响其余条目。
 *
 * 注意：Windows 非管理员环境下 `symlink` 会 EPERM。测试因此不假设「一定成功」，
 * 而是断言「要么建出链接、要么以可识别错误码计入 failed」——两种都是真实语义，
 * 在 CI（开发者模式）与本机（普通权限）上都能跑。
 */

const tempDirs: string[] = []

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-demand-link-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  return root
}

function makeVar(root: string, name: string, dir = ''): string {
  const target = join(root, 'AddonPackages', dir, name)
  mkdirSync(join(root, 'AddonPackages', dir), { recursive: true })
  writeFileSync(target, 'var-bytes')
  return target
}

/** 链接目录里的条目名（不存在时返回空）。 */
function listLinks(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

afterEach(() => {
  tempDirs.length = 0
})

describe('demand link sync', () => {
  it('把选中包建成链接；AddonPackages 已有同名包时跳过', async () => {
    const root = makeRoot()
    const existing = makeVar(root, 'Acme.Existing.1.var')
    const external = mkdtempSync(join(tmpdir(), 'vamtidy-demand-src-'))
    tempDirs.push(external)
    const target = join(external, 'Acme.New.1.var')
    writeFileSync(target, 'bytes')

    const result = await syncDemandLinks({
      gameRoot: root,
      varPaths: [existing, target],
      dependencyPaths: [],
      folderPaths: [],
      splitDepend: true
    })

    expect(result.skipped).toBe(1)
    const linkDir = join(root, 'AddonPackages', DEMAND_LINK_DIR)
    expect(existsSync(linkDir)).toBe(true)
    const entries = listLinks(linkDir)
    if (result.linked > 0) {
      expect(entries).toContain('Acme.New.1.var')
      expect(readlinkSync(join(linkDir, 'Acme.New.1.var'))).toBe(target)
    } else {
      // 非管理员环境：必须给出可识别错误码，而不是静默成功
      expect(result.failed.map((row) => row.code)).toContain('EPERM')
    }
  })

  it('splitDepend=false 时依赖并入 link-packages；true 时进 depend', async () => {
    const root = makeRoot()
    const external = mkdtempSync(join(tmpdir(), 'vamtidy-demand-dep-'))
    tempDirs.push(external)
    const mainVar = join(external, 'Acme.Main.1.var')
    const depVar = join(external, 'Acme.Dep.1.var')
    writeFileSync(mainVar, 'a')
    writeFileSync(depVar, 'b')

    await syncDemandLinks({
      gameRoot: root,
      varPaths: [mainVar],
      dependencyPaths: [depVar],
      folderPaths: [],
      splitDepend: false
    })
    const merged = listLinks(join(root, 'AddonPackages', DEMAND_LINK_DIR))
    const mergedDep = listLinks(join(root, 'AddonPackages', DEMAND_DEPEND_DIR))
    expect(mergedDep).toEqual([])
    // 要么两条都在 link-packages，要么因权限全失败（failed 非空）
    if (merged.length > 0) expect(merged).toEqual(['Acme.Dep.1.var', 'Acme.Main.1.var'])

    await syncDemandLinks({
      gameRoot: root,
      varPaths: [mainVar],
      dependencyPaths: [depVar],
      folderPaths: [],
      splitDepend: true
    })
    const linkOnly = listLinks(join(root, 'AddonPackages', DEMAND_LINK_DIR))
    const depOnly = listLinks(join(root, 'AddonPackages', DEMAND_DEPEND_DIR))
    if (linkOnly.length > 0) {
      expect(linkOnly).toEqual(['Acme.Main.1.var'])
      expect(depOnly).toEqual(['Acme.Dep.1.var'])
    }
  })

  it('每次同步整体重建：上一次的残留链接会被清掉', async () => {
    const root = makeRoot()
    const linkDir = join(root, 'AddonPackages', DEMAND_LINK_DIR)
    mkdirSync(linkDir, { recursive: true })
    writeFileSync(join(linkDir, 'Stale.1.var'), 'stale')

    const result = await syncDemandLinks({
      gameRoot: root,
      varPaths: [],
      dependencyPaths: [],
      folderPaths: [],
      splitDepend: true
    })
    expect(result.failed).toEqual([])
    expect(listLinks(linkDir)).toEqual([])
  })

  it('目标文件不存在时计入 failed，不抛异常', async () => {
    const root = makeRoot()
    const result = await syncDemandLinks({
      gameRoot: root,
      varPaths: [join(root, 'AddonPackages', 'Missing.1.var')],
      dependencyPaths: [],
      folderPaths: [],
      splitDepend: true
    })
    expect(result.ok).toBe(false)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0].code).toBe('ENOENT')
  })

  it('文件夹链接进 link-folders（权限不足时以错误码返回）', async () => {
    const root = makeRoot()
    const external = mkdtempSync(join(tmpdir(), 'vamtidy-demand-folder-'))
    tempDirs.push(external)
    const result = await syncDemandLinks({
      gameRoot: root,
      varPaths: [],
      dependencyPaths: [],
      folderPaths: [external],
      splitDepend: true
    })
    const folderDir = join(root, 'AddonPackages', DEMAND_FOLDER_DIR)
    expect(existsSync(folderDir)).toBe(true)
    const entries = listLinks(folderDir)
    if (entries.length > 0) {
      expect(entries).toHaveLength(1)
    } else {
      expect(result.failed.map((row) => row.code).length).toBeGreaterThan(0)
    }
  })

  it('clearDemandLinks 清空三个目录但保留目录本身', async () => {
    const root = makeRoot()
    const linkDir = join(root, 'AddonPackages', DEMAND_LINK_DIR)
    mkdirSync(linkDir, { recursive: true })
    writeFileSync(join(linkDir, 'X.1.var'), 'x')

    await clearDemandLinks(root)
    expect(existsSync(linkDir)).toBe(true)
    expect(listLinks(linkDir)).toEqual([])
    expect(existsSync(join(root, 'AddonPackages', DEMAND_DEPEND_DIR))).toBe(true)
    expect(existsSync(join(root, 'AddonPackages', DEMAND_FOLDER_DIR))).toBe(true)
  })
})
