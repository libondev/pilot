<script setup lang="ts">
import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import type { SubagentStatus } from '../../../shared/chat/subagent-status.js'
import { computed } from 'vue'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import { subagentStatusOf } from '../../../shared/chat/subagent-status.js'

const props = defineProps<{ items: readonly ChatSubagentSummary[]; selectedId: string }>()

const emit = defineEmits<{ select: [id: string]; stop: [id: string] }>()

const { t } = useI18n()

const statusClass = {
  running: 'text-green-900',
  waiting: 'text-amber-900',
  error: 'text-red-900',
  interrupted: 'text-amber-900',
  done: 'text-foreground-secondary',
} as const satisfies Record<SubagentStatus, string>

const selected = computed(() => props.items.find((item) => item.id === props.selectedId))

const onPick = (value: unknown) => {
  if (typeof value === 'string' && value !== props.selectedId) {
    emit('select', value)
  }
}
</script>

<template>
  <div class="flex shrink-0 items-center gap-1 border-b p-1">
    <div class="min-w-0 flex-1">
      <PToggleButtonGroup
        :model-value="selectedId"
        :multiple="false"
        size="xs"
        variant="ghost"
        gap="1"
        class="w-full"
        @update:model-value="onPick"
      >
        <slot name="extra" />

        <PToggleButton
          v-for="item in items"
          :key="item.id"
          :value="item.id"
          class="min-w-0 max-w-full shrink gap-1.5"
        >
          <span
            class="size-1.5 shrink-0 rounded-full bg-current"
            :class="statusClass[subagentStatusOf(item)]"
          />
          <span class="min-w-0 truncate">{{ item.title }}</span>
          <span class="sr-only">{{ t(`chat.subagents.status.${subagentStatusOf(item)}`) }}</span>
        </PToggleButton>
      </PToggleButtonGroup>
    </div>

    <PButton
      v-if="selected?.running"
      icon-only
      size="xs"
      variant="error-subtle"
      :title="t('chat.subagents.stop')"
      :aria-label="t('chat.subagents.stop')"
      @click="emit('stop', selected.id)"
    >
      <ITablerPlayerStopFilled />
    </PButton>
  </div>
</template>
