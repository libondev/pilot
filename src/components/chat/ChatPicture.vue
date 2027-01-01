<script setup lang="ts">
import type { ChatPicture as ChatPictureData } from '../../../shared/chat/chat.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { useIntersectionObserver } from 'pxd/composables/use-intersection-observer'
import { isNil } from 'pxd/utils/is'
import { computed, onMounted, shallowRef, watch } from 'vue'
import ITablerCopy from '~icons/tabler/copy'
import ITablerDownload from '~icons/tabler/download'
import ITablerPhotoOff from '~icons/tabler/photo-off'
import { attachmentSrc } from '../../composables/chat/attachments.js'
import { useImageViewer } from '../../composables/chat/image-viewer.js'
import { imageLoader, thumbLoader } from '../../composables/chat/images.js'
import { electronApi as api } from '../../ipc/electron-api.js'

const props = defineProps<{
  /** A stored picture: the bytes are read by part id and retried while the run is still writing the row. */
  messageId?: string
  image?: ChatPictureData
  src?: string
  alt?: string
  layout?: 'thumb' | 'inline' | 'fill'
  /** Save and copy on hover, for a picture a person keeps. */
  actions?: boolean
  openWith?: () => void
  /** A local picture read through the main process; takes precedence over `src`. */
  filePath?: string
  connectionId?: ConnectionId
}>()

const { t } = useI18n()
const openImageViewer = useImageViewer()

const layer = computed(() => props.layout ?? 'inline')
const thumb = computed(() => layer.value === 'thumb')
const fill = computed(() => layer.value === 'fill')
const stored = computed(() => !isNil(props.messageId) && !isNil(props.image))

const shown = shallowRef('')
const failed = shallowRef(false)
const rootEl = shallowRef<HTMLElement>()
const observeTarget = shallowRef<HTMLElement>()

// One counter, not a cleanup: a retry cancels the read it replaces even when nothing else changed
let generation = 0
let shownIdentity = ''
let nearViewport = false

const settle = async (current: number, request: Promise<string | null | undefined>) => {
  const value = await request.catch(() => null)

  if (current !== generation) {
    return
  }

  if (value) {
    shown.value = value
  } else {
    failed.value = true
  }
}

const read = () => {
  const current = (generation += 1)

  failed.value = false

  if (props.filePath) {
    shownIdentity = ''
    shown.value = ''
    void settle(
      current,
      Promise.resolve(api?.files.image(props.filePath, props.connectionId)).then((image) =>
        image ? attachmentSrc(image) : null,
      ),
    )

    return
  }

  if (!props.messageId || !props.image) {
    shownIdentity = ''
    shown.value = props.src ?? ''

    return
  }

  const identity = `${props.image.id}:${props.layout ?? 'inline'}`

  // A fork copies the picture under a new message id; the bytes are the same, so the shown copy
  // stays on screen until the read for the new key resolves instead of flashing the placeholder.
  if (identity !== shownIdentity) {
    shownIdentity = identity
    shown.value = ''
  }

  const load = thumb.value ? thumbLoader : imageLoader

  void settle(current, load(props.messageId, props.image)())
}

// Off-screen pictures must not read the bytes: a long conversation carries many of them, and each
// read decodes and re-encodes on the main process. The read starts once the picture approaches the view.
useIntersectionObserver(
  observeTarget,
  (items) => {
    if (!items.some(({ entry }) => entry.isIntersecting)) {
      return
    }

    observeTarget.value = undefined
    nearViewport = true
    read()
  },
  { rootMargin: '400px' },
)

onMounted(() => {
  const element = rootEl.value

  if (!element) {
    return
  }

  if (typeof IntersectionObserver === 'undefined') {
    nearViewport = true
    read()

    return
  }

  observeTarget.value = element
})

// Field by field: a run event rebuilds every part object, and a new object alone must not reload
watch(
  [
    () => props.messageId,
    () => props.image?.id,
    () => props.image?.data,
    () => props.src,
    () => props.layout,
    () => props.filePath,
    () => props.connectionId,
  ],
  () => {
    if (nearViewport) {
      read()
    }
  },
  { immediate: true },
)

const retry = () => {
  shownIdentity = ''
  shown.value = ''
  read()
}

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

const focusClass = 'appearance-none overflow-hidden bg-transparent p-0 outline-none self-focus-ring'

const rootClass = computed(() => {
  if (thumb.value) {
    return 'group/image relative'
  }

  if (fill.value) {
    return 'group/image relative flex aspect-video bg-background-200 h-64 max-w-full items-center'
  }

  return 'group/image relative inline-flex max-w-full align-bottom'
})

const buttonClass = computed(() => {
  if (fill.value) {
    return ['block size-full cursor-zoom-in rounded-lg border-0', focusClass]
  }

  return ['block max-w-48 shrink-0 cursor-zoom-in rounded-md border-0', focusClass]
})

const imageClass = computed(() => {
  if (thumb.value) {
    return 'block size-full object-cover border rounded-md overflow-hidden'
  }

  if (fill.value) {
    return 'block size-full bg-background-200 object-contain rounded-lg border'
  }

  return 'block h-auto max-h-64 w-auto max-w-full object-contain'
})

const placeholderClass = computed(() => (fill.value ? 'size-full' : 'size-48'))
</script>

<template>
  <div ref="rootEl" :class="rootClass" data-chat-find-skip>
    <template v-if="thumb">
      <img
        v-if="shown && !failed"
        :src="shown"
        :alt="alt ?? ''"
        loading="lazy"
        referrerpolicy="no-referrer"
        :class="imageClass"
        @error="failed = true"
      />

      <span
        v-else
        class="flex size-full items-center justify-center rounded-md bg-background-200 text-foreground-secondary"
        :class="{ 'animate-pulse motion-reduced:animate-none!': !failed }"
      >
        <ITablerPhotoOff v-if="failed" class="size-4" />
      </span>
    </template>

    <template v-else>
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
        class="block animate-pulse motion-reduced:animate-none! rounded-md bg-background-200"
        :class="placeholderClass"
      />

      <div
        v-if="actions && stored && shown"
        class="end-2 top-2 absolute flex gap-1 opacity-0 transition-opacity motion-reduced:transition-none group-hover/image:opacity-100 focus-within:opacity-100"
      >
        <PButton icon-only size="xxs" shape="rounded" :title="t('chat.saveImage')" @click="save">
          <ITablerDownload />
        </PButton>

        <PButton icon-only size="xxs" shape="rounded" :title="t('chat.copyImage')" @click="copy">
          <ITablerCopy />
        </PButton>
      </div>
    </template>
  </div>
</template>
