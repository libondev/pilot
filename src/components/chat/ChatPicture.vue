<script setup lang="ts">
import type { ChatPicture as ChatPictureData } from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'
import ITablerCopy from '~icons/tabler/copy'
import ITablerDownload from '~icons/tabler/download'
import ITablerPhotoOff from '~icons/tabler/photo-off'
import { openImageViewer } from '../../composables/chat/image-viewer.js'
import { imageLoader, thumbLoader } from '../../composables/chat/images.js'
import { electronApi as api } from '../../ipc/electron-api.js'

const props = defineProps<{
  /** A stored picture: the bytes are read by part id and retried while the run is still writing the row. */
  messageId?: string
  image?: ChatPictureData
  /** A picture already at hand, such as the inline data URL markdown carries. */
  src?: string
  alt?: string
  /** `thumb` fills the box it is given, `inline` keeps the reply's height cap, `answer` its own size. */
  layout?: 'thumb' | 'inline' | 'answer'
  /** Save and copy on hover, for a picture a person keeps. */
  actions?: boolean
  openWith?: () => void
}>()

const { t } = useI18n()

const layer = computed(() => props.layout ?? 'inline')
const thumb = computed(() => layer.value === 'thumb')
const stored = computed(() => props.messageId !== undefined && props.image !== undefined)

const shown = ref('')
const failed = ref(false)

// One counter, not a cleanup: a retry cancels the read it replaces even when nothing else changed
let generation = 0

const read = () => {
  failed.value = false

  if (!props.messageId || !props.image) {
    shown.value = props.src ?? ''

    return
  }

  const current = (generation += 1)

  shown.value = ''

  const load = thumb.value ? thumbLoader : imageLoader

  void load(props.messageId, props.image)().then(
    (value) => {
      if (current === generation) {
        shown.value = value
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
watch(
  [
    () => props.messageId,
    () => props.image?.id,
    () => props.image?.data,
    () => props.src,
    () => props.layout,
  ],
  read,
  { immediate: true },
)

const retry = () => read()

const open = () => {
  if (props.openWith) {
    props.openWith()

    return
  }

  if (shown.value) {
    void openImageViewer([{ src: shown.value, alt: props.alt }], 0)
  }
}

const save = () =>
  props.messageId && props.image
    ? api?.chat.saveImage(props.messageId, props.image.id).catch(() => false)
    : undefined

const copy = () =>
  props.messageId && props.image
    ? api?.chat.copyImage(props.messageId, props.image.id).catch(() => false)
    : undefined

const rootClass = computed(() =>
  thumb.value
    ? 'group/image relative block'
    : 'group/image relative inline-block max-w-full align-bottom',
)

const buttonClass = computed(() =>
  thumb.value
    ? 'block max-w-48 size-full cursor-zoom-in appearance-none overflow-hidden rounded-md border-0 bg-transparent p-0 outline-none self-focus-ring'
    : 'block max-w-48 shrink-0 cursor-zoom-in appearance-none overflow-hidden rounded-md border-0 bg-transparent p-0 outline-none self-focus-ring',
)

const imageClass = computed(() => {
  if (thumb.value) {
    return 'block size-full object-cover border rounded-md overflow-hidden'
  }

  return layer.value === 'answer'
    ? 'block h-auto w-auto max-w-full object-contain'
    : 'block h-auto max-h-60 w-auto max-w-full object-contain'
})
</script>

<template>
  <span :class="rootClass">
    <button v-if="shown && !failed" type="button" :class="buttonClass" @click="open">
      <img
        :src="shown"
        :alt="alt ?? ''"
        loading="lazy"
        referrerpolicy="no-referrer"
        :class="imageClass"
        @error="failed = true"
      />
    </button>

    <button
      v-else-if="failed && thumb"
      type="button"
      class="flex size-full cursor-pointer items-center justify-center rounded-md border-0 bg-background-200 p-0 text-foreground-secondary"
      :title="t('chat.retryImage')"
      @click="retry"
    >
      <ITablerPhotoOff class="size-4" />
    </button>

    <span v-else-if="failed" class="flex items-center gap-2 text-sm text-foreground-secondary">
      {{ t('chat.imageUnavailable') }}

      <button
        type="button"
        class="cursor-pointer underline decoration-dotted hover:text-foreground"
        @click="retry"
      >
        {{ t('chat.retryImage') }}
      </button>
    </span>

    <span
      v-else
      class="block animate-pulse rounded-md bg-background-200"
      :class="thumb ? 'size-20' : 'size-48'"
    />

    <div
      v-if="actions && stored && shown"
      class="end-2 top-2 absolute flex gap-1 opacity-0 transition-opacity group-hover/image:opacity-100 focus-within:opacity-100"
    >
      <PButton icon-only size="xxs" shape="rounded" :title="t('chat.saveImage')" @click="save">
        <ITablerDownload />
      </PButton>

      <PButton icon-only size="xxs" shape="rounded" :title="t('chat.copyImage')" @click="copy">
        <ITablerCopy />
      </PButton>
    </div>
  </span>
</template>
