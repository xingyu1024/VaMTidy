import { getCollectionDatabase, type DynamicRuleRow } from '../db/schema'
import { saveCollections, type CollectionGroupView, type CollectionView } from '../db/repositories'

/**
 * 首启种子（与 1.2.2 首启写入 `CollectionDatabase` 的行同形，2026-12-02 实测 IDB）：
 * 分组「系统内置」（source=system）与「示例合集」（source=user）；系统内置含
 * S/A 级精选（dynamic，评分 ≥7）、最近发布（dynamic，30 天内新增）、收藏夹（manual）；
 * 示例合集含常用外观 / 待体验 / 常用场景。合集页与「加入合集」选择器共用这一份，
 * 避免两套种子互相覆盖。id 用固定串便于幂等。
 */
export const SEED_SYS_GROUP = 'seed-sys'
export const SEED_DEMO_GROUP = 'seed-demo'
export const SEED_SA = 'seed-sa'
export const SEED_RECENT = 'seed-recent'
export const SEED_FAV = 'seed-fav'

/** 原版 `dynamicRuleTable` 两条 ruleJson 原文。 */
export const SEED_DYNAMIC_RULES: DynamicRuleRow[] = [
  {
    id: 'seed-rule-sa',
    collectionId: SEED_SA,
    ruleJson: '{"operator":"AND","conditions":[{"field":"rating","op":"gte","value":7}]}'
  },
  {
    id: 'seed-rule-recent',
    collectionId: SEED_RECENT,
    ruleJson:
      '{"operator":"AND","conditions":[{"field":"metaCreatedWithin","op":"within","value":{"amount":30,"unit":"day"}}]}'
  }
]

type Translate = (key: string) => string

export function buildCollectionSeed(t: Translate): {
  groups: CollectionGroupView[]
  collections: CollectionView[]
} {
  const now = Date.now()
  const mk = (
    id: string,
    name: string,
    desc: string,
    type: 'manual' | 'dynamic',
    groupId: string
  ): CollectionView => ({
    id,
    name,
    description: desc,
    type,
    groupId,
    items: [],
    updatedAt: now,
    createdAt: now,
    customThumbnail: null
  })
  return {
    groups: [
      { id: SEED_SYS_GROUP, name: t('pages.collection.sysGroup'), builtin: true },
      { id: SEED_DEMO_GROUP, name: t('pages.collection.demoGroup'), builtin: false }
    ],
    collections: [
      mk(
        SEED_SA,
        t('pages.collection.saName'),
        t('pages.collection.saDesc'),
        'dynamic',
        SEED_SYS_GROUP
      ),
      mk(
        SEED_RECENT,
        t('pages.collection.recentName'),
        t('pages.collection.recentDesc'),
        'dynamic',
        SEED_SYS_GROUP
      ),
      mk(
        SEED_FAV,
        t('pages.collection.builtinFav'),
        t('pages.collection.favDesc'),
        'manual',
        SEED_SYS_GROUP
      ),
      mk(
        'seed-appearance',
        t('pages.collection.demoAppearance'),
        t('pages.collection.demoAppearanceDesc'),
        'manual',
        SEED_DEMO_GROUP
      ),
      mk(
        'seed-todo',
        t('pages.collection.demoTodo'),
        t('pages.collection.demoTodoDesc'),
        'manual',
        SEED_DEMO_GROUP
      ),
      mk(
        'seed-scene',
        t('pages.collection.demoScene'),
        t('pages.collection.demoSceneDesc'),
        'manual',
        SEED_DEMO_GROUP
      )
    ]
  }
}

/** 库里没有任何分组时写入首启种子（含动态规则）；返回是否写入。`t` 由调用方传入。 */
export async function seedCollectionsIfEmpty(t: Translate): Promise<boolean> {
  const db = getCollectionDatabase()
  if ((await db.collectionGroupTable.count()) > 0) return false
  const seed = buildCollectionSeed(t)
  await saveCollections(seed.groups, seed.collections)
  await db.dynamicRuleTable.bulkPut(SEED_DYNAMIC_RULES)
  return true
}
