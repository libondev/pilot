<script setup lang="ts">
import { computed, markRaw } from 'vue'
import ITablerShieldCheck from '~icons/tabler/shield-check'
import ITablerShieldHalf from '~icons/tabler/shield-half'
import ITablerShieldQuestion from '~icons/tabler/shield-question'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'

/**
 * When a tool call asks before it runs, next to the model because it belongs to the same decision:
 * how much this conversation may do on its own. One setting for the whole app — the main process
 * reads it per call, so a change applies from the next call of a run that is already going.
 */

type ApprovalMode = 'partial' | 'ask' | 'allow'

const icons = {
  partial: markRaw(ITablerShieldHalf),
  ask: markRaw(ITablerShieldQuestion),
  allow: markRaw(ITablerShieldCheck),
}

const modes = Object.keys(icons) as readonly ApprovalMode[]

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
    :data-agent-confirm="t('chat.approvalMode.confirm')"
    @update:model-value="change"
  >
    <template #prefix>
      <component :is="currentIcon" class="size-3.5" />
    </template>
  </PSelect>
</template>
