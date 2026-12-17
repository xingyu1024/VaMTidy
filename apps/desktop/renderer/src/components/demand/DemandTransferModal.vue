<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NModal, NSpin, useMessage } from 'naive-ui'
import AppIcon from '../common/AppIcon.vue'
import { api } from '../../api'
import { joinRoot } from '../../utils/path'
import { validateTransfer } from '../../utils/demand'

/**
 * 「转移文件」弹窗（原版 `TransferModal`，实测 592×483）。
 *
 * 按需启动要求 `AddonPackages` 里只有本仓管理的三个链接目录（`link-packages` /
 * `link-folders` / `depend`），其余资源必须先挪走，避免 VaM 把整库都加载进来。
 * 弹窗只做**检查**：读目录 → 判断是否腾空 → 判断用户指出的原目录是否存在。
 */

const props = defineProps<{ show: boolean; root: string }>()
const emit = defineEmits<{
  'update:show': [value: boolean]
  /** 检查通过：库内资源已转移，调用方负责重新同步索引 */
  transferred: [sourcePath: string]
}>()

const { t } = useI18n()
const message = useMessage()

const MANAGED_DIRS = ['link-packages', 'link-folders', 'depend']
const sourcePath = ref('')
const checking = ref(false)
const transferred = ref(false)

const addonDir = computed(() => (props.root ? joinRoot(props.root, 'AddonPackages') : ''))

watch(
  () => props.show,
  (show) => {
    if (!show) return
    sourcePath.value = ''
    transferred.value = false
  }
)

async function openAddonFolder(): Promise<void> {
  if (!addonDir.value) return
  await api.path.openFolder(addonDir.value).catch(() => undefined)
}

async function pickSource(): Promise<void> {
  const picked = await api.path.selectFolder()
  if (typeof picked === 'string' && picked) sourcePath.value = picked
}

async function check(): Promise<void> {
  if (!addonDir.value) return
  checking.value = true
  try {
    const entries = (await api.fs.readDir(addonDir.value)) as {
      name: string
      isDirectory: boolean
    }[]
    const sourceExists =
      sourcePath.value.trim().length > 0
        ? Boolean(await api.fs.exists(sourcePath.value).catch(() => false))
        : false
    const result = validateTransfer({
      addonEntries: entries,
      managedDirs: MANAGED_DIRS,
      sourcePath: sourcePath.value,
      sourceExists
    })
    if (!result.ok) {
      message.warning(
        result.reason === 'notEmpty'
          ? t('pages.demand.transfer.notEmpty')
          : t('pages.demand.transfer.noSource')
      )
      return
    }
    transferred.value = true
    message.success(t('pages.demand.transfer.success'))
    emit('transferred', sourcePath.value)
    emit('update:show', false)
  } catch (error) {
    message.error(
      t('pages.demand.transfer.failed', {
        reason: error instanceof Error ? error.message : String(error)
      })
    )
  } finally {
    checking.value = false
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
    :title="t('pages.demand.transfer.title')"
    style="width: 592px"
    @update:show="emit('update:show', $event)"
  >
    <NSpin :show="checking">
      <div class="transfer">
        <p class="transfer__intro">{{ t('pages.demand.transfer.intro') }}</p>
        <p class="transfer__status">
          {{
            transferred
              ? t('pages.demand.transfer.statusDone')
              : t('pages.demand.transfer.statusEmpty')
          }}
        </p>
        <p class="transfer__step">{{ t('pages.demand.transfer.step1Title') }}</p>
        <NButton size="small" @click="openAddonFolder">
          <template #icon
            ><NIcon :size="16"><AppIcon name="folderOpen" /></NIcon
          ></template>
          {{ t('pages.demand.transfer.openAddonFolder') }}
        </NButton>
        <p class="transfer__note">{{ t('pages.demand.transfer.step1Note') }}</p>
        <p class="transfer__step">{{ t('pages.demand.transfer.step2Title') }}</p>
        <div class="transfer__row">
          <NButton size="small" @click="pickSource">
            {{ t('pages.demand.transfer.pickPath') }}
          </NButton>
          <span class="transfer__path" :title="sourcePath">
            {{ sourcePath || t('pages.demand.transfer.noPath') }}
          </span>
        </div>
        <p class="transfer__step">{{ t('pages.demand.transfer.step3Title') }}</p>
        <NButton size="small" :loading="checking" @click="check">
          {{ t('pages.demand.transfer.check') }}
        </NButton>
      </div>
    </NSpin>
    <template #footer>
      <div class="transfer__footer">
        <NButton size="small" @click="close">{{ t('common.cancel') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.transfer {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  font-size: var(--vt-font-size-base);
}

.transfer p {
  margin: 0;
}

.transfer__intro {
  color: var(--vt-text-primary);
}

.transfer__status {
  color: var(--vt-warning);
}

.transfer__step {
  font-weight: 500;
  line-height: 1.55;
}

.transfer__note {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.transfer__row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.transfer__path {
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.transfer__footer {
  display: flex;
  justify-content: flex-end;
}
</style>
