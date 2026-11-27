<script setup lang="ts">
import type { ChatOutputImagePart } from '../../../shared/chat/chat.js'
import ITablerCopy from '~icons/tabler/copy'
import ITablerDownload from '~icons/tabler/download'
import { electronApi as api } from '../../ipc/electron-api.js'
import ChatStoredImage from './ChatStoredImage.vue'

const props = defineProps<{
  messageId: string
  image: ChatOutputImagePart
  /** 1-based position in the reply, which the alt text reads. */
  index?: number
}>()

const { t } = useI18n()

// Both answer false when the row is gone or the dialog closed; a failed write is no worse than a
// cancelled one, and the picture stays where it was
const save = () => api?.chat.saveImage(props.messageId, props.image.id).catch(() => false)
const copy = () => api?.chat.copyImage(props.messageId, props.image.id).catch(() => false)
</script>

<template>
  <ChatStoredImage
    :message-id="messageId"
    :image="image"
    :alt="t('chat.outputImageAlt', { index: index ?? 1 })"
    class="group/image inline-block max-w-full align-bottom"
  >
    <template #overlay>
      <div
        class="end-2 top-2 absolute flex gap-1 opacity-0 transition-opacity group-hover/image:opacity-100 focus-within:opacity-100"
      >
        <PButton
          icon-only
          size="xxs"
          variant="ghost"
          class="bg-background-100/90 rounded-full"
          :title="t('chat.saveImage')"
          @click="save"
        >
          <ITablerDownload />
        </PButton>

        <PButton
          icon-only
          size="xxs"
          variant="ghost"
          class="bg-background-100/90 rounded-full"
          :title="t('chat.copyImage')"
          @click="copy"
        >
          <ITablerCopy />
        </PButton>
      </div>
    </template>
  </ChatStoredImage>
</template>
