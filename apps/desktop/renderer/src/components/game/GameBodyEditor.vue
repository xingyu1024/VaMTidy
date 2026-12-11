<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NForm, NFormItem, NInput, NModal, NSpace, useMessage } from 'naive-ui'
import type { GameDirectoryRow } from '../../db/schema'
import { saveGameBody, type GameBodySaveError } from '../../utils/game-body'
import { api } from '../../api'

/**
 * 「添加 / 编辑游戏本体」弹窗（原版 `GameBodyEditor` / `GameManage` 内同一组件）。
 *
 * 1.2.2 实测（CDP，1200×800 / 浅色）：
 * - n-modal card 600 宽，标题 18/500；header 19px 24px 20px、content 0 24px 20px、
 *   footer 0 24px 20px；footer 是 `n-space reverse`：主按钮在右。
 * - 表单 top-labelled：游戏命名（maxlength 15 + 字数 0 / 15，clearable、自动聚焦）、
 *   VaM.exe 路径（secondary「选择路径」+ 右侧路径文本，未选时为空）。
 * - 校验顺序：名称 → 路径 → 同目录判重；失败只弹 message，不关闭弹窗。
 * - 标题与确认文案由调用方给：游戏本体页是「添加游戏本体 / 编辑游戏本体」，
 *   开始页管理弹窗是「添加信息 / 编辑信息」；确认文案「确认添加 / 保存修改」。
 */

const props = defineProps<{
  show: boolean
  /** 正在编辑的行；`null` 表示新增。 */
  row: GameDirectoryRow | null
  /** 判重用的现有行。 */
  rows: readonly GameDirectoryRow[]
  title: string
  confirmText: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  saved: []
}>()

const { t } = useI18n()
const message = useMessage()

const name = ref('')
const exePath = ref('')
const saving = ref(false)

watch(
  () => props.show,
  (show) => {
    if (!show) return
    name.value = props.row?.name ?? ''
    exePath.value = props.row?.vamPath ?? ''
  }
)

const messages: Record<Exclude<GameBodySaveError['kind'], 'failed'>, string> = {
  name: 'pages.start.manageGame.nameRequired',
  path: 'pages.start.manageGame.pathRequired',
  duplicate: 'pages.start.manageGame.duplicate'
}

async function pickPath(): Promise<void> {
  const picked = (await api.path.selectFile()) as string | null
  if (typeof picked === 'string' && picked) exePath.value = picked
}

async function submit(): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    const error = await saveGameBody({
      row: props.row ?? undefined,
      name: name.value,
      exePath: exePath.value,
      rows: props.rows
    })
    if (error) {
      if (error.kind === 'failed') message.error(error.message)
      else message.warning(t(messages[error.kind]))
      return
    }
    emit('saved')
    emit('update:show', false)
  } finally {
    saving.value = false
  }
}

function close(): void {
  emit('update:show', false)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    bordered
    class="game-body-editor"
    style="width: min(600px, calc(100vw - 48px))"
    :closable="false"
    :title="title"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top">
      <NFormItem :label="t('pages.start.manageGame.name')">
        <NInput
          v-model:value="name"
          maxlength="15"
          show-count
          clearable
          autofocus
          :placeholder="t('pages.start.manageGame.namePlaceholder')"
        />
      </NFormItem>
      <NFormItem :label="t('pages.start.manageGame.exePath')">
        <NButton secondary class="game-body-editor__pick" @click="pickPath">
          {{ t('pages.start.manageGame.selectPath') }}
        </NButton>
        <span class="game-body-editor__path" :title="exePath">{{ exePath }}</span>
      </NFormItem>
    </NForm>
    <template #footer>
      <NSpace reverse>
        <NButton type="primary" :loading="saving" @click="submit">{{ confirmText }}</NButton>
        <NButton secondary @click="close">{{ t('common.cancel') }}</NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.game-body-editor__pick {
  margin-right: 12px;
}

/* 原版路径文本：14px、次要色、未选路径时为空（不显示占位文案） */
.game-body-editor__path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版两处弹窗的 n-card 都带 1px 边框（`n-card--bordered`） */
.game-body-editor {
  border: 1px solid var(--vt-divider);
}
</style>
