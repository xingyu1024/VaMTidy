import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import {
  CollectionDatabase,
  CommonDatabase,
  DemandDatabase,
  PackageDatabase,
  PresetDatabase
} from '../../renderer/src/db/schema'

/**
 * 结构回归：库名 / 表名 / 版本 / 索引串必须与 vambox 1.2.2 逐字一致。
 *
 * 这些值是从 `app.asar` 的入口 chunk（`index-DEu1EM7a.js`）里还原出来的，
 * 一旦有人「顺手优化」schema，两仓的 IndexedDB 就不再同构，
 * `%APPDATA%/vambox/IndexedDB` 也就不能被本仓读懂。
 */

const EXPECTED = {
  CommonDatabase: {
    version: 1,
    stores: {
      gameDirectoryTable: 'id,name,gamePath,vamPath,addonPath,isValid,isTransfer,isNTFS',
      commonFolderTable: 'id,name,path,game_id,created_at'
    }
  },
  PackageDatabase: {
    version: 5,
    stores: {
      addonLibraryTable: 'id,name,path,isValid,gameId',
      basePackageTable:
        '++id,fileHash,filename,author,packageName,version,category,categoryList,dependenciesCount,filesize,parsingStatus,metaCreateTime,thumbnailPath,[author+packageName]',
      packagePathTable: 'filepath,filename,fileHash,addonId',
      packageDependencyTable:
        'id,fileHash,filename,dependency,[filename+dependency],[fileHash+dependency]'
    }
  },
  DemandDatabase: {
    version: 4,
    stores: {
      demandPlanTable: 'id,name,createdAt,type,belongGroupId',
      demandGroupTable: 'id,name,createdAt',
      demandUsingPlanTable: 'id,planId,belongGameId,createdAt,[planId+belongGameId]'
    }
  },
  PresetDatabase: {
    version: 3,
    stores: {
      basePresetTable:
        'filepath,filename,gameId,type,ext,packages_count,created_at,modified_at,dependencies_loaded'
    }
  },
  CollectionDatabase: {
    version: 4,
    stores: {
      collectionTable:
        'id,name,parentId,type,source,exclusive,createdAt,updatedAt,sortOrder,belongGroupId',
      collectionGroupTable: 'id,name,source,createdAt',
      collectionItemTable: 'id,collectionId,varFilename,[collectionId+varFilename]',
      dynamicRuleTable: 'id,collectionId',
      varAnnotationTable: 'filename,rating,updatedAt',
      tagDefinitionTable: 'id,name,createdAt'
    }
  }
} as const

const BUILDERS = {
  CommonDatabase: () => new CommonDatabase(),
  PackageDatabase: () => new PackageDatabase(),
  DemandDatabase: () => new DemandDatabase(),
  PresetDatabase: () => new PresetDatabase(),
  CollectionDatabase: () => new CollectionDatabase()
} as const

const allDbs: Dexie[] = []

beforeEach(async () => {
  await Promise.all(allDbs.splice(0).map((db) => db.delete()))
})

describe('IndexedDB 结构与 vambox 1.2.2 一致', () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    it(`${name}：库名、版本、表与索引串逐字一致`, async () => {
      const db = BUILDERS[name as keyof typeof BUILDERS]()
      allDbs.push(db)
      await db.open()

      expect(db.name).toBe(name)
      expect(db.verno).toBe(expected.version)

      const names = db.tables.map((table) => table.name).sort()
      expect(names).toEqual(Object.keys(expected.stores).sort())

      for (const [tableName, spec] of Object.entries(expected.stores)) {
        const table = db.table(tableName)
        expect(table.schema.primKey.src).toBe(
          spec.split(',').map((part) => part.trim())[0]
        )
        expect(table.schema.indexes.map((index) => index.src)).toEqual(
          spec
            .split(',')
            .map((part) => part.trim())
            .slice(1)
            .filter(Boolean)
        )
      }
    })
  }

  it('PackageDatabase.basePackageTable 是自增主键（++id）', async () => {
    const db = new PackageDatabase()
    allDbs.push(db)
    await db.open()
    expect(db.table('basePackageTable').schema.primKey.auto).toBe(true)
  })

  it('写一行 VAR 元数据后可按复合索引 [author+packageName] 命中', async () => {
    const db = new PackageDatabase()
    allDbs.push(db)
    await db.open()
    await db.table('basePackageTable').add({
      filename: 'AcidBubbles.EyeMovement.12',
      author: 'AcidBubbles',
      packageName: 'EyeMovement',
      version: '12',
      category: 'Looks',
      categoryList: ['Looks'],
      dependenciesCount: 0,
      filesize: 1024,
      parsingStatus: 'Normal',
      metaCreateTime: 1,
      thumbnailPath: null,
      filepath: 'F:\\VAM\\AddonPackages\\AcidBubbles.EyeMovement.12.var',
      gameRoot: 'F:\\VAM',
      isLatest: false,
      mtime: 1
    })
    const rows = await db
      .table('basePackageTable')
      .where('[author+packageName]')
      .equals(['AcidBubbles', 'EyeMovement'])
      .toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0].filesize).toBe(1024)
  })

  it('复合主键外的复合索引 [collectionId+varFilename] 可查', async () => {
    const db = new CollectionDatabase()
    allDbs.push(db)
    await db.open()
    await db.table('collectionItemTable').put({
      id: 'c-1::a.var',
      collectionId: 'c-1',
      varFilename: 'a.var'
    })
    const rows = await db
      .table('collectionItemTable')
      .where('[collectionId+varFilename]')
      .equals(['c-1', 'a.var'])
      .toArray()
    expect(rows).toHaveLength(1)
  })
})
