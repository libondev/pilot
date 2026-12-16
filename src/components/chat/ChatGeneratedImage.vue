<script setup lang="ts">
import type { ChatToolPart } from '../../../shared/chat/chat.js'
import PImageGenerate from 'pxd/components/image-generate'
import { isNil } from 'pxd/utils/is'
import { computed, shallowRef } from 'vue'
import { generateImagePromptOf } from '../../../shared/tools/generate-image.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import ChatImageGallery from './ChatImageGallery.vue'

const props = defineProps<{
  part: ChatToolPart
  messageId: string
  streaming?: boolean
}>()

const { t } = useI18n()

const pictures = computed(() => props.part.images ?? [])

const busy = shallowRef(false)
const failed = shallowRef<string | null>(null)

/** A run still writing owns this reply: redrawing mid-stream would race its own usage write. */
const running = computed(() => props.streaming === true)
const pending = computed(() => props.streaming === true && isNil(props.part.output))

/** The one action a picture card offers, whatever state it is in. */
const actionLabel = computed(() => {
  if (busy.value) {
    return t('chat.cancelRegenerate')
  }

  return pictures.value.length > 0 || running.value ? t('chat.regenerate') : t('chat.retryImage')
})

/** The prompt the call was made with, which is also the working frame's label. */
const prompt = computed(() => generateImagePromptOf(props.part.input))

/** A new run replaces every picture of the call, so the grid redraws from the reply event. */
const regenerate = async () => {
  if (busy.value || running.value) {
    return
  }

  busy.value = true
  failed.value = null

  try {
    await api?.chat.regenerateImage(props.messageId, props.part.id)
  } catch (error) {
    failed.value = errorText(error)
  } finally {
    busy.value = false
  }
}

/** The redraw settles through its own promise: this only asks main to stop the request. */
const cancel = () => {
  if (busy.value) {
    void api?.chat.cancelImageRegeneration(props.messageId, props.part.id)
  }
}

const altOf = (picture: (typeof pictures.value)[number]) =>
  t('chat.outputImageAlt', { index: pictures.value.indexOf(picture) + 1 })
</script>

<template>
  <div class="flex max-w-md flex-col gap-1.5">
    <ChatImageGallery
      v-if="pictures.length"
      :message-id="messageId"
      :pictures="pictures"
      :alt="altOf"
      :class="busy ? 'opacity-60' : ''"
      actions
    />

    <PImageGenerate
      v-else-if="pending || busy"
      class="h-66 w-full max-w-72"
      status="generating"
      :aria-label="prompt || undefined"
      disabled
    >
      <template #placeholder>
        <p
          class="p-6 text-center text-xs break-words text-foreground-secondary scrollbar-none overflow-auto"
        >
          {{ prompt }}
        </p>
      </template>
    </PImageGenerate>

    <div
      v-else
      class="flex h-66 w-full max-w-72 flex-col items-center justify-center rounded-xl border bg-background-200 p-4 text-center text-sm text-foreground-secondary"
    >
      {{ failed ?? part.output ?? t('chat.imageUnavailable') }}
    </div>

    <p v-if="failed && pictures.length" class="text-sm text-foreground-secondary">{{ failed }}</p>

    <div>
      <PButton
        size="xs"
        shape="rounded"
        class="px-2.5"
        :disabled="running"
        @click="busy ? cancel() : regenerate()"
      >
        {{ actionLabel }}
      </PButton>
    </div>
  </div>
</template>
