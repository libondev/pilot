<script setup lang="ts">
import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import type { SubagentStatus } from '../../../shared/chat/subagent-status.js'
import { computed } from 'vue'
import ITablerChevronDown from '~icons/tabler/chevron-down'
import ITablerHistory from '~icons/tabler/history'
import { subagentStatusOf } from '../../../shared/chat/subagent-status.js'
import { partitionSubagentHeader } from './subagent-header.js'

const props = defineProps<{ items: readonly ChatSubagentSummary[]; selectedId: string }>()

const emit = defineEmits<{ select: [id: string] }>()

const { t } = useI18n()

const statusClass = {
  running: 'text-green-900',
  waiting: 'text-amber-900',
  error: 'text-red-900',
  interrupted: 'text-amber-900',
  done: 'text-foreground-secondary',
} as const satisfies Record<SubagentStatus, string>

const partition = computed(() => partitionSubagentHeader(props.items, props.selectedId))

const itemById = computed(() => new Map(props.items.map((item) => [item.id, item] as const)))

const selectedArchivedId = computed(() =>
  partition.value.archivedItems.some((item) => item.id === props.selectedId)
    ? props.selectedId
    : undefined,
)

const statusClassOf = (value: unknown) => {
  const item = typeof value === 'string' ? itemById.value.get(value) : undefined

  return item ? statusClass[subagentStatusOf(item)] : statusClass.done
}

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
          v-for="item in partition.inlineItems"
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

    <PDropdown
      v-if="partition.collapsed"
      position="bottom-end"
      :model-value="selectedArchivedId"
      :options="partition.archivedOptions"
      @change="onPick"
    >
      <PButton
        size="xs"
        variant="ghost"
        class="shrink-0 gap-1 tabular-nums"
        :title="t('rightPanel.subagents.history')"
        :aria-label="
          t('rightPanel.subagents.historyCount', { count: partition.archivedItems.length })
        "
        :text="partition.archivedItems.length"
      >
        <template #prefix>
          <ITablerHistory class="size-em" />
        </template>
        <template #suffix>
          <ITablerChevronDown class="size-3 text-foreground-secondary" />
        </template>
      </PButton>

      <template #item="{ item }">
        <span class="flex min-w-0 max-w-64 items-center gap-1.5">
          <span
            class="size-1.5 shrink-0 rounded-full bg-current"
            :class="statusClassOf(item.value)"
          />
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
        </span>
      </template>
    </PDropdown>
  </div>
</template>
