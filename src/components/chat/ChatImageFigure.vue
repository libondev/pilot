<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import ITablerPhotoOff from '~icons/tabler/photo-off'
import { openImageViewer } from '../../composables/chat/image-viewer.js'

const props = defineProps<{
  src: string
  alt?: string
  variant?: 'full' | 'thumb'
  openWith?: () => void
}>()

const thumb = computed(() => props.variant === 'thumb')
const failed = shallowRef(false)

watch(
  () => props.src,
  () => {
    failed.value = false
  },
)

// The img unmounts and comes back, so this is a fresh decode rather than a cached failure
const retry = () => {
  failed.value = false
}

const open = () => {
  if (props.openWith) {
    props.openWith()

    return
  }

  void openImageViewer([{ src: props.src, alt: props.alt }], 0)
}

const frameClass = computed(() =>
  thumb.value ? 'block size-full' : 'inline-block max-w-full align-bottom',
)

const buttonClass = computed(() =>
  thumb.value
    ? 'block size-full cursor-zoom-in appearance-none overflow-hidden rounded-md border-0 bg-transparent p-0 outline-none self-focus-ring'
    : 'block max-w-full shrink-0 cursor-zoom-in appearance-none overflow-hidden rounded-md border-0 bg-transparent p-0 outline-none self-focus-ring',
)

const imageClass = computed(() =>
  thumb.value
    ? 'block size-full object-cover border rounded-md overflow-hidden'
    : 'block h-auto max-h-60 w-auto max-w-full object-contain',
)
</script>

<template>
  <span :class="frameClass">
    <button v-if="src && !failed" type="button" :class="buttonClass" @click="open">
      <img
        :src="src"
        :alt="alt ?? ''"
        loading="lazy"
        referrerpolicy="no-referrer"
        :class="imageClass"
        @error="failed = true"
      />
    </button>

    <!-- A thumbnail has no room for a sentence: the icon says it failed and clicking tries again -->
    <button
      v-else-if="failed && thumb"
      type="button"
      class="flex size-full cursor-pointer items-center justify-center rounded-md border-0 bg-background-200 p-0 text-foreground-secondary"
      :title="$t('chat.retryImage')"
      @click="retry"
    >
      <ITablerPhotoOff class="size-4" />
    </button>

    <span v-else-if="failed" class="flex items-center gap-2 text-sm text-foreground-secondary">
      {{ $t('chat.imageUnavailable') }}

      <button
        type="button"
        class="cursor-pointer underline decoration-dotted hover:text-foreground"
        @click="retry"
      >
        {{ $t('chat.retryImage') }}
      </button>
    </span>
  </span>
</template>
