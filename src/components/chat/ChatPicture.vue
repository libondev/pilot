<script setup lang="ts">
import type { ChatPicture as ChatPictureData } from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { computed, ref, watch } from 'vue'
import ITablerCopy from '~icons/tabler/copy'
import ITablerDownload from '~icons/tabler/download'
import ITablerPhotoOff from '~icons/tabler/photo-off'
import { useImageViewer } from '../../composables/chat/image-viewer.js'
import { imageLoader, thumbLoader } from '../../composables/chat/images.js'
import { electronApi as api } from '../../ipc/electron-api.js'

const props = defineProps<{
  /** A stored picture: the bytes are read by part id and retried while the run is still writing the row. */
  messageId?: string
  image?: ChatPictureData
  /** A picture already at hand, such as the inline data URL markdown carries. */
  src?: string
  alt?: string
  /** `thumb` fills the box it is given, `inline` keeps the reply's height cap, `fill` is the gallery's
   * main picture, as large as the reply column allows. */
  layout?: 'thumb' | 'inline' | 'fill'
  /** In a strip: the one the gallery's main view is showing. */
  selected?: boolean
  /** Save and copy on hover, for a picture a person keeps. */
  actions?: boolean
  openWith?: () => void
}>()

const { t } = useI18n()
const openImageViewer = useImageViewer()

const layer = computed(() => props.layout ?? 'inline')
const thumb = computed(() => layer.value === 'thumb')
const fill = computed(() => layer.value === 'fill')
const stored = computed(() => !isNil(props.messageId) && !isNil(props.image))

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

const focusClass =
  'appearance-none overflow-hidden bg-transparent p-0 outline-none self-focus-ring'

const rootClass = computed(() => {
  if (thumb.value) {
    return 'group/image relative block'
  }

  if (fill.value) {
    return 'group/image relative flex h-64 max-w-full items-center'
  }

  return 'group/image relative inline-block max-w-full align-bottom'
})

const buttonClass = computed(() => {
  if (thumb.value) {
    return [
      'block size-full cursor-pointer rounded-md border-0',
      focusClass,
      props.selected ? 'ring-2 ring-blue-500 ring-inset' : '',
    ]
  }

  if (fill.value) {
    return ['flex h-full max-w-full items-center cursor-zoom-in rounded-lg border-0', focusClass]
  }

  return ['block max-w-48 shrink-0 cursor-zoom-in rounded-md border-0', focusClass]
})

const imageClass = computed(() => {
  if (thumb.value) {
    return 'block size-full object-cover border rounded-md overflow-hidden'
  }

  if (fill.value) {
    return 'block max-h-full w-auto max-w-full object-contain rounded-lg'
  }

  return 'block h-auto max-h-64 w-auto max-w-full object-contain'
})

const placeholderClass = computed(() => {
  if (thumb.value) {
    return 'size-full'
  }

  return fill.value ? 'h-full w-64' : 'size-48'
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
      :class="placeholderClass"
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
