<script setup lang="ts">
import type { ChatPicture } from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'
import { imageLoader } from '../../composables/chat/images.js'
import ChatImageFigure from './ChatImageFigure.vue'

const props = defineProps<{
  messageId: string
  image: ChatPicture
  alt?: string
  variant?: 'full' | 'thumb'
  /** Opens the whole set at this picture's index rather than only this picture. */
  openWith?: () => void
}>()

const placeholderClass = computed(() => (props.variant === 'thumb' ? 'size-20' : 'size-48'))

const { t } = useI18n()

const src = ref('')
const failed = ref(false)

// One counter, not a cleanup: a retry cancels the read it replaces even when nothing else changed
let generation = 0

const load = () => {
  const current = (generation += 1)

  src.value = ''
  failed.value = false

  void imageLoader(props.messageId, props.image)().then(
    (value) => {
      if (current === generation) {
        src.value = value
      }
    },
    () => {
      if (current === generation) {
        failed.value = true
      }
    },
  )
}

// Field by field: a run event rebuilds every part object, and a new object alone must not reload
watch([() => props.messageId, () => props.image.id, () => props.image.data], load, {
  immediate: true,
})
</script>

<template>
  <div class="relative">
    <ChatImageFigure v-if="src" :src="src" :alt="alt" :variant="variant" :open-with="openWith" />

    <span v-else-if="failed" class="flex items-center gap-2 text-sm text-foreground-secondary">
      {{ t('chat.imageUnavailable') }}

      <button
        type="button"
        class="cursor-pointer underline decoration-dotted hover:text-foreground"
        @click="load"
      >
        {{ t('chat.retryImage') }}
      </button>
    </span>

    <span
      v-else
      class="block animate-pulse rounded-md bg-background-200"
      :class="placeholderClass"
    />

    <slot v-if="src" name="overlay" />
  </div>
</template>
