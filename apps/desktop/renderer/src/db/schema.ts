import Dexie, { type Table } from 'dexie'

/**
 * IndexedDB 结构（5 个库：Common / Package / Demand / Preset / Collection）。
 *
 * 库名 / 表名 / 版本号 / 索引串属于持久化契约，升级时必须提供迁移，
 * 不要直接重排或删除已有索引。
 *
 * 表结构不做任何私有字段的索引声明（额外字段是允许的，
 * Dexie 只索引 schema 里声明的路径）。
 */

// ── CommonDatabase v1（库目录 + 常用文件夹） ─────────────────────────
export interface GameDirectoryRow {
  id: string
  name: string
  gamePath: string
  vamPath: string
  addonPath: string
  isValid: boolean
  isTransfer: boolean
  isNTFS: boolean
}

export interface CommonFolderRow {
  id: string
  name: string
  path: string
  game_id: string
  created_at: number
}

// ── PackageDatabase v5（VAR 元数据索引） ────────────────────────────
export interface AddonLibraryRow {
  id: string
  name: string
  path: string
  isValid: boolean
  gameId: string
}

export interface BasePackageRow {
  /** 自增主键（schema 声明 `++id`） */
  id?: number
  fileHash?: string | null
  /** 不含 `.var` 的文件名，如 `TRASHINATOR.prey_extended.4` */
  filename: string
  author: string
  packageName: string
  version: string
  category: string
  categoryList: string[]
  dependenciesCount: number
  filesize: number
  /** `Normal` / `Failed`。原版用它标记解析结果，失败不打断整库 */
  parsingStatus: string
  metaCreateTime: number
  thumbnailPath: string | null
  /** 以下为本仓扩展字段：不写进 schema 索引，供增量扫描与 UI 使用 */
  filepath: string
  gameRoot: string
  isLatest: boolean
  mtime: number
  /** `metaCreateTime` 已按包内 meta.json 的 zip 时间写入（旧索引缺此标记，升级后重解析一次） */
  metaTimeZip?: boolean
  /** 包内命中的全部类型（原版 `categoryList` 语义：外观/服饰/发型/场景…，首项为主标签） */
  categoryTypes?: string[]
  /**
   * 分类规则版本。旧索引没有该字段 → 下次同步强制重解析一次，
   * 让 `category` / `categoryTypes` 从旧的展示规则迁到 1.2.2 口径。
   */
  categoryRuleVersion?: number
  /** 依赖补齐已完成（含 0 依赖的包）；旧索引缺此标记时后台补一次 */
  dependenciesSynced?: boolean
}

export interface PackagePathRow {
  filepath: string
  filename: string
  fileHash?: string | null
  addonId: string
}

export interface PackageDependencyRow {
  /** 非自增主键（schema 里是普通 `id`），原版用 nanoid() 生成 */
  id: string
  fileHash?: string | null
  filename: string
  dependency: string
}

// ── DemandDatabase v4（按需启动方案） ────────────────────────────────
export interface DemandPlanRow {
  id: string
  name: string
  createdAt: number
  type: string
  belongGroupId: string
  /** 自动规则（JSON：`{"type":"name"|"path","value":"..."}`） */
  includeAutomaticRules?: string[]
  includeCollectionIds?: string[]
  /** 方案引用的预设文件绝对路径（原版 `includePresetPaths`） */
  includePresetPaths?: string[]
  /** 预设解析出的 VAR 文件名（原版 `includePresetVarNames`） */
  includePresetVarNames?: string[]
  /** 方案引用的文件夹绝对路径（原版 `includeFolderPaths`，链进 `link-folders`） */
  includeFolderPaths?: string[]
  /** 已解析出的依赖包名（原版 `include*VarDependencyNames`；生成链接时按开关重算） */
  includeVarDependencyNames?: string[]
  includePresetVarDependencyNames?: string[]
  includeCollectionVarDependencyNames?: string[]
  varDependencyEnabled?: boolean
  presetDependencyEnabled?: boolean
  collectionDependencyEnabled?: boolean
  /**
   * 扩展字段（非索引，不升库版本）：方案包含的 VAR 文件名（`Creator.Pkg.1.var`）。
   *
   * 原版方案的 `includeVarNames` / `includePresetVarNames` 等字段就是这套语义——
   * 「生成链接」时把这里的包软链进 `AddonPackages/link-packages`。
   */
  includeVarNames?: string[]
  /** 扩展字段：方案里显式排除的依赖包名（原版 `excludeDependencyNames`） */
  excludeDependencyNames?: string[]
}

export interface DemandGroupRow {
  id: string
  name: string
  createdAt: number
}

export interface DemandUsingPlanRow {
  id: string
  planId: string
  belongGameId: string
  createdAt: number
}

// ── PresetDatabase v3（预设扫描结果） ───────────────────────────────
export interface BasePresetRow {
  filepath: string
  filename: string
  gameId: string
  type: string
  ext: string
  packages_count: number
  created_at: number
  modified_at: number
  dependencies_loaded: boolean
  /** 扩展字段：真实依赖清单，用来离线重算缺口 */
  dependencies?: string[]
  /** 原版 `package_names`：预设引用的 VAR 包名（不含 `.var`，用于「被预设需要」反查） */
  package_names?: string[]
}

// ── CollectionDatabase v4（合集 / 分组 / 标注） ───────────────────────
export interface CollectionRow {
  id: string
  name: string
  parentId: string
  type: string
  source: string
  exclusive: boolean
  createdAt: number
  updatedAt: number
  sortOrder: number
  belongGroupId: string
  /** 合集描述（原版 `description`，非索引字段） */
  description?: string
  /** 自定义缩略图（原版 `customThumbnail`，非索引字段；存文件名或 data URL） */
  customThumbnail?: string | null
}

export interface CollectionGroupRow {
  id: string
  name: string
  source: string
  createdAt: number
}

export interface CollectionItemRow {
  id: string
  collectionId: string
  varFilename: string
}

export interface DynamicRuleRow {
  id: string
  collectionId: string
  /** 规则 JSON（原版同名字段，非索引；缺省表示动态合集但无规则） */
  ruleJson?: string
}

export interface VarAnnotationRow {
  filename: string
  rating: number
  updatedAt: number
  /** 标注标签（原版 `varAnnotationTable` 的非索引字段） */
  tags?: string[]
  /** 用户备注（原版标注弹窗「描述」，非索引字段，最多 500 字） */
  description?: string
}

export interface TagDefinitionRow {
  id: string
  name: string
  createdAt: number
  /** 标签色（原版标签排行用；非索引字段） */
  color?: string
}

/**
 * 库类定义。
 *
 * 全量懒实例化：Dexie 打开库是异步的（`db.open()` 由首次查询触发），
 * 因此这里不在模块加载期连接，避免渲染层启动阶段多出 5 次 IDB 打开。
 */
export class CommonDatabase extends Dexie {
  declare gameDirectoryTable: Table<GameDirectoryRow, string>
  declare commonFolderTable: Table<CommonFolderRow, string>

  constructor() {
    super('CommonDatabase')
    this.version(1).stores({
      gameDirectoryTable: 'id,name,gamePath,vamPath,addonPath,isValid,isTransfer,isNTFS',
      commonFolderTable: 'id,name,path,game_id,created_at'
    })
  }
}

export class PackageDatabase extends Dexie {
  declare addonLibraryTable: Table<AddonLibraryRow, string>
  declare basePackageTable: Table<BasePackageRow, number>
  declare packagePathTable: Table<PackagePathRow, string>
  declare packageDependencyTable: Table<PackageDependencyRow, string>

  constructor() {
    super('PackageDatabase')
    this.version(1).stores({
      addonLibraryTable: 'id,name,path,isValid,gameId',
      basePackageTable:
        'filename,author,packageName,version,category,dependenciesCount,filesize,parsingStatus,metaCreateTime,[author+packageName]',
      packagePathTable: 'filepath,filename, addonId',
      packageDependencyTable: 'id, filename, dependency, [filename+dependency]'
    })
    this.version(2).stores({
      addonLibraryTable: 'id,name,path,isValid,gameId',
      basePackageTable:
        'filename,author,packageName,version,category,categoryList,dependenciesCount,filesize,parsingStatus,metaCreateTime,[author+packageName]',
      packagePathTable: 'filepath,filename, addonId',
      packageDependencyTable: 'id, filename, dependency, [filename+dependency]'
    })
    this.version(3).stores({
      basePackageTable: null,
      packageDependencyTable: null
    })
    this.version(4).stores({
      addonLibraryTable: 'id,name,path,isValid,gameId',
      basePackageTable:
        '++id,fileHash,filename,author,packageName,version,category,categoryList,dependenciesCount,filesize,parsingStatus,metaCreateTime,thumbnailPath,[author+packageName]',
      packagePathTable: 'filepath,filename,fileHash,addonId',
      packageDependencyTable:
        'id,fileHash,filename,dependency,[filename+dependency],[fileHash+dependency]'
    })
    this.version(5).stores({
      addonLibraryTable: 'id,name,path,isValid,gameId',
      basePackageTable:
        '++id,fileHash,filename,author,packageName,version,category,categoryList,dependenciesCount,filesize,parsingStatus,metaCreateTime,thumbnailPath,[author+packageName]',
      packagePathTable: 'filepath,filename,fileHash,addonId',
      packageDependencyTable:
        'id,fileHash,filename,dependency,[filename+dependency],[fileHash+dependency]'
    })
  }
}

export class DemandDatabase extends Dexie {
  declare demandPlanTable: Table<DemandPlanRow, string>
  declare demandGroupTable: Table<DemandGroupRow, string>
  declare demandUsingPlanTable: Table<DemandUsingPlanRow, string>

  constructor() {
    super('DemandDatabase')
    this.version(3).stores({
      demandPlanTable: 'id,name,createdAt,type,belongGroupId',
      demandGroupTable: 'id,name,createdAt',
      demandUsingPlanTable: 'id,planId,belongGameId,createdAt,[planId+belongGameId]'
    })
    this.version(4).stores({
      demandPlanTable: 'id,name,createdAt,type,belongGroupId',
      demandGroupTable: 'id,name,createdAt',
      demandUsingPlanTable: 'id,planId,belongGameId,createdAt,[planId+belongGameId]'
    })
  }
}

export class PresetDatabase extends Dexie {
  declare basePresetTable: Table<BasePresetRow, string>

  constructor() {
    super('PresetDatabase')
    this.version(1).stores({
      basePresetTable: 'filepath,filename,gameId,type,ext,packages_count,created_at'
    })
    this.version(2).stores({
      basePresetTable: 'filepath,filename,gameId,type,ext,packages_count,created_at,modified_at'
    })
    this.version(3).stores({
      basePresetTable:
        'filepath,filename,gameId,type,ext,packages_count,created_at,modified_at,dependencies_loaded'
    })
  }
}

export class CollectionDatabase extends Dexie {
  declare collectionTable: Table<CollectionRow, string>
  declare collectionGroupTable: Table<CollectionGroupRow, string>
  declare collectionItemTable: Table<CollectionItemRow, string>
  declare dynamicRuleTable: Table<DynamicRuleRow, string>
  declare varAnnotationTable: Table<VarAnnotationRow, string>
  declare tagDefinitionTable: Table<TagDefinitionRow, string>

  constructor() {
    super('CollectionDatabase')
    this.version(1).stores({
      collectionTable: 'id,name,parentId,type,source,exclusive,createdAt,updatedAt,sortOrder',
      collectionItemTable: 'id,collectionId,varFilename,[collectionId+varFilename]',
      dynamicRuleTable: 'id,collectionId',
      varAnnotationTable: 'filename,rating,updatedAt',
      tagDefinitionTable: 'id,name,createdAt'
    })
    this.version(2).stores({
      collectionTable:
        'id,name,parentId,type,source,exclusive,createdAt,updatedAt,sortOrder,belongGroupId',
      collectionGroupTable: 'id,name,createdAt',
      collectionItemTable: 'id,collectionId,varFilename,[collectionId+varFilename]',
      dynamicRuleTable: 'id,collectionId',
      varAnnotationTable: 'filename,rating,updatedAt',
      tagDefinitionTable: 'id,name,createdAt'
    })
    this.version(3).stores({
      collectionTable:
        'id,name,parentId,type,source,exclusive,createdAt,updatedAt,sortOrder,belongGroupId',
      collectionGroupTable: 'id,name,source,createdAt',
      collectionItemTable: 'id,collectionId,varFilename,[collectionId+varFilename]',
      dynamicRuleTable: 'id,collectionId',
      varAnnotationTable: 'filename,rating,updatedAt',
      tagDefinitionTable: 'id,name,createdAt'
    })
    this.version(4).stores({
      collectionTable:
        'id,name,parentId,type,source,exclusive,createdAt,updatedAt,sortOrder,belongGroupId',
      collectionGroupTable: 'id,name,source,createdAt',
      collectionItemTable: 'id,collectionId,varFilename,[collectionId+varFilename]',
      dynamicRuleTable: 'id,collectionId',
      varAnnotationTable: 'filename,rating,updatedAt',
      tagDefinitionTable: 'id,name,createdAt'
    })
  }
}

let common: CommonDatabase | null = null
let packages: PackageDatabase | null = null
let demand: DemandDatabase | null = null
let presets: PresetDatabase | null = null
let collections: CollectionDatabase | null = null

export function getCommonDatabase(): CommonDatabase {
  common ??= new CommonDatabase()
  return common
}

export function getPackageDatabase(): PackageDatabase {
  packages ??= new PackageDatabase()
  return packages
}

export function getDemandDatabase(): DemandDatabase {
  demand ??= new DemandDatabase()
  return demand
}

export function getPresetDatabase(): PresetDatabase {
  presets ??= new PresetDatabase()
  return presets
}

export function getCollectionDatabase(): CollectionDatabase {
  collections ??= new CollectionDatabase()
  return collections
}

/**
 * 断开全部实例（测试与「清空本地数据」用）。
 * 生产环境只在设置页显式清理时调用。
 */
export async function closeAllDatabases(): Promise<void> {
  for (const db of [common, packages, demand, presets, collections]) db?.close()
  common = packages = demand = presets = collections = null
}
