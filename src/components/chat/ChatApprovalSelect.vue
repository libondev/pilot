<script setup lang="ts">
import { computed } from 'vue'
import ITablerShieldHalf from '~icons/tabler/shield-half'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'

/**
 * When a tool call asks before it runs, next to the model because it belongs to the same decision:
 * how much this conversation may do on its own. One setting for the whole app — the main process
 * reads it per call, so a change applies from the next call of a run that is already going.
 */

type ApprovalMode = 'partial' | 'allow' | 'ask'

const modes: readonly ApprovalMode[] = ['partial', 'allow', 'ask']

const { t } = useI18n()

// The list explains each mode: the trigger only has room for its name
const options = computed(() =>
  modes.map((mode) => ({
    label: t(`chat.approvalMode.modes.${mode}.label`),
    value: mode,
    description: t(`chat.approvalMode.modes.${mode}.description`),
  })),
)

const change = (value: unknown) => {
  if (modes.includes(value as ApprovalMode)) {
    void setSetting('toolApprovalMode', value as ApprovalMode)
  }
}
</script>

<template>
  <PSelect
    variant="ghost"
    :suffix-icon="false"
    position="top-start"
    class="chat-approval-select"
    :model-value="appSettings.toolApprovalMode"
    :options="options"
    :fill-trigger-width="false"
    :placeholder="t('chat.approvalMode.label')"
    @update:model-value="change"
  >
    <template #prefix>
      <ITablerShieldLock class="size-3.5" />
    </template>
  </PSelect>
</template>

<style>
.chat-approval-select > .pxd-button {
  border-end-start-radius: var(--radius-lg);
}
</style>
