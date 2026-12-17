import type { CollectionView, DemandPlanView, DemandRule } from '../db/repositories'
import { isRecord, tryParseJson } from '@vamtidy/contracts'

/**
 * 方案 / 合集的备份格式。
 *
 * 为什么放在渲染层而不是主进程：这两类数据在 **IndexedDB**（与 1.2.2 同库同表），
 * 只有渲染层能读。主进程那侧的 `backup.demand.save|open` 走的是 electron-store
 * 时代的设计，接不上。所以序列化/解析在这里，落盘复用既有的
 * `path.saveTextFile` / `path.selectFile`——**不需要新增 IPC 通道**。
 *
 * 与常用文件夹备份（`services/start/common-folders.ts`）保持同一套习惯：
 * 带 `version` + `kind`，导入时校验、不认识的版本直接拒绝而不是猜。
 */

export const BACKUP_VERSION = 1

export type BackupKind = 'collections' | 'demand'

export interface CollectionBackup {
  version: typeof BACKUP_VERSION
  kind: 'collections'
  exportedAt: number
  groups: { id: string; name: string; builtin: boolean }[]
  collections: {
    id: string
    name: string
    groupId: string
    items: string[]
    updatedAt: number
    description?: string
    type?: 'manual' | 'dynamic'
    customThumbnail?: string | null
    createdAt?: number
    exclusive?: boolean
  }[]
}

export interface DemandBackup {
  version: typeof BACKUP_VERSION
  kind: 'demand'
  exportedAt: number
  groups: { id: string; name: string }[]
  plans: {
    id: string
    name: string
    groupId: string
    createdAt: number
    type?: string
    /** 方案包含的 VAR 文件名（1.2.2 `includeVarNames`）；老备份缺省为空 */
    varNames?: string[]
    presetPaths?: string[]
    presetVarNames?: string[]
    folderPaths?: string[]
    collectionIds?: string[]
    rules?: DemandRule[]
    varDependencyEnabled?: boolean
    presetDependencyEnabled?: boolean
    collectionDependencyEnabled?: boolean
    varDependencyNames?: string[]
    presetDependencyNames?: string[]
    collectionDependencyNames?: string[]
  }[]
}

export function serializeCollectionBackup(
  groups: CollectionBackup['groups'],
  collections: CollectionView[]
): string {
  const backup: CollectionBackup = {
    version: BACKUP_VERSION,
    kind: 'collections',
    exportedAt: Date.now(),
    groups,
    collections: collections.map((collection) => ({
      id: collection.id,
      name: collection.name,
      groupId: collection.groupId,
      items: [...collection.items],
      updatedAt: collection.updatedAt,
      description: collection.description ?? '',
      type: collection.type === 'dynamic' ? 'dynamic' : 'manual',
      customThumbnail: collection.customThumbnail ?? null
    }))
  }
  return `${JSON.stringify(backup, null, 2)}\n`
}

export function serializeDemandBackup(
  groups: DemandBackup['groups'],
  plans: DemandBackup['plans']
): string {
  const backup: DemandBackup = {
    version: BACKUP_VERSION,
    kind: 'demand',
    exportedAt: Date.now(),
    groups: [...groups],
    plans: [...plans]
  }
  return `${JSON.stringify(backup, null, 2)}\n`
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function strArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupFormatError'
  }
}

/**
 * 解析合集备份。
 *
 * **幂等合并语义**：按 `id` 合并（同名不同 id 视为两个合集），
 * `items` 取并集。这样「导入两次」不会产生重复条目，也不会覆盖用户
 * 后来加的成员——备份是补充，不是覆盖。
 */
export function parseCollectionBackup(
  text: string,
  existing?: { groups: CollectionBackup['groups']; collections: CollectionView[] }
): { groups: CollectionBackup['groups']; collections: CollectionView[] } {
  const raw = tryParseJson(text)
  if (!isRecord(raw)) throw new BackupFormatError('不是合法的 JSON')
  if (raw.kind !== 'collections') {
    throw new BackupFormatError('不是合集备份文件')
  }
  if (num(raw.version) !== BACKUP_VERSION) {
    throw new BackupFormatError(`备份版本不受支持：${String(raw.version)}`)
  }

  const incomingGroups = Array.isArray(raw.groups)
    ? raw.groups.filter(isRecord).map((row) => ({
        id: str(row.id),
        name: str(row.name),
        builtin: row.builtin === true
      }))
    : []
  const incomingCollections = Array.isArray(raw.collections)
    ? raw.collections
        .filter(isRecord)
        .map((row) => ({
          id: str(row.id),
          name: str(row.name),
          groupId: str(row.groupId),
          items: strArray(row.items),
          updatedAt: num(row.updatedAt),
          description: str(row.description),
          type: (row.type === 'dynamic' ? 'dynamic' : 'manual') as 'manual' | 'dynamic',
          customThumbnail: typeof row.customThumbnail === 'string' ? row.customThumbnail : null
        }))
        .filter((row) => row.id !== '')
    : []

  if (!existing) return { groups: incomingGroups, collections: incomingCollections }

  const groupById = new Map(existing.groups.map((group) => [group.id, group]))
  for (const group of incomingGroups) {
    if (group.id && !groupById.has(group.id)) groupById.set(group.id, group)
  }
  const collectionById = new Map(existing.collections.map((row) => [row.id, new Set(row.items)]))
  const metaById = new Map(existing.collections.map((row) => [row.id, row]))
  for (const incoming of incomingCollections) {
    const current = collectionById.get(incoming.id)
    if (current) {
      for (const item of incoming.items) current.add(item)
    } else {
      collectionById.set(incoming.id, new Set(incoming.items))
      metaById.set(incoming.id, {
        id: incoming.id,
        name: incoming.name,
        groupId: incoming.groupId,
        items: [],
        updatedAt: incoming.updatedAt,
        description: incoming.description,
        type: incoming.type,
        customThumbnail: incoming.customThumbnail
      })
    }
  }
  return {
    groups: [...groupById.values()],
    collections: [...collectionById.entries()].map(([id, items]) => {
      const meta = metaById.get(id)!
      return { ...meta, items: [...items] }
    })
  }
}

/** 解析按需启动方案备份（同样按 id 合并，不覆盖）。 */
export function parseDemandBackup(
  text: string,
  existing?: Pick<DemandBackup, 'groups' | 'plans'>
): { groups: DemandBackup['groups']; plans: DemandBackup['plans'] } {
  const raw = tryParseJson(text)
  if (!isRecord(raw)) throw new BackupFormatError('不是合法的 JSON')
  if (raw.kind !== 'demand') {
    throw new BackupFormatError('不是方案备份文件')
  }
  if (num(raw.version) !== BACKUP_VERSION) {
    throw new BackupFormatError(`备份版本不受支持：${String(raw.version)}`)
  }

  const incomingGroups = Array.isArray(raw.groups)
    ? raw.groups
        .filter(isRecord)
        .map((row) => ({ id: str(row.id), name: str(row.name) }))
        .filter((row) => row.id !== '')
    : []
  const incomingPlans: DemandBackup['plans'] = Array.isArray(raw.plans)
    ? raw.plans
        .filter(isRecord)
        .map((row) => {
          const varNames = strArray(row.varNames)
          const presetPaths = strArray(row.presetPaths)
          const presetVarNames = strArray(row.presetVarNames)
          const folderPaths = strArray(row.folderPaths)
          const collectionIds = strArray(row.collectionIds)
          const rules: DemandRule[] = Array.isArray(row.rules)
            ? row.rules
                .filter(isRecord)
                .filter(
                  (rule) =>
                    (rule.type === 'name' || rule.type === 'path') &&
                    typeof rule.value === 'string' &&
                    rule.value.trim() !== ''
                )
                .map((rule) => ({
                  type: rule.type as DemandRule['type'],
                  value: rule.value as string
                }))
            : []
          const varDependencyNames = strArray(row.varDependencyNames)
          const presetDependencyNames = strArray(row.presetDependencyNames)
          const collectionDependencyNames = strArray(row.collectionDependencyNames)
          return {
            id: str(row.id),
            name: str(row.name),
            groupId: str(row.groupId),
            createdAt: num(row.createdAt),
            ...(typeof row.type === 'string' && row.type ? { type: row.type } : {}),
            ...(varNames.length > 0 ? { varNames } : {}),
            ...(presetPaths.length > 0 ? { presetPaths } : {}),
            ...(presetVarNames.length > 0 ? { presetVarNames } : {}),
            ...(folderPaths.length > 0 ? { folderPaths } : {}),
            ...(collectionIds.length > 0 ? { collectionIds } : {}),
            ...(rules.length > 0 ? { rules } : {}),
            ...(row.varDependencyEnabled === true ? { varDependencyEnabled: true } : {}),
            ...(row.presetDependencyEnabled === true ? { presetDependencyEnabled: true } : {}),
            ...(row.collectionDependencyEnabled === true
              ? { collectionDependencyEnabled: true }
              : {}),
            ...(varDependencyNames.length > 0 ? { varDependencyNames } : {}),
            ...(presetDependencyNames.length > 0 ? { presetDependencyNames } : {}),
            ...(collectionDependencyNames.length > 0 ? { collectionDependencyNames } : {})
          } satisfies DemandPlanView
        })
        .filter((row) => row.id !== '')
    : []

  if (!existing) return { groups: incomingGroups, plans: incomingPlans }

  const groupById = new Map(existing.groups.map((group) => [group.id, group]))
  for (const group of incomingGroups) if (!groupById.has(group.id)) groupById.set(group.id, group)
  const planById = new Map(existing.plans.map((plan) => [plan.id, plan]))
  for (const plan of incomingPlans) if (!planById.has(plan.id)) planById.set(plan.id, plan)
  return { groups: [...groupById.values()], plans: [...planById.values()] }
}
