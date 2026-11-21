<script setup lang="ts">
import type { MarkdownNode } from './node.js'
import { computed } from 'vue'
import { chatContainers } from '../../../composables/chat/state.js'
import { useChatSessionContext } from '../../../contexts/chat-session.js'
import { usePanesContext } from '../../../contexts/panes.js'
import { electronApi } from '../../../ipc/electron-api.js'
import { linkFilePath } from './file-link.js'

const props = defineProps<{ __node?: MarkdownNode }>()

const chat = useChatSessionContext()
const { panel } = usePanesContext()

const href = computed(() => {
  const value = props.__node?.[1]?.href
  return typeof value === 'string' ? value : ''
})

const roots = computed(
  () =>
    chatContainers.value.find((entry) => entry.id === chat.chat.value?.session.containerId)
      ?.roots ?? [],
)

const path = computed(() => linkFilePath(href.value, roots.value))

// A page the answer cites is read beside the conversation, in Pilot's own browser. Only http and
// https are pages that browser shows: a "mailto:" or an anchor is neither a file nor a page here.
const url = computed(() => {
  if (path.value) {
    return ''
  }

  try {
    const parsed = new URL(href.value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : ''
  } catch {
    return ''
  }
})

const open = async (event: MouseEvent) => {
  if (path.value) {
    event.preventDefault()
    panel.open({ kind: 'file', path: path.value })

    return
  }

  if (!url.value || !electronApi?.browser) {
    return
  }

  event.preventDefault()

  // The page belongs to the panel, not to the conversation: a page the agent is on keeps its place
  const state = await electronApi.browser.go(url.value, { own: true })

  panel.open({ kind: 'browser', tab: state.active ?? '' })
}
</script>

<template>
  <a @click="open"><slot /></a>
</template>
