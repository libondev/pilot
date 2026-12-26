<script setup lang="ts">
import type { ChatPart, ChatPicture } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { useChatTranscript } from '../../contexts/chat-transcript.js'
import ChatImageGallery from './ChatImageGallery.vue'
import ChatPartRow from './ChatPartRow.vue'
import ChatStepBatch from './ChatStepBatch.vue'
import ChatToolMedia from './ChatToolMedia.vue'
import { groupParts, mediaOf, partsOf, sourcesOfParts, type PartEntry } from './part-rules.js'

const props = defineProps<{
  parts?: readonly ChatPart[]
  messageId: string
  streaming?: boolean
}>()

const { t } = useI18n()

const transcript = useChatTranscript()

const isShown = (part: ChatPart) =>
  part.type === 'text'
    ? part.text.trim().length > 0
    : !['tools', 'suggestions', 'changes', 'prompt'].includes(part.type)

const shown = computed(() => (props.parts ?? []).filter(isShown))

// Only the trailing part can still be growing, and only while the run is in flight
const liveId = computed(() => (props.streaming ? (shown.value.at(-1)?.id ?? '') : ''))

// A card restored after a restart stands over its call even though no run is streaming
const approvalOf = computed(() => {
  const pending = transcript.approval.value

  return pending && (props.streaming || pending.restored === true) ? pending : undefined
})

// What the reply is made of and how it is grouped are rules of their own, in part-rules.ts; each
// block also carries its pictures, drawn beside it rather than inside the fold.
const blocks = computed(() =>
  groupParts(shown.value, {
    liveId: liveId.value,
    approval: approvalOf.value,
    streaming: props.streaming,
  }).map((block) => {
    if (block.kind === 'gallery') {
      return { ...block, media: [] }
    }

    return {
      ...block,
      media: mediaOf(block.kind === 'steps' ? partsOf(block.entries) : [block.entry.part]),
    }
  }),
)

// Sources belong to the answer, not the call that found them: one list closes the reply.
const sources = computed(() => sourcesOfParts(shown.value))

// Everything a row needs, so the two branches below cannot drift apart
const rowProps = (entry: PartEntry) => ({
  part: entry.part,
  messageId: props.messageId,
  streaming: props.streaming,
  live: entry.part.id === liveId.value,
})

// The reply's pictures keep the numbering the whole message gave them, not their place in this set
const galleryProps = (entries: readonly PartEntry[]) => {
  const pictures = entries.flatMap<ChatPicture>((entry) =>
    entry.part.type === 'output-image' ? [entry.part] : [],
  )

  const ordinalOf = (picture: ChatPicture) =>
    entries.find((entry) => entry.part.id === picture.id)?.ordinal ?? 1

  return {
    messageId: props.messageId,
    pictures,
    alt: (picture: ChatPicture) => t('chat.outputImageAlt', { index: ordinalOf(picture) }),
    actions: true,
  }
}
</script>

<template>
  <div v-if="blocks.length || sources.length" class="chat-reply flex flex-col gap-1 max-w-full">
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
        <ChatImageGallery v-if="block.kind === 'gallery'" v-bind="galleryProps(block.entries)" />

        <template v-else>
          <ChatPartRow v-bind="rowProps(block.entry)" />

          <ChatToolMedia v-if="block.media.length" :message-id="messageId" :media="block.media" />
        </template>
      </template>
    </template>

    <PSources
      v-if="sources.length"
      variant="simple"
      :expand="false"
      :data="sources"
      unmount
      summary-class="sticky top-2 z-1"
    />
  </div>
</template>
