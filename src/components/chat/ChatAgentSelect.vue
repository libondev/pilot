<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import { computed, watch } from 'vue'
import ITablerBotId from '~icons/tabler/bot-id'
import { modelValueOf, sameModel } from '../../../shared/chat/chat.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { availableModels } from '../../composables/chat/catalog.js'
import { containerOf, containerRootsOf } from '../../composables/chat/state.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import InfoHint from '../common/InfoHint.vue'

/** Locked once the first message goes out: rebuilding the frozen prompt and tool set would drop the
 * prefix the provider cached. */

const { t } = useI18n()
const { nameOf, descriptionOf: agentDescriptionOf } = useAgentCopy()

const { setAgent, chat: activeChat, draft: isDraft } = useChatSessionContext()

const agentId = computed(() => activeChat.value?.session.agentId ?? null)

const container = computed(() => containerOf(activeChat.value?.session.containerId))
const roots = computed(() => containerRootsOf(activeChat.value?.session.containerId))

// Only the folders this conversation runs in: another repository's agents and skills are no choice.
const workspaces = computed<SettingsWorkspace[]>(() => {
  const current = container.value

  return current && roots.value.length
    ? [{ id: current.id, name: current.name, roots: roots.value.map((root) => root.path) }]
    : []
})

const { rows, loading, refresh } = useAgents(workspaces)

// Files can be edited outside the app; re-reading on every open keeps yesterday's names away.
watch(
  () => activeChat.value?.session.id,
  () => void refresh(),
)

const selectable = computed(() => rows.value.filter((row) => !row.error && !row.shadowedBy))

const summaryOf = (prompt: string) => prompt.trim().split('\n')[0] ?? ''

const sourceOf = (row: AgentRow) =>
  row.source === 'workspace'
    ? t('settings.agents.source.workspace', { name: row.workspace?.name ?? '' })
    : t(`settings.agents.source.${row.source}`)

// Two agents may share a name; the source is what tells them apart, so it joins the label only then
const nameCounts = computed(() => {
  const counts = new Map<string, number>()

  for (const row of selectable.value) {
    const name = nameOf(row)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  return counts
})

const labelOf = (row: AgentRow) =>
  (nameCounts.value.get(nameOf(row)) ?? 0) > 1 ? `${nameOf(row)} · ${sourceOf(row)}` : nameOf(row)

const descriptionOf = (row: AgentRow) =>
  [
    row.source === 'workspace' ? sourceOf(row) : '',
    agentDescriptionOf(row) || summaryOf(row.prompt),
  ]
    .filter(Boolean)
    .join(' · ')

/** The row a stored conversation was started from, even if another file shadows it now. */
const known = computed(
  () => rows.value.find((row) => row.id === agentId.value && !row.error) ?? null,
)

/** A file may name a model this computer does not have; applying it would fail at the request. */
const missingModel = computed(() => {
  const model = known.value?.model

  if (!model || availableModels.value.some((entry) => sameModel(entry, model))) {
    return ''
  }

  return modelValueOf(model)
})

const options = computed(() => {
  const options: { value: string; label: string; description?: string }[] = [
    {
      value: '',
      label: t('chat.agent.default'),
      description: t('chat.agent.defaultHint'),
    },
    ...selectable.value.map((row) => ({
      value: row.id,
      label: labelOf(row),
      description: descriptionOf(row),
    })),
  ]

  // An id whose file was deleted, moved, or shadowed stays selectable, so the chip explains itself
  if (agentId.value && !selectable.value.some((row) => row.id === agentId.value)) {
    options.push({
      value: agentId.value,
      label: known.value
        ? nameOf(known.value)
        : t(loading.value ? 'chat.agent.loading' : 'chat.agent.deleted'),
    })
  }

  return options
})

const change = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  setAgent(selectable.value.find((row) => row.id === value) ?? null)
}
</script>

<template>
  <span class="flex items-center gap-0.5">
    <PSelect
      filterable
      variant="ghost"
      position="top-start"
      :suffix-icon="false"
      :match-width="false"
      :max-width="320"
      class="chat-agent-class w-max"
      trigger-class="text-[0.8125rem]"
      :search-placeholder="t('chat.mention.search')"
      :model-value="agentId ?? ''"
      :options="options"
      :disabled="!isDraft"
      :title="isDraft ? t('chat.agent.hint') : t('chat.agent.locked')"
      @update:model-value="change"
    >
      <template #prefix>
        <ITablerBotId />
      </template>
    </PSelect>

    <InfoHint
      v-if="missingModel"
      :label="t('chat.agent.modelUnavailable')"
      :text="t('chat.agent.modelUnavailableHint', { model: missingModel })"
    />
  </span>
</template>
