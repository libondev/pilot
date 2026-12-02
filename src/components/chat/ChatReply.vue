<script setup lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatPartRow from './ChatPartRow.vue'
import ChatSources from './ChatSources.vue'
import ChatStepBatch from './ChatStepBatch.vue'
import ChatToolMedia from './ChatToolMedia.vue'
import {
  groupParts,
  mediaOf,
  partsOf,
  shownParts,
  sourcesOfParts,
  type PartEntry,
} from './part-rules.js'

const props = defineProps<{
  parts?: readonly ChatPart[]
  messageId: string
  streaming?: boolean
}>()

const chat = useChatSessionContext()

const shown = computed(() => shownParts(props.parts ?? []))

// Only the trailing part can still be growing, and only while the run is in flight
const liveId = computed(() => (props.streaming ? (shown.value.at(-1)?.id ?? '') : ''))

// What the reply is made of and how it is grouped are rules of their own, in part-rules.ts; each
// block also carries its pictures, drawn beside it rather than inside the fold.
const blocks = computed(() =>
  groupParts(shown.value, {
    liveId: liveId.value,
    approval: chat.approval.value,
    streaming: props.streaming,
  }).map((block) => ({
    ...block,
    media: mediaOf(block.kind === 'steps' ? partsOf(block.entries) : [block.entry.part]),
  })),
)

// Sources belong to the answer, not the call that found them: one list closes the reply.
const sources = computed(() => sourcesOfParts(shown.value))

// Everything a row needs, so the two branches below cannot drift apart
const rowProps = (entry: PartEntry) => ({
  part: entry.part,
  messageId: props.messageId,
  streaming: props.streaming,
  live: entry.part.id === liveId.value,
  ordinal: entry.ordinal,
})
</script>

<template>
  <div class="chat-reply flex flex-col gap-1 max-w-full">
    <template v-for="block in blocks" :key="block.key">
      <ChatStepBatch
        v-if="block.kind === 'steps'"
        :parts="partsOf(block.entries)"
        :streaming="streaming"
        :live="block.live"
        :media="block.media"
        :message-id="messageId"
      >
        <ChatPartRow v-for="entry in block.entries" :key="entry.part.id" v-bind="rowProps(entry)" />
      </ChatStepBatch>

      <template v-else>
        <ChatPartRow v-bind="rowProps(block.entry)" />

        <ChatToolMedia v-if="block.media.length" :message-id="messageId" :media="block.media" />
      </template>
    </template>

    <ChatSources v-if="sources.length" :sources="sources" />
  </div>
</template>
