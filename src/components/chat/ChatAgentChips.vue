<script setup lang="ts">
import type { ChatAgentRefPart, ChatSubagentSummary } from '../../../shared/chat/chat.js'
import ITablerBotId from '~icons/tabler/bot-id'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'

const props = defineProps<{
  parts: readonly ChatAgentRefPart[]
  subagents?: readonly ChatSubagentSummary[]
}>()

const { t } = useI18n()
const chat = useChatSessionContext()
const { panel } = usePanesContext()

const childOf = (agentId: string) => {
  const matches = (props.subagents ?? []).filter((item) => item.agentId === agentId)

  if (!matches.length) {
    return undefined
  }

  const running = matches.find((item) => item.running || item.waiting)

  if (running) {
    return running
  }

  return [...matches].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]
}

const tooltipOf = (part: ChatAgentRefPart) =>
  childOf(part.agentId)
    ? t('chat.agentRef.open', { name: part.name })
    : t('chat.agentRef.missing', { name: part.name })

const open = (part: ChatAgentRefPart) => {
  const current = chat.chat.value
  const child = childOf(part.agentId)

  if (!current || !child) {
    return
  }

  panel.open({
    kind: 'subagents',
    sessionId: current.session.id,
    shared: true,
    childId: child.id,
    title: current.session.squadId ? t('rightPanel.squad.title') : undefined,
  })
}
</script>

<template>
  <div class="flex flex-wrap gap-1 not-first:pbs-0.5">
    <button
      v-for="part in parts"
      :key="part.id"
      type="button"
      :disabled="!childOf(part.agentId)"
      :title="tooltipOf(part)"
      class="inline-flex max-w-52 shadow-none self-focus-ring items-center gap-1 rounded-md border bg-background-100 px-1 py-0.5 text-xs text-foreground"
      :class="
        childOf(part.agentId)
          ? 'cursor-pointer hover:bg-background-200'
          : 'cursor-default opacity-60'
      "
      @click="open(part)"
    >
      <ITablerBotId class="size-3.5 shrink-0 text-foreground-secondary" />
      <span class="truncate">{{ part.name }}</span>
    </button>
  </div>
</template>
