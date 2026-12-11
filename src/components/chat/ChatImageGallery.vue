<script setup lang="ts">
import type { ChatPicture as ChatPictureData } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { useImageViewer } from '../../composables/chat/image-viewer.js'
import { previewItemsOf } from '../../composables/chat/images.js'
import ChatPicture from './ChatPicture.vue'

const props = defineProps<{
  messageId: string
  /** Every picture of the set, in strip order; the viewer walks the same list. */
  pictures: readonly ChatPictureData[]
  alt: (picture: ChatPictureData) => string
  /** Save and copy on hover, as a picture a person keeps offers them. */
  actions?: boolean
}>()

// Held by id: a redraw replaces the whole set and falls back to the first, while a set that only
// grows keeps the picture the person picked
const selectedId = ref('')

const at = computed(() => {
  const found = props.pictures.findIndex((picture) => picture.id === selectedId.value)

  return found >= 0 ? found : 0
})

const current = computed(() => props.pictures[at.value])

const select = (index: number) => {
  selectedId.value = props.pictures[index]?.id ?? ''
}

const items = computed(() =>
  previewItemsOf(props.messageId, props.pictures).map((item, index) => {
    const picture = props.pictures[index]

    return picture ? { ...item, alt: props.alt(picture) } : item
  }),
)

const openImageViewer = useImageViewer()

const open = () => void openImageViewer(items.value, at.value)
</script>

<template>
  <div class="flex w-fit max-w-full items-start gap-1.5 p-1">
    <div
      v-if="pictures.length > 1"
      class="-m-1 flex max-h-66 shrink-0 flex-col gap-1 overflow-y-auto p-1"
    >
      <ChatPicture
        v-for="(picture, index) in pictures"
        :key="picture.id"
        :message-id="messageId"
        :image="picture"
        layout="thumb"
        :selected="index === at"
        class="size-12 shrink-0"
        :alt="alt(picture)"
        :open-with="() => select(index)"
      />
    </div>

    <div class="flex min-w-0">
      <ChatPicture
        v-if="current"
        :message-id="messageId"
        :image="current"
        layout="fill"
        :actions="actions"
        :alt="alt(current)"
        :open-with="open"
      />
    </div>
  </div>
</template>
