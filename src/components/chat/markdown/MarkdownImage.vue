<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { containerRootsOf } from '../../../composables/chat/state.js'
import { useMarkdownContainer, useMarkdownStreaming } from '../../../contexts/markdown.js'
import ChatPicture from '../ChatPicture.vue'
import { fileTargetOf } from './file-link.js'

const props = defineProps<{ src?: string; alt?: string }>()

const streaming = useMarkdownStreaming()
const containerId = useMarkdownContainer()
const shown = shallowRef('')

let timer: ReturnType<typeof setTimeout> | undefined

// A link is not a request to fetch anything: loading it would tell that host the user is reading
// this conversation, so a remote picture waits for a click. Inline data never leaves.
const roots = computed(() => containerRootsOf(containerId?.value))
const file = computed(() => fileTargetOf(shown.value, roots.value))
const remote = computed(() => /^https?:\/\//i.test(shown.value))
const allowedSrc = shallowRef('')
const blocked = computed(() => remote.value && allowedSrc.value !== shown.value)

// A URL arrives a character at a time while streaming; every prefix would fail to load
watch(
  () => props.src,
  (value) => {
    clearTimeout(timer)

    if (!streaming.value) {
      shown.value = value ?? ''

      return
    }

    timer = setTimeout(() => {
      shown.value = value ?? ''
    }, 200)
  },
  { immediate: true },
)

// The reply ends on the last character of the URL, so waiting out the debounce buys nothing
watch(
  () => streaming.value,
  (value) => {
    if (!value) {
      clearTimeout(timer)
      shown.value = props.src ?? ''
    }
  },
)

onUnmounted(() => clearTimeout(timer))
</script>

<template>
  <ChatPicture
    v-if="file || (shown && !blocked)"
    :src="file ? undefined : shown"
    :file-path="file?.path"
    :connection-id="file?.connectionId"
    :alt="alt"
    class="not-first:mbs-2 not-last:mbe-2"
  />

  <button
    v-else-if="shown"
    type="button"
    class="not-first:mbs-2 not-last:mbe-2 inline-flex items-center gap-1 rounded-md border bg-background-100 px-2 py-1 text-xs text-foreground-secondary hover:bg-background-200"
    @click="allowedSrc = shown"
  >
    {{ $t('chat.loadRemoteImage') }}
  </button>
</template>
