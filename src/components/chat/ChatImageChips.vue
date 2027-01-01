<script setup lang="ts">
import { useImageViewer } from '../../composables/chat/image-viewer.js'
import { previewItemsOf } from '../../composables/chat/images.js'

const props = defineProps<{
  messageId: string
  parts: readonly { id: string; mimeType: string; name?: string }[]
}>()

const { t } = useI18n()
const openImageViewer = useImageViewer()

const labelOf = (index: number) =>
  props.parts[index]?.name ?? t('chat.imageAlt', { index: index + 1 })

const open = (index: number) =>
  void openImageViewer(previewItemsOf(props.messageId, props.parts), index)
</script>

<template>
  <div class="flex flex-wrap gap-1 not-first:pbs-0.5">
    <button
      v-for="(part, index) in parts"
      :key="part.id"
      type="button"
      class="inline-flex max-w-52 shadow-none self-focus-ring cursor-zoom-in items-center gap-1 rounded-md border bg-background-100 px-1 py-0.5 text-xs text-foreground hover:bg-background-200"
      @click="open(index)"
    >
      <ITablerPhoto class="size-3.5 shrink-0 text-foreground-secondary" />
      <span class="truncate">{{ labelOf(index) }}</span>
    </button>
  </div>
</template>
