import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * 多库根索引隔离（D-74）。
 *
 * `syncPackageLibrary` 早年只同步活动库根，于是「磁盘上已消失的行」按全表清理。
 * 现在库目录页会为每个库根各跑一轮同步，全表清理会把别的库索引一并删掉——
 * 这条用例守住「只清本轮库根的行」。
 */

const fsState = vi.hoisted(() => ({
  files: new Map<string, string[]>(),
  mtime: 1,
  depGetCalls: 0
}))

vi.mock('../../renderer/src/api', () => ({
  api: {
    fs: {
      exists: async () => true,
      getAllFiles: async (dir: string) => fsState.files.get(dir) ?? [],
      mtime: async () => fsState.mtime
    },
    capsule: {
      presetDepsBegin: async () => ({ sessionId: 's' }),
      presetDepsGet: async () => {
        fsState.depGetCalls += 1
        return { dependencies: [] }
      },
      presetDepsEnd: async () => undefined
    },
    var: { parse: async () => null }
  }
}))

import { PackageDatabase } from '../../renderer/src/db/schema'
import { syncDependencies, syncPackageLibrary } from '../../renderer/src/db/repositories'

const ROOT_A = 'C:\\VaM A'
const ROOT_B = 'D:\\VaM B'
const DIR_A = `${ROOT_A}\\AddonPackages`
const DIR_B = `${ROOT_B}\\AddonPackages`

let db: PackageDatabase | null = null

function open(): PackageDatabase {
  db ??= new PackageDatabase()
  return db
}

afterEach(async () => {
  fsState.files.clear()
  fsState.depGetCalls = 0
  if (db) {
    await db.delete()
    db = null
  }
})

describe('syncPackageLibrary 多库根', () => {
  it('同步 A 库不删 B 库的行，只清理 A 库磁盘上消失的包', async () => {
    const keepA = `${DIR_A}\\Acme.Keep.1.var`
    const goneA = `${DIR_A}\\Acme.Gone.1.var`
    const fileB = `${DIR_B}\\Other.Solo.1.var`
    fsState.files.set(DIR_A, [keepA])
    fsState.files.set(DIR_B, [fileB])

    // 先让两个库各建一次索引（B 库稍后不再同步）
    await syncPackageLibrary(ROOT_A)
    await syncPackageLibrary(ROOT_B)
    expect(await open().packagePathTable.count()).toBe(2)

    // A 库磁盘上少了 Gone，B 库文件仍在但本轮不同步 B
    fsState.files.set(DIR_A, [keepA, goneA])
    await syncPackageLibrary(ROOT_A)
    fsState.files.set(DIR_A, [keepA])
    await syncPackageLibrary(ROOT_A)

    const paths = (await open().packagePathTable.toArray()).map((row) => row.filepath)
    expect(paths).toContain(keepA)
    expect(paths).toContain(fileB)
    expect(paths).not.toContain(goneA)
    // 库目录行也都保留，且各库计数互不串
    const rows = await open().addonLibraryTable.toArray()
    expect(rows.map((row) => row.id).sort()).toEqual([ROOT_A, ROOT_B].sort())
    expect(await open().packagePathTable.where('addonId').equals(ROOT_B).count()).toBe(1)
  })

  it('同名包在另一库仍有副本时，不删除共享的依赖行', async () => {
    const shared = 'Acme.Shared.1.var'
    fsState.files.set(DIR_A, [shared])
    fsState.files.set(DIR_B, [shared])
    await syncPackageLibrary(ROOT_A)
    await syncPackageLibrary(ROOT_B)
    await open().packageDependencyTable.put({
      id: 'Acme.Shared.1::Dep.X.1',
      filename: 'Acme.Shared.1',
      dependency: 'Dep.X.1'
    })

    // A 库删掉同名包，但 B 库还有：依赖行必须保留
    fsState.files.set(DIR_A, [])
    await syncPackageLibrary(ROOT_A)
    expect(await open().packageDependencyTable.count()).toBe(1)

    // B 库也删掉后，最后一个副本消失，依赖行才清理
    fsState.files.set(DIR_B, [])
    await syncPackageLibrary(ROOT_B)
    expect(await open().packageDependencyTable.count()).toBe(0)
  })

  it('零依赖包也标记 dependenciesSynced，第二次补齐不再重复解析', async () => {
    fsState.files.set(DIR_A, [`${DIR_A}\\Acme.Empty.1.var`])
    await syncPackageLibrary(ROOT_A)
    const before = await open().basePackageTable.toArray()
    expect(before[0].dependenciesSynced).toBe(false)

    expect(await syncDependencies(ROOT_A)).toBe(1)
    const after = await open().basePackageTable.toArray()
    expect(after[0].dependenciesSynced).toBe(true)
    expect(after[0].dependenciesCount).toBe(0)
    expect(fsState.depGetCalls).toBe(1)

    expect(await syncDependencies(ROOT_A)).toBe(0)
    expect(fsState.depGetCalls).toBe(1)
  })
})
