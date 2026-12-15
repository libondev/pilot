<script setup lang="ts">
import type { ChatPicture as ChatPictureData } from '../../../shared/chat/chat.js'
import { computed, shallowRef, useId } from 'vue'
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
const pickedId = shallowRef('')

// One name makes the strip one radio group: the browser keeps a single tab stop, moves the pick
// with the arrow keys and announces the position, so no key handling belongs here
const stripName = useId()

const at = computed(() => {
  const found = props.pictures.findIndex((picture) => picture.id === pickedId.value)

  return found >= 0 ? found : 0
})

const current = computed(() => props.pictures[at.value])

// Read back from the picture shown, so the group always holds a checked radio even when the held
// id is gone and the strip has fallen back to the first
const picked = computed({
  get: () => current.value?.id ?? '',
  set: (id: string) => {
    pickedId.value = id
  },
})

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

    <div
      v-if="pictures.length > 1"
      class="-my-1 -me-1 flex max-h-66 shrink-0 flex-col gap-1 overflow-y-auto p-1"
    >
      <label
        v-for="picture in pictures"
        :key="picture.id"
        class="relative block size-12 shrink-0 cursor-pointer rounded-md"
      >
        <input
          v-model="picked"
          type="radio"
          :name="stripName"
          :value="picture.id"
          :aria-label="alt(picture)"
          class="peer visually-hidden"
        />

        <ChatPicture
          :message-id="messageId"
          :image="picture"
          layout="thumb"
          class="size-full"
          :alt="alt(picture)"
        />

        <span
          class="pointer-events-none peer-focus-ring peer-checked-ring absolute inset-0 rounded-md"
        />
      </label>
    </div>
  </div>
</template>
