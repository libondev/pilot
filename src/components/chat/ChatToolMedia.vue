<script setup lang="ts">
import { computed } from 'vue'
import ChatImageGallery from './ChatImageGallery.vue'
import { mediaImagesOf, type ToolMedia } from './part-rules.js'

const props = defineProps<{
  messageId: string
  media: readonly ToolMedia[]
}>()

const { t } = useI18n()

/** One gallery for the block, in call order: a step's pictures belong to the answer, not to the row. */
const pictures = computed(() => mediaImagesOf(props.media))

const altOf = (picture: ToolMedia['images'][number]) =>
  t('chat.media.alt', { index: pictures.value.indexOf(picture) + 1 })
</script>

<template>
  <ChatImageGallery
    :message-id="messageId"
    :pictures="pictures"
    :alt="altOf"
    role="group"
    :aria-label="t('chat.media.title')"
  />
</template>
