<script setup lang="ts">
import type { ApprovalMode } from '../../../shared/settings/approval-mode.js'
import { computed, markRaw } from 'vue'
import ITablerShieldCheck from '~icons/tabler/shield-check'
import ITablerShieldHalf from '~icons/tabler/shield-half'
import ITablerShieldQuestion from '~icons/tabler/shield-question'
import { approvalModes, isApprovalMode } from '../../../shared/settings/approval-mode.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'

/** One setting for the whole app: the main process reads it per call, so a change applies from the
 * next call of a run that is already going. */

const icons = {
  partial: markRaw(ITablerShieldHalf),
  ask: markRaw(ITablerShieldQuestion),
  allow: markRaw(ITablerShieldCheck),
} satisfies Record<ApprovalMode, unknown>

const modes = approvalModes

const { t } = useI18n()

const options = computed(() =>
  modes.map((mode) => ({
    label: t(`chat.approvalMode.modes.${mode}.label`),
    value: mode,
    icon: icons[mode],
    description: t(`chat.approvalMode.modes.${mode}.description`),
  })),
)

const currentIcon = computed(() => icons[appSettings.value.toolApprovalMode])

const change = (value: unknown) => {
  if (isApprovalMode(value)) {
    void setSetting('toolApprovalMode', value)
  }
}
</script>

<template>
  <PSelect
    variant="ghost"
    :suffix-icon="false"
    position="top-start"
    class="chat-approval-select w-max"
    trigger-class="text-[0.8125rem]"
    :model-value="appSettings.toolApprovalMode"
    :options="options"
    :placeholder="t('chat.approvalMode.label')"
    :data-agent-confirm="t('chat.approvalMode.confirm')"
    @update:model-value="change"
  >
    <template #prefix>
      <component :is="currentIcon" class="size-3.5" />
    </template>
  </PSelect>
</template>
