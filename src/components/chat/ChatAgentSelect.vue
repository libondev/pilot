<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import { computed } from 'vue'
import ITablerBotId from '~icons/tabler/bot-id'
import ITablerUsersGroup from '~icons/tabler/users-group'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { chatContainers, containerOf, containerRootsOf } from '../../composables/chat/state.js'
import {
  isBuiltinAgentEnabled,
  isBuiltinSquadEnabled,
} from '../../composables/settings/builtin-resource-toggles.js'
import { useSquadCopy } from '../../composables/squads/use-squad-copy.js'
import { useSquads } from '../../composables/squads/use-squads.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'

const { t } = useI18n()
const { nameOf, descriptionOf: agentDescriptionOf } = useAgentCopy()
const { nameOf: squadNameOf, descriptionOf: squadDescriptionOf } = useSquadCopy()

const chat = useChatSessionContext()
const activeChat = chat.chat
const disabled = computed(() => !chat.draft.value || chat.streaming.value)

const agentId = computed(() => activeChat.value?.session.agentId ?? null)
const squadId = computed(() => activeChat.value?.session.squadId ?? null)

const container = computed(() => containerOf(activeChat.value?.session.containerId))
const roots = computed(() => containerRootsOf(activeChat.value?.session.containerId))

const workspaces = computed<SettingsWorkspace[]>(() => {
  const current = container.value

  return current && roots.value.length
    ? [
        {
          id: current.id,
          name: current.name,
          roots: roots.value.map((root) => root.path),
          locations: roots.value.map((root) => ({
            connectionId: root.connectionId,
            path: root.path,
          })),
        },
      ]
    : []
})

const ready = computed(() => {
  const session = activeChat.value?.session

  if (!session) {
    return false
  }

  return session.containerId === defaultChatContainerId || chatContainers.value.length > 0
})
const { rows: agentRows, loading: agentsLoading } = useAgents(workspaces, ready)
const { rows: squadRows, loading: squadsLoading } = useSquads(workspaces, ready)

const selectableAgents = computed(() =>
  agentRows.value.filter((row) => !row.error && !row.shadowedBy && isBuiltinAgentEnabled(row)),
)
const selectableSquads = computed(() =>
  squadRows.value.filter((row) => !row.error && !row.shadowedBy && isBuiltinSquadEnabled(row)),
)

const summaryOf = (prompt: string) => prompt.trim().split('\n')[0] ?? ''

const sourceOf = (row: AgentRow | SquadRow) =>
  row.source === 'workspace'
    ? t('settings.agents.source.workspace', { name: row.workspace?.name ?? '' })
    : t(`settings.agents.source.${row.source}`)

const agentNameCounts = computed(() => {
  const counts = new Map<string, number>()

  for (const row of selectableAgents.value) {
    const name = nameOf(row)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  return counts
})

const agentLabelOf = (row: AgentRow) =>
  (agentNameCounts.value.get(nameOf(row)) ?? 0) > 1
    ? `${nameOf(row)} · ${sourceOf(row)}`
    : nameOf(row)

const agentDescription = (row: AgentRow) =>
  [
    row.source === 'workspace' ? sourceOf(row) : '',
    agentDescriptionOf(row) || summaryOf(row.prompt),
  ]
    .filter(Boolean)
    .join(' · ')

const squadDescription = (row: SquadRow) =>
  [
    t('chat.squad.badge'),
    t('settings.squads.memberCount', { count: row.members.length }),
    squadDescriptionOf(row) || summaryOf(row.prompt),
  ]
    .filter(Boolean)
    .join(' · ')

const selectedValue = computed(() => {
  if (squadId.value) {
    return `squad:${squadId.value}`
  }

  if (agentId.value) {
    return `agent:${agentId.value}`
  }

  return ''
})

const knownAgent = computed(
  () =>
    agentRows.value.find(
      (row) => row.id === agentId.value && !row.error && isBuiltinAgentEnabled(row),
    ) ?? null,
)
const knownSquad = computed(
  () =>
    squadRows.value.find(
      (row) => row.id === squadId.value && !row.error && isBuiltinSquadEnabled(row),
    ) ?? null,
)

const options = computed(() => {
  const list: { value: string; label: string; description?: string }[] = [
    {
      value: '',
      label: t('chat.agent.default'),
      description: t('chat.agent.defaultHint'),
    },
    ...selectableSquads.value.map((row) => ({
      value: `squad:${row.id}`,
      label: squadNameOf(row),
      description: squadDescription(row),
    })),
    ...selectableAgents.value.map((row) => ({
      value: `agent:${row.id}`,
      label: agentLabelOf(row),
      description: agentDescription(row),
    })),
  ]

  if (squadId.value && !selectableSquads.value.some((row) => row.id === squadId.value)) {
    list.push({
      value: `squad:${squadId.value}`,
      label: knownSquad.value
        ? squadNameOf(knownSquad.value)
        : t(squadsLoading.value ? 'chat.agent.loading' : 'chat.squad.deleted'),
    })
  } else if (agentId.value && !selectableAgents.value.some((row) => row.id === agentId.value)) {
    list.push({
      value: `agent:${agentId.value}`,
      label: knownAgent.value
        ? nameOf(knownAgent.value)
        : t(agentsLoading.value ? 'chat.agent.loading' : 'chat.agent.deleted'),
    })
  }

  return list
})

const change = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  if (value.startsWith('squad:')) {
    const id = value.slice('squad:'.length)
    const squad = selectableSquads.value.find((row) => row.id === id) ?? null
    const leader = squad?.leaderId
      ? (selectableAgents.value.find((row) => row.id === squad.leaderId) ?? null)
      : null
    chat.setSquad(squad, leader)
    return
  }

  if (value.startsWith('agent:')) {
    const id = value.slice('agent:'.length)
    chat.setAgent(selectableAgents.value.find((row) => row.id === id) ?? null)
    return
  }

  chat.setAgent(null)
}
</script>

<template>
  <PSelect
    filterable
    data-press-ok
    variant="ghost"
    position="top-start"
    :suffix-icon="false"
    :match-width="false"
    :max-width="320"
    class="chat-agent-select w-max max-w-48 min-w-0"
    trigger-class="text-[0.8125rem]"
    :search-placeholder="t('chat.mention.search')"
    :model-value="selectedValue"
    :options="options"
    :disabled="disabled"
    :title="t('chat.agent.hint')"
    @update:model-value="change"
  >
    <template #prefix>
      <ITablerUsersGroup v-if="squadId" />
      <ITablerBotId v-else />
    </template>
  </PSelect>
</template>
