<script setup lang="ts">
import { computed } from 'vue'
import { containerRootsOf } from '../../../composables/chat/state.js'
import { useChatSessionContext } from '../../../contexts/chat-session.js'
import { usePanesContext } from '../../../contexts/panes.js'
import { linkTargetOf } from './link-target.js'

const props = defineProps<{ href?: unknown }>()

const chat = useChatSessionContext()
const { panel, browser } = usePanesContext()

// Comark passes a node's `href` attribute to the component, and a code span hands one in directly.
const href = computed(() => (typeof props.href === 'string' ? props.href : ''))

const roots = computed(() => containerRootsOf(chat.chat.value?.session.containerId))

// A real href keeps the anchor focusable and copyable; a click still routes to the panel instead.
const target = computed(() => linkTargetOf(href.value, roots.value))

const open = async (event: MouseEvent) => {
  const value = target.value

  if (value?.kind === 'file') {
    event.preventDefault()
    panel.open({
      kind: 'file',
      path: value.path,
      ...(value.connectionId ? { connectionId: value.connectionId } : {}),
      line: value.line,
      column: value.column,
    })

    return
  }

  if (value?.kind !== 'url') {
    return
  }

  event.preventDefault()

  // The page belongs to the panel, not to the conversation: a page the agent is on keeps its place
  const state = await browser.go(value.url, { own: true })

  if (state?.active) {
    panel.open({ kind: 'browser', tab: state.active })
  }
}
</script>

<template>
  <a class="outline-none self-focus-ring rounded-sm" :href="target?.href" @click="open"><slot /></a>
</template>
