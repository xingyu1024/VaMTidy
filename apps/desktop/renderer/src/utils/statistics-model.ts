import { VAR_CATEGORY_COLORS, VAR_CATEGORY_ORDER, type VarCategory } from '@vamtidy/vam-formats'

/**
 * 数据统计页的纯计算层（对齐 1.2.2 `MemberStatistics` 四个标签）。
 *
 * 原版在 `index-DEu1EM7a.js` 里用 `useStatisticsData()` 读 5 个 Dexie 库，
 * 再调 `computeResourceAnalysis` / `computeAnnotationAnalysis` /
 * `computeTrendInsight`。这里只保留同一套口径，**不碰 DOM、不碰 Dexie**，
 * 页面只负责渲染，算法可单测。
 *
 * 刻意差异：
 * - 原版评分是 1–10 分制（S/A/B/C/D 由 `ratingToTier` 划档）；本仓按 1–5 星
 *   存储，换算成 10 分制（×2）后落同一套档位与色值。
 * - 原版 `metaCreateTime` 是 zip 内 meta.json 条目时间；本仓同步已按同口径写库。
 */

const MB = 1024 * 1024
const GB = 1024 * MB

// ── 输入（与 DB 行结构兼容） ───────────────────────────────────────

export interface StatsPackageRow {
  filename: string
  author: string
  packageName: string
  version: string
  category: string
  filesize: number
  parsingStatus: string
  metaCreateTime: number
  fileHash?: string | null
}

export interface StatsPathRow {
  filepath: string
  filename: string
  fileHash?: string | null
  addonId: string
}

export interface StatsAddonLibraryRow {
  id: string
  name: string
  path: string
}

export interface StatsDependencyRow {
  filename: string
  dependency: string
}

export interface StatsPresetRow {
  filename: string
  created_at?: number
}

export interface StatsCollectionRow {
  id: string
  name: string
  type?: string
  createdAt?: number
  items: readonly string[]
}

export interface StatsAnnotationRow {
  filename: string
  rating: number
  updatedAt: number
  tags?: string[]
}

export interface StatsTagRow {
  id: string
  name: string
  color?: string
}

export interface StatisticsSourceInput {
  packages: readonly StatsPackageRow[]
  pathRows: readonly StatsPathRow[]
  addonLibraries: readonly StatsAddonLibraryRow[]
  dependencies: readonly StatsDependencyRow[]
  presets: readonly StatsPresetRow[]
  collections: readonly StatsCollectionRow[]
  ratings: readonly StatsAnnotationRow[]
  tags: readonly StatsTagRow[]
}

// ── 通用 ──────────────────────────────────────────────────────────

export function safePercent(part: number, total: number): number {
  if (!total) return 0
  return Math.round((part / total) * 1e4) / 100
}

export const SIZE_BUCKET_DEFS = [
  { label: '<1MB', min: 0, max: 1 * MB },
  { label: '1-10MB', min: 1 * MB, max: 10 * MB },
  { label: '10-50MB', min: 10 * MB, max: 50 * MB },
  { label: '50-100MB', min: 50 * MB, max: 100 * MB },
  { label: '100-500MB', min: 100 * MB, max: 500 * MB },
  { label: '500MB-1GB', min: 500 * MB, max: 1 * GB },
  { label: '>1GB', min: 1 * GB, max: Number.POSITIVE_INFINITY }
] as const

export function sizeBucketIndex(size: number | null | undefined): number {
  const value = size ?? 0
  for (let index = 0; index < SIZE_BUCKET_DEFS.length; index++) {
    const { min, max } = SIZE_BUCKET_DEFS[index]
    if (value >= min && value < max) return index
  }
  return SIZE_BUCKET_DEFS.length - 1
}

function normalizeCategory(value: string | undefined | null): VarCategory {
  return VAR_CATEGORY_ORDER.includes(value as VarCategory) ? (value as VarCategory) : 'other'
}

// ── 总览 ──────────────────────────────────────────────────────────

export interface ErrorBreakdownItem {
  status: string
  count: number
  percentage: number
  fixable: boolean
}

export interface ParseErrorStats {
  scannedCount: number
  errorCount: number
  errorRate: number
  errorDiskSize: number
  breakdown: ErrorBreakdownItem[]
}

export interface OverviewStats {
  totalPackages: number
  totalFileSize: number
  totalCollections: number
  totalPresets: number
  ratedCount: number
  parseErrorStats: ParseErrorStats
  categoryDistribution: { name: VarCategory; count: number; percentage: number }[]
}

/** 原版 `HealthGauge` 的五种解析状态；本仓同步只会写 `Failed`，其余保留兼容。 */
const ERROR_STATUS_META: Record<string, { fixable: boolean }> = {
  Corrupted: { fixable: false },
  ErrorName: { fixable: true },
  NoMeta: { fixable: false },
  MetaJsonInvalid: { fixable: false },
  Unparsed: { fixable: true },
  Failed: { fixable: false }
}

function computeParseErrorStats(packages: readonly StatsPackageRow[]): ParseErrorStats {
  const scannedCount = packages.length
  const failed = packages.filter((row) => row.parsingStatus !== 'Normal')
  const errorCount = failed.length
  const errorDiskSize = failed.reduce((sum, row) => sum + (row.filesize ?? 0), 0)
  const counts = new Map<string, number>()
  for (const row of failed) {
    counts.set(row.parsingStatus, (counts.get(row.parsingStatus) ?? 0) + 1)
  }
  const breakdown = [...counts.entries()]
    .map(([status, count]) => ({
      status,
      count,
      percentage: safePercent(count, errorCount),
      fixable: ERROR_STATUS_META[status]?.fixable ?? false
    }))
    .sort((a, b) => b.count - a.count)
  return {
    scannedCount,
    errorCount,
    errorRate: safePercent(errorCount, scannedCount),
    errorDiskSize,
    breakdown
  }
}

function computeCategoryDistribution(
  packages: readonly StatsPackageRow[]
): OverviewStats['categoryDistribution'] {
  const counts = new Map<VarCategory, number>()
  for (const row of packages) {
    const category = normalizeCategory(row.category)
    counts.set(category, (counts.get(category) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count, percentage: safePercent(count, packages.length) }))
    .sort((a, b) => b.count - a.count)
}

function computeOverview(source: StatisticsSourceInput): OverviewStats {
  const { packages } = source
  const totalFileSize = packages.reduce((sum, row) => sum + (row.filesize ?? 0), 0)
  const totalPackages = source.pathRows.length > 0 ? source.pathRows.length : packages.length
  // `loadVarRatings()` 已过滤脏值；这里再保险一次，避免手改库把 0 / 99 算进「已评分」。
  const ratedCount = source.ratings.filter((row) => row.rating >= 1 && row.rating <= 5).length
  return {
    totalPackages,
    totalFileSize,
    totalCollections: source.collections.length,
    totalPresets: source.presets.length,
    ratedCount,
    parseErrorStats: computeParseErrorStats(packages),
    categoryDistribution: computeCategoryDistribution(packages)
  }
}

// ── 存储空间分布（按资源库目录树） ────────────────────────────────

const TREE_PALETTE = [
  '#18a058',
  '#2080f0',
  '#f0a020',
  '#d03050',
  '#8a2be2',
  '#08979c',
  '#e59837',
  '#7c61d9',
  '#6366f1',
  '#059669'
]

export interface DirectoryNode {
  key: string
  name: string
  path: string
  fileCount: number
  totalSize: number
  percentage: number
  color: string
  isOrphan?: boolean
  children?: DirectoryNode[]
}

interface RawTreeNode {
  count: number
  size: number
  children: Map<string, RawTreeNode>
}

function addRawNode(node: RawTreeNode, parts: readonly string[], size: number): void {
  node.count += 1
  node.size += size
  if (parts.length > 1) {
    const head = parts[0]
    let child = node.children.get(head)
    if (!child) {
      child = { count: 0, size: 0, children: new Map() }
      node.children.set(head, child)
    }
    addRawNode(child, parts.slice(1), size)
  }
}

function rawToNodes(
  node: RawTreeNode,
  parentKey: string,
  parentPath: string,
  color: string,
  total: number
): DirectoryNode[] {
  const out: DirectoryNode[] = []
  for (const [name, child] of node.children) {
    const key = `${parentKey}/${name}`
    const path = parentPath ? `${parentPath}\\${name}` : name
    const children = rawToNodes(child, key, path, color, total)
    out.push({
      key,
      name,
      path,
      fileCount: child.count,
      totalSize: child.size,
      percentage: total > 0 ? child.size / total : 0,
      color,
      ...(children.length > 0 ? { children } : {})
    })
  }
  return out.sort((a, b) => b.totalSize - a.totalSize)
}

/**
 * 原版 `DirectorySizeTree`：按 `addonLibraryTable` 逐库建树。
 *
 * 原版用 `packagePathTable.fileHash → basePackageTable.filesize` 求大小；
 * 本仓同步不写 hash（列表不需要），因此再加一层 `filename` 兜底。
 */
export function buildDirectoryTree(source: StatisticsSourceInput): DirectoryNode[] {
  const sizesByHash = new Map<string, number>()
  const sizesByName = new Map<string, number>()
  for (const row of source.packages) {
    if (row.fileHash) sizesByHash.set(row.fileHash, row.filesize ?? 0)
    sizesByName.set(row.filename, row.filesize ?? 0)
  }

  const rowsByLibrary = new Map<string, StatsPathRow[]>()
  const orphanRows: StatsPathRow[] = []
  for (const row of source.pathRows) {
    if (!row.addonId) {
      orphanRows.push(row)
      continue
    }
    const list = rowsByLibrary.get(row.addonId) ?? []
    list.push(row)
    rowsByLibrary.set(row.addonId, list)
  }

  let totalSize = 0
  const libraries: { lib: StatsAddonLibraryRow; index: number; root: RawTreeNode }[] = []
  source.addonLibraries.forEach((lib, index) => {
    const root: RawTreeNode = { count: 0, size: 0, children: new Map() }
    const base = lib.path.endsWith('\\') || lib.path.endsWith('/') ? lib.path : `${lib.path}\\`
    const baseLower = base.toLowerCase()
    for (const row of rowsByLibrary.get(lib.id) ?? []) {
      const size = row.fileHash ? (sizesByHash.get(row.fileHash) ?? 0) : 0
      const effectiveSize = size || (sizesByName.get(row.filename) ?? 0)
      const relative = row.filepath.toLowerCase().startsWith(baseLower)
        ? row.filepath.slice(base.length)
        : (row.filepath.split(/[\\/]/).pop() ?? row.filepath)
      addRawNode(root, relative.split(/[\\/]/).filter(Boolean), effectiveSize)
    }
    totalSize += root.size
    libraries.push({ lib, index, root })
  })

  let orphanSize = 0
  for (const row of orphanRows) {
    orphanSize += row.fileHash ? (sizesByHash.get(row.fileHash) ?? 0) : 0
    if (!row.fileHash) orphanSize += sizesByName.get(row.filename) ?? 0
  }
  totalSize += orphanSize

  const nodes: DirectoryNode[] = []
  for (const { lib, index, root } of libraries) {
    const color = TREE_PALETTE[index % TREE_PALETTE.length]
    const name = lib.name || lib.path.split(/[\\/]/).filter(Boolean).pop() || lib.path
    const children = rawToNodes(root, lib.id, lib.path, color, totalSize)
    nodes.push({
      key: lib.id,
      name,
      path: lib.path,
      fileCount: root.count,
      totalSize: root.size,
      percentage: totalSize > 0 ? root.size / totalSize : 0,
      color,
      ...(children.length > 0 ? { children } : {})
    })
  }
  if (orphanRows.length > 0) {
    nodes.push({
      key: '__orphan__',
      name: '',
      path: '',
      fileCount: orphanRows.length,
      totalSize: orphanSize,
      percentage: totalSize > 0 ? orphanSize / totalSize : 0,
      color: '#999',
      isOrphan: true
    })
  }
  return nodes.sort((a, b) => b.totalSize - a.totalSize)
}

export interface DirectoryRow extends Omit<DirectoryNode, 'children'> {
  depth: number
}

/** 表格展示：原版默认展开全部行，所以这里直接拍平成带缩进的列表。 */
export function flattenDirectoryTree(nodes: readonly DirectoryNode[]): DirectoryRow[] {
  const out: DirectoryRow[] = []
  const walk = (list: readonly DirectoryNode[], depth: number): void => {
    for (const node of list) {
      const { children, ...rest } = node
      out.push({ ...rest, depth })
      if (children) walk(children, depth + 1)
    }
  }
  walk(nodes, 0)
  return out
}

// ── 资源分析 ──────────────────────────────────────────────────────

export interface ResourceStats {
  authorRanking: { author: string; count: number; percentage: number }[]
  sizeDistribution: { label: string; count: number; percentage: number }[]
  versionAnalysis: {
    authorPackage: string
    versionCount: number
    latestVersion: number
    totalSize: number
  }[]
  dependencyRanking: { dependency: string; count: number }[]
}

function computeAuthorRanking(packages: readonly StatsPackageRow[]) {
  const counts = new Map<string, number>()
  for (const row of packages) {
    const author = row.author?.trim() || 'Unknown'
    counts.set(author, (counts.get(author) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([author, count]) => ({ author, count, percentage: safePercent(count, packages.length) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)
}

function computeSizeDistribution(packages: readonly StatsPackageRow[]) {
  const buckets = SIZE_BUCKET_DEFS.map((def) => ({
    label: def.label,
    count: 0,
    percentage: 0
  }))
  for (const row of packages) {
    buckets[sizeBucketIndex(row.filesize)].count += 1
  }
  for (const bucket of buckets) bucket.percentage = safePercent(bucket.count, packages.length)
  return buckets
}

function computeVersionAnalysis(packages: readonly StatsPackageRow[]) {
  const groups = new Map<string, { versions: number[]; totalSize: number }>()
  for (const row of packages) {
    const key = `${row.author}.${row.packageName}`
    let group = groups.get(key)
    if (!group) {
      group = { versions: [], totalSize: 0 }
      groups.set(key, group)
    }
    const version = Number(row.version)
    group.versions.push(Number.isFinite(version) ? version : 0)
    group.totalSize += row.filesize ?? 0
  }
  return [...groups.entries()]
    .filter(([, group]) => new Set(group.versions).size > 1)
    .map(([authorPackage, group]) => ({
      authorPackage,
      versionCount: new Set(group.versions).size,
      latestVersion: Math.max(...group.versions),
      totalSize: group.totalSize
    }))
    .sort((a, b) => b.versionCount - a.versionCount)
    .slice(0, 20)
}

function dependencyBaseName(value: string): string {
  const parts = value
    .replace(/\.var$/i, '')
    .split('.')
    .filter(Boolean)
  if (parts.length >= 3) return parts.slice(0, -1).join('.')
  return value.replace(/\.var$/i, '')
}

function computeDependencyRanking(
  source: StatisticsSourceInput
): ResourceStats['dependencyRanking'] {
  const consumers = new Map<string, Set<string>>()
  for (const row of source.dependencies) {
    const name = dependencyBaseName(row.dependency)
    if (!name) continue
    let set = consumers.get(name)
    if (!set) {
      set = new Set()
      consumers.set(name, set)
    }
    set.add(row.filename)
  }
  return [...consumers.entries()]
    .map(([dependency, set]) => ({ dependency, count: set.size }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)
}

function computeResources(source: StatisticsSourceInput): ResourceStats {
  return {
    authorRanking: computeAuthorRanking(source.packages),
    sizeDistribution: computeSizeDistribution(source.packages),
    versionAnalysis: computeVersionAnalysis(source.packages),
    dependencyRanking: computeDependencyRanking(source)
  }
}

// ── 评分标注 ──────────────────────────────────────────────────────

export const UNRATED_COLOR = '#8a8a8a'
export const TIER_ORDER = ['S', 'A', 'B', 'C', 'D'] as const
export type RatingTier = (typeof TIER_ORDER)[number]

export const TIER_COLORS: Record<RatingTier, { color: string; textColor: string }> = {
  S: { color: '#7C3AED', textColor: '#FFFFFF' },
  A: { color: '#1D4ED8', textColor: '#FFFFFF' },
  B: { color: '#059669', textColor: '#FFFFFF' },
  C: { color: '#F59E0B', textColor: '#FFFFFF' },
  D: { color: '#DC2626', textColor: '#FFFFFF' }
}

/** 1.2.2 `ratingToTier`：10 分制 ≤2 D / ≤4 C / ≤6 B / ≤8 A / 其余 S。 */
export function ratingToTier(rating: number): RatingTier {
  const normalized = rating > 5 ? Math.min(10, Math.round(rating)) : Math.round(rating) * 2
  if (normalized <= 2) return 'D'
  if (normalized <= 4) return 'C'
  if (normalized <= 6) return 'B'
  if (normalized <= 8) return 'A'
  return 'S'
}

export interface RatingDistributionItem {
  tier: RatingTier | 'unrated'
  label: string
  count: number
  percentage: number
  color: string
  textColor: string
}

export interface CollectionCoverage {
  coveredCount: number
  totalCount: number
  coverageRate: number
  manualCount: number
  dynamicCount: number
  avgItemsPerCollection: number
}

export interface AnnotationStats {
  ratingDistribution: RatingDistributionItem[]
  totalRated: number
  totalUnrated: number
  tagRanking: { id: string; name: string; color: string; count: number; percentage: number }[]
  collectionCoverage: CollectionCoverage
  collectionRanking: {
    id: string
    name: string
    type: 'manual' | 'dynamic'
    count: number
    percentage: number
  }[]
}

function validRating(value: number): boolean {
  return Number.isFinite(value) && value >= 1 && value <= 10
}

function computeAnnotations(source: StatisticsSourceInput): AnnotationStats {
  const packages = source.packages
  const ratings = source.ratings.filter((row) => validRating(row.rating))
  const ratedCount = ratings.length
  const tierCounts: Record<RatingTier, number> = { S: 0, A: 0, B: 0, C: 0, D: 0 }
  for (const row of ratings) tierCounts[ratingToTier(row.rating)] += 1
  const totalUnrated = Math.max(0, packages.length - ratedCount)
  const ratingDistribution: RatingDistributionItem[] = [
    ...TIER_ORDER.map((tier) => ({
      tier,
      label: tier,
      count: tierCounts[tier],
      percentage: safePercent(tierCounts[tier], packages.length),
      color: TIER_COLORS[tier].color,
      textColor: TIER_COLORS[tier].textColor
    })),
    {
      tier: 'unrated' as const,
      label: 'unrated',
      count: totalUnrated,
      percentage: safePercent(totalUnrated, packages.length),
      color: UNRATED_COLOR,
      textColor: '#FFFFFF'
    }
  ]

  const tagDefs = new Map(source.tags.map((tag) => [tag.id, tag]))
  const tagCounts = new Map<string, number>()
  for (const row of ratings) {
    for (const tagId of row.tags ?? []) {
      tagCounts.set(tagId, (tagCounts.get(tagId) ?? 0) + 1)
    }
  }
  const tagRanking = [...tagCounts.entries()]
    .map(([id, count]) => ({
      id,
      name: tagDefs.get(id)?.name ?? id,
      color: tagDefs.get(id)?.color ?? '#8a8a8a',
      count,
      percentage: safePercent(count, packages.length)
    }))
    .sort((a, b) => b.count - a.count)

  const covered = new Set<string>()
  let itemTotal = 0
  let manualCount = 0
  let dynamicCount = 0
  for (const collection of source.collections) {
    if (collection.type === 'dynamic') dynamicCount += 1
    else manualCount += 1
    itemTotal += collection.items.length
    for (const filename of collection.items) covered.add(filename)
  }
  const collectionCoverage: CollectionCoverage = {
    coveredCount: covered.size,
    totalCount: packages.length,
    coverageRate: safePercent(covered.size, packages.length),
    manualCount,
    dynamicCount,
    avgItemsPerCollection: source.collections.length
      ? Math.round((itemTotal / source.collections.length) * 100) / 100
      : 0
  }

  const collectionRanking = source.collections
    .map((collection) => ({
      id: collection.id,
      name: collection.name,
      type: collection.type === 'dynamic' ? ('dynamic' as const) : ('manual' as const),
      count: collection.items.length,
      percentage: safePercent(collection.items.length, packages.length)
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)

  return {
    ratingDistribution,
    totalRated: ratedCount,
    totalUnrated,
    tagRanking,
    collectionCoverage,
    collectionRanking
  }
}

// ── 趋势洞察 ──────────────────────────────────────────────────────

export interface GrowthTrendPoint {
  month: string
  newCount: number
  cumulative: number
}

export type TimelineType = 'package' | 'collection' | 'annotation' | 'preset'

export interface TimelineEvent {
  type: TimelineType
  title: string
  time: number
  /** 补充分类：合集 manual/dynamic、标注星级 */
  meta?: string
  rating?: number
  batchCount?: number
  batchTitles?: string[]
}

export interface TrendStats {
  growthTrend: GrowthTrendPoint[]
  recentTimeline: TimelineEvent[]
}

function parseTimestamp(value: number | undefined | null): number | null {
  if (!value) return null
  const time = typeof value === 'number' ? value : new Date(value).getTime()
  return Number.isFinite(time) && time > 0 ? time : null
}

function monthKey(time: number): string {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function computeGrowthTrend(packages: readonly StatsPackageRow[]): GrowthTrendPoint[] {
  const counts = new Map<string, number>()
  for (const row of packages) {
    const time = parseTimestamp(row.metaCreateTime)
    if (time === null) continue
    const month = monthKey(time)
    counts.set(month, (counts.get(month) ?? 0) + 1)
  }
  let cumulative = 0
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, newCount]) => {
      cumulative += newCount
      return { month, newCount, cumulative }
    })
}

function collapseGroup(group: TimelineEvent[]): TimelineEvent {
  if (group.length === 1) return group[0]
  const first = group[0]
  return {
    type: first.type,
    title: first.title,
    time: first.time,
    batchCount: group.length,
    batchTitles: group.slice(0, 3).map((event) => event.title)
  }
}

/** 原版 `aggregateEvents`：同类型且相邻事件间隔 ≤60s 合并为「批量操作」。 */
function aggregateEvents(events: TimelineEvent[], windowMs = 60_000): TimelineEvent[] {
  if (events.length === 0) return events
  const out: TimelineEvent[] = []
  let group: TimelineEvent[] = [events[0]]
  for (let index = 1; index < events.length; index++) {
    const event = events[index]
    const first = group[0]
    if (event.type === first.type && first.time - event.time <= windowMs) {
      group.push(event)
    } else {
      out.push(collapseGroup(group))
      group = [event]
    }
  }
  out.push(collapseGroup(group))
  return out
}

function computeRecentTimeline(source: StatisticsSourceInput): TimelineEvent[] {
  const events: TimelineEvent[] = []
  for (const row of source.packages) {
    const time = parseTimestamp(row.metaCreateTime)
    if (time === null) continue
    events.push({ type: 'package', title: row.filename, time })
  }
  for (const collection of source.collections) {
    const time = parseTimestamp(collection.createdAt)
    if (time === null) continue
    events.push({
      type: 'collection',
      title: collection.name,
      time,
      meta: collection.type === 'dynamic' ? 'dynamic' : 'manual'
    })
  }
  for (const rating of source.ratings) {
    const time = parseTimestamp(rating.updatedAt)
    if (time === null) continue
    events.push({
      type: 'annotation',
      title: rating.filename,
      time,
      rating: rating.rating
    })
  }
  for (const preset of source.presets) {
    const time = parseTimestamp(preset.created_at)
    if (time === null) continue
    events.push({ type: 'preset', title: preset.filename, time })
  }
  events.sort((a, b) => b.time - a.time)
  return aggregateEvents(events).slice(0, 30)
}

function computeTrends(source: StatisticsSourceInput): TrendStats {
  return {
    growthTrend: computeGrowthTrend(source.packages),
    recentTimeline: computeRecentTimeline(source)
  }
}

// ── 聚合入口 ──────────────────────────────────────────────────────

export interface StatisticsModel {
  overview: OverviewStats
  directories: DirectoryRow[]
  resources: ResourceStats
  annotations: AnnotationStats
  trends: TrendStats
}

export function computeStatistics(source: StatisticsSourceInput): StatisticsModel {
  return {
    overview: computeOverview(source),
    directories: flattenDirectoryTree(buildDirectoryTree(source)),
    resources: computeResources(source),
    annotations: computeAnnotations(source),
    trends: computeTrends(source)
  }
}

export function emptyStatisticsModel(): StatisticsModel {
  return computeStatistics({
    packages: [],
    pathRows: [],
    addonLibraries: [],
    dependencies: [],
    presets: [],
    collections: [],
    ratings: [],
    tags: []
  })
}

export function categoryColor(category: VarCategory): string {
  return VAR_CATEGORY_COLORS[category]
}
