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
// block also carries its pictures, drawn beside it rather than inside the fold. Completed blocks
// keep their object and array references across streaming deltas so earlier steps do not re-render.
const sameEntries = (a: readonly PartEntry[], b: readonly PartEntry[]) =>
  a.length === b.length &&
  a.every((entry, index) => entry.part === b[index]!.part && entry.ordinal === b[index]!.ordinal)

type ResolvedBlock =
  | {
      kind: 'gallery'
      key: string
      entries: PartEntry[]
      media: never[]
      gallery: ReturnType<typeof galleryProps>
    }
  | {
      kind: 'steps'
      key: string
      entries: PartEntry[]
      live: boolean
      parts: ChatPart[]
      media: ReturnType<typeof mediaOf>
    }
  | {
      kind: 'part'
      key: string
      entry: PartEntry
      parts: ChatPart[]
      media: ReturnType<typeof mediaOf>
    }

let previousBlocks = new Map<string, ResolvedBlock>()

const blocks = computed<ResolvedBlock[]>(() => {
  const raw = groupParts(shown.value, {
    liveId: liveId.value,
    approval: approvalOf.value,
    streaming: props.streaming,
  })
  const nextCache = new Map<string, ResolvedBlock>()
  const resolved = raw.map((block): ResolvedBlock => {
    const prev = previousBlocks.get(block.key)

    if (block.kind === 'gallery') {
      if (prev?.kind === 'gallery' && sameEntries(prev.entries, block.entries)) {
        nextCache.set(block.key, prev)
        return prev
      }

      const next: ResolvedBlock = { ...block, media: [], gallery: galleryProps(block.entries) }
      nextCache.set(block.key, next)
      return next
    }

    if (block.kind === 'steps') {
      if (
        prev?.kind === 'steps' &&
        prev.live === block.live &&
        sameEntries(prev.entries, block.entries)
      ) {
        nextCache.set(block.key, prev)
        return prev
      }

      const parts = partsOf(block.entries)
      const next: ResolvedBlock = { ...block, parts, media: mediaOf(parts) }
      nextCache.set(block.key, next)
      return next
    }

    if (
      prev?.kind === 'part' &&
      prev.entry.part === block.entry.part &&
      prev.entry.ordinal === block.entry.ordinal
    ) {
      nextCache.set(block.key, prev)
      return prev
    }

    const parts = [block.entry.part]
    const next: ResolvedBlock = { ...block, parts, media: mediaOf(parts) }
    nextCache.set(block.key, next)
    return next
  })

  previousBlocks = nextCache

  return resolved
})

// Sources belong to the answer, not the call that found them: one list closes the reply.
let lastSourceTools: readonly ChatPart[] = []
let lastSources: ReturnType<typeof sourcesOfParts> = []

const sources = computed(() => {
  const tools = shown.value.filter((part) => part.type === 'tool')

  if (
    tools.length === lastSourceTools.length &&
    tools.every((part, index) => part === lastSourceTools[index])
  ) {
    return lastSources
  }

  lastSourceTools = tools
  lastSources = sourcesOfParts(shown.value)

  return lastSources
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
  <div v-if="blocks.length || sources.length" class="chat-reply flex flex-col gap-1.5 max-w-full">
    <template v-for="block in blocks" :key="block.key">
      <ChatStepBatch
        v-if="block.kind === 'steps'"
        :parts="block.parts"
        :streaming="streaming"
        :live="block.live"
        :media="block.media"
        :message-id="messageId"
      >
        <ChatPartRow
          v-for="entry in block.entries"
          :key="entry.part.id"
          :part="entry.part"
          :message-id="messageId"
          :streaming="streaming"
          :live="entry.part.id === liveId"
        />
      </ChatStepBatch>

      <template v-else>
        <ChatImageGallery v-if="block.kind === 'gallery'" v-bind="block.gallery" />

        <template v-else>
          <ChatPartRow
            :part="block.entry.part"
            :message-id="messageId"
            :streaming="streaming"
            :live="block.entry.part.id === liveId"
          />

          <ChatToolMedia v-if="block.media.length" :message-id="messageId" :media="block.media" />
        </template>
      </template>
    </template>

    <PSources v-if="sources.length" variant="simple" :expand="false" :data="sources" unmount />
  </div>
</template>
