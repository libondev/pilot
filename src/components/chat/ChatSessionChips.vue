<script setup lang="ts">
import type { ChatSessionRefPart } from '../../../shared/chat/chat.js'
import { useRouter } from 'vue-router'
import ITablerMessageCircle from '~icons/tabler/message-circle'
import { sessionById } from '../../composables/chat/state.js'
import { containerValue, expandContainers } from '../../composables/layout/use-sidebar-tree.js'

defineProps<{
  parts: readonly ChatSessionRefPart[]
}>()

const { t } = useI18n()
const router = useRouter()

const liveOf = (sessionId: string) => sessionById.value.get(sessionId)

const titleOf = (part: ChatSessionRefPart) =>
  liveOf(part.sessionId)?.title || part.title || t('chat.untitled')

const tooltipOf = (part: ChatSessionRefPart) =>
  liveOf(part.sessionId)
    ? t('chat.sessionRef.open', { title: titleOf(part) })
    : t('chat.sessionRef.deleted')

const open = (part: ChatSessionRefPart) => {
  const live = liveOf(part.sessionId)

  if (!live) {
    return
  }

  expandContainers([containerValue(live.containerId)])
  void router.push(`/sessions/${live.id}`)
}
</script>

<template>
  <div class="flex flex-wrap gap-1 not-first:pbs-0.5">
    <button
      v-for="part in parts"
      :key="part.id"
      type="button"
      :disabled="!liveOf(part.sessionId)"
      :title="tooltipOf(part)"
      class="inline-flex max-w-52 shadow-none self-focus-ring items-center gap-1 rounded-md border bg-background-100 px-1 py-0.5 text-xs text-foreground"
      :class="
        liveOf(part.sessionId)
          ? 'cursor-pointer hover:bg-background-200'
          : 'cursor-default opacity-60'
      "
      @click="open(part)"
    >
      <ITablerMessageCircle class="size-3.5 shrink-0 text-foreground-secondary" />
      <span class="truncate">{{ titleOf(part) }}</span>
    </button>
  </div>
</template>
