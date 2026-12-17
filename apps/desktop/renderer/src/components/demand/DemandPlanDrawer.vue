<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NDrawer,
  NDrawerContent,
  NIcon,
  NInput,
  NModal,
  NSelect,
  NSwitch,
  useDialog,
  useMessage
} from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import DownloadListModal from '../common/DownloadListModal.vue'
import PresetSelectModal from '../preset/PresetSelectModal.vue'
import DemandVarPickerModal from './DemandVarPickerModal.vue'
import { api } from '../../api'
import {
  loadCollections,
  queryPackages,
  resolveDemandPlanPaths,
  resolvePresetVarNames,
  upsertDemandPlan,
  type CollectionView,
  type DemandPlanView,
  type DemandRule
} from '../../db/repositories'
import { formatCreatedAt } from '../../utils/demand'

/**
 * 方案详情抽屉（原版 `plan-detail-*` 右侧 592 宽抽屉）。
 *
 * 实测结构：标题「方案详情」18/500；正文 24/32 内距 —— 方案名 24px、
 * 时间行（`YYYY-MM-DD HH:mm:ss` + 「创建」）+ 重命名/删除；说明文；
 * 四个区块：VAR包（可折叠卡，含依赖子卡与「自动带上依赖」开关）、预设、
 * 文件夹、合集。后三个是 56 高灰底行（图标 22 圆角 6 实色 + 标题 + 提示 + 添加按钮）。
 */

const props = defineProps<{
  show: boolean
  plan: DemandPlanView | null
  root: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  changed: []
  deleted: [id: string]
}>()

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()

const plan = computed(() => props.plan)
const varSectionOpen = ref(['vars'])
const varNames = ref<string[]>([])
const presetPaths = ref<string[]>([])
const presetVarNames = ref<string[]>([])
const folderPaths = ref<string[]>([])
const collectionIds = ref<string[]>([])
const rules = ref<DemandRule[]>([])
const varWithDeps = ref(false)
const presetWithDeps = ref(false)
const collectionWithDeps = ref(false)
const varDeps = ref<string[]>([])
const presetDeps = ref<string[]>([])
const collectionDeps = ref<string[]>([])
const collections = ref<CollectionView[]>([])
const saving = ref(false)

const showVars = ref(false)
const showPresets = ref(false)
const showFolders = ref(false)
const showCollections = ref(false)
const showRules = ref(false)
const showRename = ref(false)
const renameValue = ref('')
const showDepsDownload = ref(false)
const depTargets = ref<string[]>([])
const installedSet = ref<Set<string>>(new Set())

const varCount = computed(() => varNames.value.length)
const depsCount = computed(
  () => varDeps.value.length + presetDeps.value.length + collectionDeps.value.length
)

const collectionOptions = computed(() =>
  collections.value.map((item) => ({
    label: `${item.name}（${item.items.length}）`,
    value: item.id
  }))
)
const rulesDraft = ref<DemandRule[]>([])
const ruleType = ref<'name' | 'path'>('name')
const ruleValue = ref('')

watch(
  () => [props.show, props.plan?.id],
  ([show]) => {
    if (!show || !props.plan) return
    const row = props.plan
    varNames.value = [...(row.varNames ?? [])]
    presetPaths.value = [...(row.presetPaths ?? [])]
    presetVarNames.value = [...(row.presetVarNames ?? [])]
    folderPaths.value = [...(row.folderPaths ?? [])]
    collectionIds.value = [...(row.collectionIds ?? [])]
    rules.value = [...(row.rules ?? [])]
    varWithDeps.value = row.varDependencyEnabled === true
    presetWithDeps.value = row.presetDependencyEnabled === true
    collectionWithDeps.value = row.collectionDependencyEnabled === true
    varDeps.value = [...(row.varDependencyNames ?? [])]
    presetDeps.value = [...(row.presetDependencyNames ?? [])]
    collectionDeps.value = [...(row.collectionDependencyNames ?? [])]
    void loadCollectionList()
    void refreshDependencies()
  },
  { immediate: true }
)

async function loadCollectionList(): Promise<void> {
  try {
    collections.value = (await loadCollections()).collections
  } catch {
    collections.value = []
  }
}

/** 空数组字段不写入 IndexedDB，保持方案行干净。 */
function stripEmptyPlanFields(next: DemandPlanView): DemandPlanView {
  if ((next.varNames?.length ?? 0) === 0) delete next.varNames
  if ((next.presetPaths?.length ?? 0) === 0) delete next.presetPaths
  if ((next.presetVarNames?.length ?? 0) === 0) delete next.presetVarNames
  if ((next.folderPaths?.length ?? 0) === 0) delete next.folderPaths
  if ((next.collectionIds?.length ?? 0) === 0) delete next.collectionIds
  if ((next.rules?.length ?? 0) === 0) delete next.rules
  if ((next.varDependencyNames?.length ?? 0) === 0) delete next.varDependencyNames
  if ((next.presetDependencyNames?.length ?? 0) === 0) delete next.presetDependencyNames
  if ((next.collectionDependencyNames?.length ?? 0) === 0) delete next.collectionDependencyNames
  return next
}

function buildCurrentPlan(patch: Partial<DemandPlanView> = {}): DemandPlanView | null {
  if (!props.plan) return null
  return stripEmptyPlanFields({
    ...props.plan,
    ...patch,
    varNames: [...varNames.value],
    presetPaths: [...presetPaths.value],
    presetVarNames: [...presetVarNames.value],
    folderPaths: [...folderPaths.value],
    collectionIds: [...collectionIds.value],
    rules: [...rules.value],
    varDependencyEnabled: varWithDeps.value,
    presetDependencyEnabled: presetWithDeps.value,
    collectionDependencyEnabled: collectionWithDeps.value,
    varDependencyNames: [...varDeps.value],
    presetDependencyNames: [...presetDeps.value],
    collectionDependencyNames: [...collectionDeps.value]
  })
}

function applyResolvedDependencies(next: DemandPlanView): void {
  varDeps.value = [...(next.varDependencyNames ?? [])]
  presetDeps.value = [...(next.presetDependencyNames ?? [])]
  collectionDeps.value = [...(next.collectionDependencyNames ?? [])]
}

/** 按当前成员与开关重算依赖名，并写回方案（抽屉依赖计数/列表据此显示）。 */
async function resolveDependencies(plan: DemandPlanView): Promise<DemandPlanView> {
  if (!props.root) return plan
  try {
    const resolved = await resolveDemandPlanPaths(props.root, plan)
    presetVarNames.value = [...resolved.presetVarNames]
    return stripEmptyPlanFields({
      ...plan,
      presetVarNames: resolved.presetVarNames,
      varDependencyNames: resolved.varDependencyNames,
      presetDependencyNames: resolved.presetDependencyNames,
      collectionDependencyNames: resolved.collectionDependencyNames
    })
  } catch {
    return plan
  }
}

async function refreshDependencies(): Promise<void> {
  const current = buildCurrentPlan()
  if (!current || !props.root) return
  const next = await resolveDependencies(current)
  if (!props.plan || props.plan.id !== current.id) return
  applyResolvedDependencies(next)
}

/** 把抽屉里的编辑写回方案（原版每个动作都立即落库）。 */
async function persist(patch: Partial<DemandPlanView> = {}): Promise<void> {
  const current = buildCurrentPlan(patch)
  if (!current) return
  saving.value = true
  try {
    const next = await resolveDependencies(current)
    applyResolvedDependencies(next)
    await upsertDemandPlan(next)
    emit('changed')
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}

async function applyVars(names: string[]): Promise<void> {
  varNames.value = names
  await persist()
}

async function applyPresets(paths: string[]): Promise<void> {
  presetPaths.value = paths
  presetVarNames.value = await resolvePresetVarNames(props.root, paths).catch(() => [])
  await persist()
}

async function pickFolders(): Promise<void> {
  const picked = await api.path.selectFolders()
  if (!Array.isArray(picked) || picked.length === 0) return
  folderPaths.value = [...new Set([...folderPaths.value, ...picked])]
  await persist()
}

async function applyCollections(ids: string[]): Promise<void> {
  collectionIds.value = ids
  await persist()
}

function openRename(): void {
  renameValue.value = props.plan?.name ?? ''
  showRename.value = true
}

async function submitRename(): Promise<void> {
  const name = renameValue.value.trim()
  if (!name) {
    message.warning(t('pages.demand.editor.nameRequired'))
    return
  }
  const current = buildCurrentPlan({ name })
  if (!current) return
  await upsertDemandPlan(current)
  showRename.value = false
  message.success(t('pages.demand.editor.renamed'))
  emit('changed')
}

function askDelete(): void {
  const target = props.plan
  if (!target) return
  dialog.warning({
    title: t('pages.demand.deleteTitle'),
    content: t('pages.demand.deleteConfirm'),
    positiveText: t('pages.demand.deleteConfirmButton'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      emit('deleted', target.id)
      emit('update:show', false)
    }
  })
}

function openRules(): void {
  rulesDraft.value = [...rules.value]
  ruleType.value = 'name'
  ruleValue.value = ''
  showRules.value = true
}

function addRule(): void {
  const value = ruleValue.value.trim()
  if (!value) return
  rulesDraft.value = [...rulesDraft.value, { type: ruleType.value, value }]
  ruleValue.value = ''
}

async function pickRulePath(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked === 'string' && picked) ruleValue.value = picked
}

async function saveRules(): Promise<void> {
  rules.value = [...rulesDraft.value]
  showRules.value = false
  await persist()
  message.success(t('pages.demand.editor.rulesSaved'))
}

async function toggleVarDeps(on: boolean): Promise<void> {
  varWithDeps.value = on
  await persist()
}

async function togglePresetDeps(on: boolean): Promise<void> {
  presetWithDeps.value = on
  await persist()
}

async function toggleCollectionDeps(on: boolean): Promise<void> {
  collectionWithDeps.value = on
  await persist()
}

function removeVar(name: string): void {
  varNames.value = varNames.value.filter((item) => item !== name)
  void persist()
}

async function removePreset(path: string): Promise<void> {
  presetPaths.value = presetPaths.value.filter((item) => item !== path)
  presetVarNames.value = await resolvePresetVarNames(props.root, presetPaths.value).catch(() => [])
  await persist()
}

function removeFolder(path: string): void {
  folderPaths.value = folderPaths.value.filter((item) => item !== path)
  void persist()
}

function removeCollection(id: string): void {
  collectionIds.value = collectionIds.value.filter((item) => item !== id)
  void persist()
}

function close(): void {
  emit('update:show', false)
}

/** 详情页「补充依赖」：把缺失依赖交给下载清单（原版同一条链路）。 */
async function fillDependencies(): Promise<void> {
  const deps = [...new Set([...varDeps.value, ...presetDeps.value, ...collectionDeps.value])]
  if (deps.length === 0) {
    message.info(t('pages.demand.drawer.autoWithDepsHint'))
    return
  }
  depTargets.value = deps
  try {
    const rows = await queryPackages(props.root, { requiredBy: false, sorted: false })
    installedSet.value = new Set(rows.map((row) => row.fileName.replace(/\.var$/i, '')))
  } catch {
    installedSet.value = new Set()
  }
  showDepsDownload.value = true
}

/** 原版抽屉动作：把方案资源名列表复制到剪贴板。 */
async function copyResourceList(): Promise<void> {
  const names = [
    ...varNames.value,
    ...presetPaths.value.map((path) => path.split(/[\\/]/).pop() ?? path),
    ...folderPaths.value,
    ...collectionIds.value.map(
      (id) => collections.value.find((collection) => collection.id === id)?.name ?? id
    )
  ]
  if (names.length === 0) {
    message.info(t('pages.demand.drawer.copyListEmpty'))
    return
  }
  try {
    await navigator.clipboard.writeText(names.join('\n'))
    message.success(t('pages.demand.drawer.copyListDone'))
  } catch {
    message.error(t('pages.demand.drawer.copyListFailed'))
  }
}
</script>

<template>
  <NDrawer :show="show" :width="592" placement="right" @update:show="emit('update:show', $event)">
    <NDrawerContent :title="t('pages.demand.drawer.title')" closable @close="close">
      <div v-if="plan" class="plan-detail">
        <div class="plan-detail__head">
          <h2 class="plan-detail__name">{{ plan.name }}</h2>
          <div class="plan-detail__meta">
            <span class="plan-detail__time">
              {{ formatCreatedAt(plan.createdAt) }}
              {{ t('pages.demand.drawer.createdSuffix') }}
            </span>
            <NButton size="small" @click="openRename">
              <template #icon
                ><NIcon :size="18"><AppIcon name="edit" /></NIcon
              ></template>
              {{ t('pages.demand.drawer.rename') }}
            </NButton>
            <NButton size="small" type="error" @click="askDelete">
              <template #icon
                ><NIcon :size="18"><AppIcon name="trash" /></NIcon
              ></template>
              {{ t('pages.demand.drawer.delete') }}
            </NButton>
            <NButton size="small" @click="copyResourceList">
              <template #icon
                ><NIcon :size="18"><AppIcon name="copy" /></NIcon
              ></template>
              {{ t('pages.demand.drawer.copyList') }}
            </NButton>
          </div>
        </div>
        <p class="plan-detail__intro">{{ t('pages.demand.drawer.intro') }}</p>

        <div class="plan-detail__sections">
          <!-- VAR 包：可折叠卡 -->
          <NCard class="plan-detail__card" :bordered="true">
            <NCollapse v-model:expanded-names="varSectionOpen">
              <NCollapseItem name="vars">
                <template #header>
                  <div class="plan-detail__section-title">
                    <span class="plan-detail__icon plan-detail__icon--var">
                      <NIcon :size="14"><AppIcon name="cube" /></NIcon>
                    </span>
                    <span>{{ t('pages.demand.drawer.varSection') }}</span>
                    <span class="plan-detail__count">（{{ varCount }}）</span>
                  </div>
                </template>
                <template #header-extra>
                  <NButton size="small" @click.stop="openRules">
                    {{ t('pages.demand.drawer.configRules') }}
                  </NButton>
                  <NButton size="small" type="primary" @click.stop="showVars = true">
                    {{ t('pages.demand.drawer.addVars') }}
                  </NButton>
                </template>
                <div class="plan-detail__var-body">
                  <p v-if="varCount === 0" class="plan-detail__hint">
                    {{ t('pages.demand.drawer.none') }}
                  </p>
                  <div v-else class="plan-detail__var-list">
                    <div v-for="name in varNames" :key="name" class="plan-detail__var-row">
                      <span class="plan-detail__var-name" :title="name">{{ name }}</span>
                      <NButton size="tiny" quaternary @click="removeVar(name)">
                        {{ t('pages.demand.remove') }}
                      </NButton>
                    </div>
                  </div>
                  <NCard class="plan-detail__deps" :bordered="true">
                    <div class="plan-detail__deps-head">
                      <span>{{ t('pages.demand.drawer.depsCount', { n: depsCount }) }}</span>
                      <NButton size="small" @click="fillDependencies">
                        <template #icon
                          ><NIcon :size="16"><AppIcon name="download" /></NIcon
                        ></template>
                        {{ t('pages.demand.drawer.fillDeps') }}
                      </NButton>
                      <span class="plan-detail__switch-label">
                        {{ t('pages.demand.drawer.autoWithDeps') }}
                      </span>
                      <NSwitch :value="varWithDeps" size="small" @update:value="toggleVarDeps" />
                    </div>
                    <p v-if="depsCount === 0" class="plan-detail__hint">
                      {{ t('pages.demand.drawer.autoWithDepsHint') }}
                    </p>
                    <div v-else class="plan-detail__deps-list">
                      <span
                        v-for="dep in [...varDeps, ...presetDeps, ...collectionDeps]"
                        :key="dep"
                      >
                        {{ dep }}
                      </span>
                    </div>
                  </NCard>
                  <div v-if="rules.length > 0" class="plan-detail__rules">
                    <span class="plan-detail__switch-label">
                      {{ t('pages.demand.drawer.ruleCount', { n: rules.length }) }}
                    </span>
                    <span
                      v-for="rule in rules"
                      :key="`${rule.type}:${rule.value}`"
                      class="plan-detail__rule"
                    >
                      {{ rule.value }}
                    </span>
                  </div>
                </div>
              </NCollapseItem>
            </NCollapse>
          </NCard>

          <!-- 预设 -->
          <div class="plan-detail__row">
            <span class="plan-detail__icon plan-detail__icon--preset">
              <NIcon :size="14"><AppIcon name="preset" /></NIcon>
            </span>
            <span class="plan-detail__row-title">{{ t('pages.demand.drawer.presetSection') }}</span>
            <span class="plan-detail__row-hint">
              {{
                presetPaths.length === 0
                  ? t('pages.demand.drawer.none')
                  : t('pages.demand.drawer.presetCount', { n: presetPaths.length })
              }}
            </span>
            <div class="plan-detail__row-actions">
              <NButton
                v-if="presetPaths.length > 0"
                size="small"
                quaternary
                @click="applyPresets([])"
              >
                {{ t('pages.demand.remove') }}
              </NButton>
              <NButton size="small" type="primary" @click="showPresets = true">
                {{ t('pages.demand.drawer.addPreset') }}
              </NButton>
            </div>
          </div>
          <NCollapse v-if="presetPaths.length > 0" :default-expanded-names="['p']">
            <NCollapseItem name="p" :title="t('pages.demand.drawer.presetSection')">
              <div class="plan-detail__list">
                <div v-for="path in presetPaths" :key="path" class="plan-detail__list-row">
                  <span :title="path">{{ path }}</span>
                  <NButton size="tiny" quaternary @click="removePreset(path)">
                    {{ t('pages.demand.remove') }}
                  </NButton>
                </div>
                <div class="plan-detail__switch-row">
                  <span>{{ t('pages.demand.drawer.autoWithDeps') }}</span>
                  <NSwitch :value="presetWithDeps" size="small" @update:value="togglePresetDeps" />
                </div>
              </div>
            </NCollapseItem>
          </NCollapse>

          <!-- 文件夹 -->
          <div class="plan-detail__row">
            <span class="plan-detail__icon plan-detail__icon--folder">
              <NIcon :size="14"><AppIcon name="folder" /></NIcon>
            </span>
            <span class="plan-detail__row-title">{{ t('pages.demand.drawer.folderSection') }}</span>
            <span class="plan-detail__row-hint">
              {{
                folderPaths.length === 0
                  ? t('pages.demand.drawer.none')
                  : t('pages.demand.drawer.folderCount', { n: folderPaths.length })
              }}
            </span>
            <div class="plan-detail__row-actions">
              <NButton size="small" type="primary" @click="pickFolders">
                {{ t('pages.demand.drawer.addFolder') }}
              </NButton>
            </div>
          </div>
          <div v-if="folderPaths.length > 0" class="plan-detail__list">
            <div v-for="path in folderPaths" :key="path" class="plan-detail__list-row">
              <span :title="path">{{ path }}</span>
              <NButton size="tiny" quaternary @click="removeFolder(path)">
                {{ t('pages.demand.remove') }}
              </NButton>
            </div>
          </div>

          <!-- 合集 -->
          <div class="plan-detail__row">
            <span class="plan-detail__icon plan-detail__icon--collection">
              <NIcon :size="14"><AppIcon name="collection" /></NIcon>
            </span>
            <span class="plan-detail__row-title">
              {{ t('pages.demand.drawer.collectionSection') }}
            </span>
            <span class="plan-detail__row-hint">
              {{
                collectionIds.length === 0
                  ? t('pages.demand.drawer.none')
                  : t('pages.demand.drawer.collectionCount', { n: collectionIds.length })
              }}
            </span>
            <div class="plan-detail__row-actions">
              <NButton size="small" type="primary" @click="showCollections = true">
                {{ t('pages.demand.drawer.addCollection') }}
              </NButton>
            </div>
          </div>
          <div v-if="collectionIds.length > 0" class="plan-detail__list">
            <div v-for="id in collectionIds" :key="id" class="plan-detail__list-row">
              <span>{{ collections.find((item) => item.id === id)?.name ?? id }}</span>
              <NButton size="tiny" quaternary @click="removeCollection(id)">
                {{ t('pages.demand.remove') }}
              </NButton>
            </div>
            <div class="plan-detail__switch-row">
              <span>{{ t('pages.demand.drawer.autoWithDeps') }}</span>
              <NSwitch
                :value="collectionWithDeps"
                size="small"
                @update:value="toggleCollectionDeps"
              />
            </div>
          </div>
        </div>
      </div>

      <template #footer>
        <span v-if="saving" class="plan-detail__saving">{{ t('common.loading') }}</span>
      </template>
    </NDrawerContent>
  </NDrawer>

  <div class="plan-detail__overlays">
    <DemandVarPickerModal
      v-model:show="showVars"
      :root="root"
      :initial="varNames"
      @confirm="applyVars"
    />
    <PresetSelectModal v-model:show="showPresets" @confirm="applyPresets" />

    <NModal
      v-model:show="showCollections"
      preset="card"
      :title="t('pages.demand.editor.collectionTitle')"
      style="width: 520px"
    >
      <NSelect
        :value="collectionIds"
        multiple
        :options="collectionOptions"
        :placeholder="t('pages.demand.editor.collectionTitle')"
        @update:value="applyCollections"
      />
      <template #footer>
        <div class="plan-detail__modal-footer">
          <NButton size="small" @click="showCollections = false">{{ t('common.close') }}</NButton>
        </div>
      </template>
    </NModal>

    <NModal
      v-model:show="showFolders"
      preset="card"
      :title="t('pages.demand.editor.folderTitle')"
      style="width: 592px"
    >
      <p>{{ t('pages.demand.editor.folderHint') }}</p>
      <NButton size="small" @click="pickFolders">{{ t('pages.demand.editor.addFolder') }}</NButton>
      <div v-for="path in folderPaths" :key="path" class="plan-detail__list-row">{{ path }}</div>
      <template #footer>
        <div class="plan-detail__modal-footer">
          <NButton size="small" @click="showFolders = false">{{ t('common.close') }}</NButton>
        </div>
      </template>
    </NModal>

    <!-- 配置规则（原版 `PlanRulesModal`）：规则类型说明 + 规则列表 + 添加 -->
    <NModal
      v-model:show="showRules"
      preset="card"
      :title="t('pages.demand.editor.rulesTitle')"
      style="width: 520px"
    >
      <div class="plan-detail__rules-modal">
        <p class="plan-detail__rules-intro">{{ t('pages.demand.editor.rulesIntroTitle') }}</p>
        <p>{{ t('pages.demand.editor.rulesNameRule') }}</p>
        <p>{{ t('pages.demand.editor.rulesPathRule') }}</p>
        <p class="plan-detail__hint">{{ t('pages.demand.editor.rulesPathHint') }}</p>
        <p class="plan-detail__hint">{{ t('pages.demand.editor.rulesHint') }}</p>
        <div v-if="rulesDraft.length > 0" class="plan-detail__list">
          <div
            v-for="(rule, index) in rulesDraft"
            :key="`${index}-${rule.value}`"
            class="plan-detail__list-row"
          >
            <span
              >{{
                rule.type === 'path'
                  ? t('pages.demand.editor.rulePath')
                  : t('pages.demand.editor.ruleName')
              }}: {{ rule.value }}</span
            >
            <NButton
              size="tiny"
              quaternary
              @click="rulesDraft = rulesDraft.filter((_, i) => i !== index)"
            >
              {{ t('pages.demand.remove') }}
            </NButton>
          </div>
        </div>
        <p v-else class="plan-detail__hint">{{ t('pages.demand.editor.noRules') }}</p>
        <div class="plan-detail__rule-form">
          <NSelect
            v-model:value="ruleType"
            class="plan-detail__rule-type"
            :options="[
              { label: t('pages.demand.editor.ruleName'), value: 'name' },
              { label: t('pages.demand.editor.rulePath'), value: 'path' }
            ]"
          />
          <NInput
            v-model:value="ruleValue"
            :placeholder="
              ruleType === 'path'
                ? t('pages.demand.editor.ruleValuePath')
                : t('pages.demand.editor.ruleValueName')
            "
          />
          <NButton v-if="ruleType === 'path'" size="small" @click="pickRulePath">
            {{ t('pages.demand.editor.ruleValuePath') }}
          </NButton>
          <NButton size="small" type="primary" @click="addRule">
            {{ t('pages.demand.editor.addRule') }}
          </NButton>
        </div>
      </div>
      <template #footer>
        <div class="plan-detail__modal-footer">
          <NButton size="small" @click="showRules = false">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" @click="saveRules">
            {{ t('pages.demand.editor.saveConfig') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <DownloadListModal
      v-model:show="showDepsDownload"
      :dependencies="depTargets"
      :installed="installedSet"
    />

    <NModal
      v-model:show="showRename"
      preset="card"
      :title="t('pages.demand.editor.renameTitle')"
      style="width: 500px"
    >
      <NInput
        v-model:value="renameValue"
        :maxlength="30"
        show-count
        :placeholder="t('pages.demand.editor.renamePlaceholder')"
      />
      <template #footer>
        <div class="plan-detail__modal-footer">
          <NButton size="small" @click="showRename = false">{{ t('common.cancel') }}</NButton>
          <NButton size="small" type="primary" @click="submitRename">
            {{ t('pages.demand.editor.confirmRename') }}
          </NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.plan-detail__overlays {
  display: contents;
}

.plan-detail {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.plan-detail__head {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.plan-detail__name {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
  line-height: 1.6;
}

.plan-detail__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
}

.plan-detail__time {
  flex: 1;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.plan-detail__intro {
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
}

.plan-detail__sections {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.plan-detail__card {
  background: var(--vt-bg-card);
}

.plan-detail__section-title {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.plan-detail__icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  color: #fff;
  border-radius: 6px;
}

.plan-detail__icon--var {
  background: #3662ec;
}

.plan-detail__icon--preset {
  background: #7c3aed;
}

.plan-detail__icon--folder {
  background: #ea7c26;
}

.plan-detail__icon--collection {
  background: #10b981;
}

.plan-detail__count {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.plan-detail__var-body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.plan-detail__var-list,
.plan-detail__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.plan-detail__var-row,
.plan-detail__list-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
  padding: 2px 4px;
  font-size: var(--vt-font-size-base);
  border-radius: var(--vt-radius-sm);
}

.plan-detail__var-row:hover,
.plan-detail__list-row:hover {
  background: var(--vt-bg-hover);
}

.plan-detail__var-name,
.plan-detail__list-row span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-detail__deps {
  background: var(--vt-bg-elevated);
}

.plan-detail__deps-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.plan-detail__switch-label {
  margin-left: auto;
  font-size: var(--vt-font-size-base);
}

.plan-detail__switch-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: 4px 4px 0;
  font-size: var(--vt-font-size-base);
}

.plan-detail__deps-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: var(--vt-space-1);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.plan-detail__rules {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: var(--vt-font-size-sm);
}

.plan-detail__rule {
  padding: 1px 8px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.plan-detail__row {
  display: flex;
  gap: 10px;
  align-items: center;
  min-height: 56px;
  padding: 0 14px;
  background: color-mix(in srgb, var(--vt-text-primary) 6%, transparent);
  border-radius: 6px;
}

.plan-detail__row-title {
  font-size: var(--vt-font-size-base);
}

.plan-detail__row-hint {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.plan-detail__row-actions {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-left: auto;
}

.plan-detail__hint {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.plan-detail__rules-modal {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  font-size: var(--vt-font-size-base);
}

.plan-detail__rules-modal p {
  margin: 0;
}

.plan-detail__rules-intro {
  font-weight: 500;
}

.plan-detail__rule-form {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.plan-detail__rule-type {
  width: 130px;
}

.plan-detail__modal-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

.plan-detail__saving {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
