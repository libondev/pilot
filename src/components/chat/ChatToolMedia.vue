<script setup lang="ts">
import { computed } from 'vue'
import { openImageViewer } from '../../composables/chat/image-viewer.js'
import { previewItemsOf } from '../../composables/chat/images.js'
import ChatStoredImage from './ChatStoredImage.vue'
import { mediaImagesOf, type ToolMedia } from './part-rules.js'

const props = defineProps<{
  messageId: string
  media: readonly ToolMedia[]
}>()

const { t } = useI18n()

/** Every picture the block holds, the ones behind a count included: the viewer walks all of them. */
const images = computed(() => mediaImagesOf(props.media))

/** A superseded live view has no picture standing, and no place in the strip. */
const drawn = computed(() => props.media.filter((group) => group.shown.length > 0))

const drawnIds = computed(
  () => new Set(drawn.value.flatMap((group) => group.shown.map((image) => image.id))),
)

const hidden = computed(() => images.value.filter((image) => !drawnIds.value.has(image.id)).length)

const altOf = (group: ToolMedia, image: ToolMedia['images'][number]) =>
  t('chat.media.alt', { index: group.images.indexOf(image) + 1 })

// A picture opens the call's whole set where it stands, so the arrows reach the ones behind a count
const open = (group: ToolMedia, at: number) =>
  void openImageViewer(previewItemsOf(props.messageId, group.images), at)

const openHidden = () => {
  const first = images.value.findIndex((image) => !drawnIds.value.has(image.id))

  void openImageViewer(previewItemsOf(props.messageId, images.value), Math.max(first, 0))
}
</script>

<template>
  <div
    class="flex flex-wrap items-start gap-3 max-w-full py-1"
    role="group"
    :aria-label="t('chat.media.title')"
  >
    <div v-for="group in drawn" :key="group.partId" class="flex flex-col gap-1">
      <div class="flex max-w-full flex-wrap gap-1.5">
        <ChatStoredImage
          v-for="image in group.shown"
          :key="image.id"
          :message-id="messageId"
          :image="image"
          :alt="altOf(group, image)"
          variant="thumb"
          class="size-28 max-w-full"
          :open-with="() => open(group, group.images.indexOf(image))"
        />
      </div>

      <span v-if="drawn.length > 1" class="text-xs text-foreground-secondary">
        {{ group.name }}
      </span>
    </div>

    <button
      v-if="hidden"
      type="button"
      class="flex size-28 cursor-zoom-in items-center justify-center rounded-md border bg-background-100 text-sm font-medium text-foreground-secondary self-focus-ring hover:bg-background-200"
      :aria-label="t('chat.media.more', { count: hidden })"
      :title="t('chat.media.more', { count: hidden })"
      @click="openHidden"
    >
      +{{ hidden }}
    </button>
  </div>
</template>
