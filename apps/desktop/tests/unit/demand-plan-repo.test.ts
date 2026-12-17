import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 按需启动方案的数据层回归：
 * - 详情抽屉单条保存不能删掉其他方案；
 * - 预设被移除后，旧的 `presetVarNames` 缓存不能再把包带回来；
 * - 预设 `package_names` 为空数组时回落到 `dependencies`。
 */

vi.mock('../../renderer/src/api', () => ({
  api: {
    capsule: {
      presetDepsBegin: async () => ({ sessionId: 's' }),
      presetDepsGet: async () => ({ dependencies: [] }),
      presetDepsEnd: async () => undefined
    },
    fs: {
      exists: async () => true,
      getAllFiles: async () => [],
      mtime: async () => 0
    },
    var: { parse: async () => null }
  }
}))

import {
  getDemandDatabase,
  getPackageDatabase,
  getPresetDatabase
} from '../../renderer/src/db/schema'
import {
  clearDemandIndex,
  loadDemand,
  queryPackages,
  queryPresetRefsForPackage,
  resolveDemandPlanPaths,
  saveDemand,
  upsertDemandPlan,
  type DemandPlanView
} from '../../renderer/src/db/repositories'

beforeEach(async () => {
  await clearDemandIndex()
  await getPackageDatabase().basePackageTable.clear()
  await getPackageDatabase().packagePathTable.clear()
  await getPackageDatabase().packageDependencyTable.clear()
  await getPresetDatabase().basePresetTable.clear()
})

afterAll(async () => {
  await getDemandDatabase().delete()
})

const GROUPS = [{ id: 'g1', name: '常用' }]
const PLANS = [
  { id: 'p1', name: '方案一', groupId: 'g1', createdAt: 1 },
  { id: 'p2', name: '方案二', groupId: 'g1', createdAt: 2 }
]

describe('按需启动方案仓储', () => {
  it('upsertDemandPlan 只更新目标方案，其他方案与分组保持不动', async () => {
    await saveDemand(GROUPS, PLANS)
    const updated: DemandPlanView = {
      ...PLANS[0],
      name: '方案一（改）',
      varNames: ['Acme.Main.1.var'],
      presetPaths: ['C:\\p\\a.vap'],
      folderPaths: ['C:\\f'],
      collectionIds: ['c1'],
      rules: [{ type: 'name', value: 'Acme.' }],
      varDependencyEnabled: true,
      varDependencyNames: ['Dep.A.1']
    }
    await upsertDemandPlan(updated)
    const { groups, plans } = await loadDemand()
    expect(groups).toEqual(GROUPS)
    expect(plans).toHaveLength(2)
    expect(plans.find((plan) => plan.id === 'p2')).toMatchObject(PLANS[1])
    expect(plans.find((plan) => plan.id === 'p1')).toMatchObject({
      name: '方案一（改）',
      varNames: ['Acme.Main.1.var'],
      presetPaths: ['C:\\p\\a.vap'],
      folderPaths: ['C:\\f'],
      collectionIds: ['c1'],
      rules: [{ type: 'name', value: 'Acme.' }],
      varDependencyEnabled: true,
      varDependencyNames: ['Dep.A.1']
    })
  })

  it('没有 presetPaths 时不使用残留的 presetVarNames 缓存', async () => {
    const root = 'C:\\VaM'
    const filePath = `${root}\\AddonPackages\\Acme\\Stale.1.var`
    await getPackageDatabase().basePackageTable.put({
      filename: 'Acme.Stale.1',
      author: 'Acme',
      packageName: 'Stale',
      version: '1',
      category: 'Scene',
      categoryList: ['Scene'],
      dependenciesCount: 0,
      filesize: 1,
      parsingStatus: 'Normal',
      metaCreateTime: 1,
      thumbnailPath: null,
      filepath: filePath,
      gameRoot: root,
      isLatest: true,
      mtime: 1
    })
    const plan: DemandPlanView = {
      id: 'p',
      name: 'p',
      groupId: '',
      createdAt: 1,
      presetVarNames: ['Acme.Stale.1.var']
    }
    const resolved = await resolveDemandPlanPaths(root, plan)
    expect(resolved.varPaths).toEqual([])
    expect(resolved.resolvedVarNames).toEqual([])
  })

  it('预设 package_names 为空数组时回落到 dependencies', async () => {
    const root = 'C:\\VaM'
    await getPackageDatabase().basePackageTable.put({
      filename: 'Acme.Dep.1',
      author: 'Acme',
      packageName: 'Dep',
      version: '1',
      category: 'Scene',
      categoryList: ['Scene'],
      dependenciesCount: 0,
      filesize: 1,
      parsingStatus: 'Normal',
      metaCreateTime: 1,
      thumbnailPath: null,
      filepath: `${root}\\AddonPackages\\Acme.Dep.1.var`,
      gameRoot: root,
      isLatest: true,
      mtime: 1
    })
    await getPresetDatabase().basePresetTable.put({
      filepath: `${root}\\Custom\\Atom\\Person\\Presets\\a.vap`,
      filename: 'a.vap',
      gameId: root,
      type: 'general',
      ext: '.vap',
      packages_count: 1,
      created_at: 1,
      modified_at: 1,
      dependencies_loaded: true,
      package_names: [],
      dependencies: ['Acme.Dep.latest']
    })
    const refs = await queryPresetRefsForPackage('Acme.Dep.1.var')
    expect(refs.map((row) => row.filename)).toEqual(['a.vap'])
    const packages = await queryPackages(root)
    expect(packages[0].requiredBy).toBe(1)
    const light = await queryPackages(root, { requiredBy: false, sorted: false })
    expect(light).toHaveLength(1)
    expect(light[0].requiredBy).toBe(0)
  })
})
