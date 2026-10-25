<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import type { TocItem, VirtualListScrollSource } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import {
  openChat,
  openDraft,
  sendChat,
  setActiveChat,
} from '../../composables/chat/conversations.js'
import {
  activeChat,
  chatContainers,
  chatError,
  chatLoading,
  chatPartial,
  chatParts,
  chatSessions,
  chatStreaming,
} from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from './ChatComposer.vue'
import ChatParts from './ChatParts.vue'
import ChatTocRail from './ChatTocRail.vue'
import ChatUsageBreakdown from './ChatUsageBreakdown.vue'

interface ChatTocEntry {
  id: string
  label: string
  index: number
}

const props = defineProps<{ sessionId?: string; containerId?: string }>()

const router = useRouter()
const { t } = useI18n()

// A session page carries no container, and the open conversation outlives navigation, so the
// container comes from the list unless the open conversation is the one on screen.
const currentContainerId = computed(() => {
  if (props.containerId) {
    return props.containerId
  }

  const listed = chatSessions.value.find((entry) => entry.id === props.sessionId)
  const open = activeChat.value?.session

  return listed?.containerId ?? (open && open.id === props.sessionId ? open.containerId : '')
})

// Wraps through the workspace, so Ctrl+W never lands back on the conversation it left
const switchConversation = () => {
  const siblings = chatSessions.value.filter(
    (entry) => entry.containerId === currentContainerId.value,
  )
  const index = siblings.findIndex((entry) => entry.id === props.sessionId)
  const next = siblings[(index + 1) % siblings.length]

  void router.push(next && next.id !== props.sessionId ? `/sessions/${next.id}` : '/')
}

useHotkey('Mod+W', switchConversation, { preventDefault: true })

const currentModel = computed<ChatModelRef | null>(() => activeChat.value?.session.model ?? null)
// Without an id the page is the empty conversation, which exists only until its first message
const isDraft = computed(() => !props.sessionId)
const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)
const emptyHint = computed(() =>
  !currentModel.value && !modelUnavailable.value ? t('chat.pickModel') : t('chat.empty'),
)

// The streamed reply has no message row yet, so it rides as a synthetic last item: the virtual list then owns every bubble, and its growth keeps the view pinned to the bottom.
const streamingItem = { id: '__streaming__', kind: 'streaming' as const }

const chatItems = computed(() => {
  const messages = activeChat.value?.session.messages ?? []

  return chatStreaming.value ? [...messages, streamingItem] : messages
})

// --- conversation outline rail --------------------------------------------------------------------
// The rail's entries come from the session data (every question, not just the rendered ones); PToc's
// data mode tracks and jumps through the group's `scrollSource`, so nothing scans the DOM.

const group = ref<{ scrollSource: VirtualListScrollSource } | null>(null)

const tocEntries = computed<ChatTocEntry[]>(() => {
  const entries: ChatTocEntry[] = []

  chatItems.value.forEach((item, index) => {
    if (!('kind' in item) && item.role === 'user') {
      entries.push({ id: item.id, label: item.content, index })
    }
  })

  return entries
})

const tocData = computed<TocItem[]>(() =>
  tocEntries.value.map((entry) => ({ id: entry.id, label: entry.label, level: 1 })),
)

// The outline lists only the questions, so its row indexes are remapped onto the list's.
const scrollSource = computed<VirtualListScrollSource | null>(() => {
  const source = group.value?.scrollSource

  if (!source) {
    return null
  }

  const indexes = tocEntries.value.map((entry) => entry.index)

  return {
    getOffsetForIndex: (index) => {
      const itemIndex = indexes[index]

      return itemIndex === undefined ? undefined : source.getOffsetForIndex(itemIndex)
    },
    getScrollOffset: () => source.getScrollOffset(),
    getMaxScrollOffset: () => source.getMaxScrollOffset(),
    scrollToIndex: (index, options) => {
      const itemIndex = indexes[index]

      if (itemIndex !== undefined) {
        source.scrollToIndex(itemIndex, options)
      }
    },
  }
})

// A draft has no title yet, so the header names the workspace it is about to be filed under.
const container = computed(() =>
  chatContainers.value.find((entry) => entry.id === props.containerId),
)
const containerName = useContainerName()
const title = computed(() => {
  const name = container.value

  return activeChat.value?.session.title || (name ? containerName(name) : '') || t('chat.untitled')
})

const open = (id: string | undefined) => {
  if (!id) {
    openDraft(props.containerId)

    return
  }

  // The conversation the first message just started is already open, and reloading it would only
  // flash the loading state over the reply. It still has to be reported: the draft page that
  // started it reported no conversation at all.
  if (activeChat.value?.session.id === id) {
    setActiveChat(id)

    return
  }

  void openChat(id)
}

onMounted(() => open(props.sessionId))
onUnmounted(() => setActiveChat(null))
watch([() => props.sessionId, () => props.containerId], ([id]) => open(id))

// One decimal, so a fast reply does not read as "0s"
const durationText = (ms: number) => t('chat.duration', { seconds: (ms / 1000).toFixed(1) })

const send = async (text: string) => {
  // sendChat clears the box itself, as soon as the message is on its way
  const id = await sendChat(text)

  // The first message creates the conversation, so the empty page has to give the URL up
  if (id && isDraft.value) {
    await router.push(`/sessions/${id}`)
  }
}
</script>

<template>
  <section class="relative h-full min-h-0 flex flex-col">
    <header class="flex shrink-0 items-center gap-2 border-b py-2 px-4">
      <h1
        class="min-w-0 flex-1 flex items-center min-h-8 truncate text-sm font-medium text-foreground"
      >
        {{ title }}
      </h1>
    </header>

    <PNote v-if="isDraft && chatCatalog.error" variant="error" class="mx-2 mt-2">
      {{ errorText(chatCatalog.error) }}
    </PNote>

    <PNote v-else-if="isDraft && modelUnavailable" variant="warning" class="mx-2 mt-2">
      {{ t('chat.noModels') }}

      <template #action>
        <PLinkButton href="/settings">{{ t('chat.configure') }}</PLinkButton>
      </template>
    </PNote>

    <PNote v-if="chatError" variant="error" class="mx-2 mt-2">{{ chatError }}</PNote>

    <p
      v-if="!chatLoading && activeChat && !activeChat.session.messages.length && !chatStreaming"
      class="px-4 py-2 text-sm text-foreground-secondary"
    >
      {{ emptyHint }}
    </p>

    <PBubbleGroup
      ref="group"
      class="min-h-0 flex-1 px-4 pbs-4"
      :data="chatItems"
      data-key="id"
      virtual
      :item-size="96"
      :over-scan="3"
    >
      <template #item="{ item }">
        <PBubble
          v-if="item.kind !== 'streaming'"
          :role="item.role"
          :variant="item.role === 'user' ? 'default' : 'ghost'"
        >
          <ChatParts v-if="item.role === 'assistant'" :parts="item.parts" :content="item.content" />
          <template v-else>{{ item.content }}</template>

          <PNote v-if="item.interrupted" variant="warning" class="mt-2">
            {{ t('chat.interrupted') }}
          </PNote>

          <PNote v-else-if="item.error" variant="error" class="mt-2">
            {{ errorText(item.error) }}
          </PNote>

          <template v-if="item.usage || item.durationMs" #footer>
            <div
              class="flex items-center text-[11px] gap-2 text-foreground-secondary ps-2.5 -mbs-1"
            >
              <PTooltip v-if="item.usage">
                <span>
                  {{
                    $t(
                      'chat.tokens',
                      { count: $n(item.usage.totalTokens, 'tokens') },
                      item.usage.totalTokens,
                    )
                  }}
                </span>

                <template #content>
                  <ChatUsageBreakdown :usage="item.usage" />
                </template>
              </PTooltip>

              <template v-if="item.durationMs">
                <span>·</span>
                <span>{{ durationText(item.durationMs) }}</span>
              </template>
            </div>
          </template>
        </PBubble>

        <PBubble v-else role="assistant" variant="ghost">
          <ChatParts v-if="chatParts.length" :parts="chatParts" :content="chatPartial" streaming />
          <PShimmerText
            v-else
            :text="t('chat.thinking')"
            class="text-foreground-secondary leading-relaxed"
            variant="tonic"
          />
        </PBubble>
      </template>
    </PBubbleGroup>

    <ChatTocRail v-if="tocEntries.length > 1" :data="tocData" :source="scrollSource" />

    <ChatComposer @send="send" />

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />
  </section>
</template>

<style>
.pxd-stick-to-bottom--content {
  --bubble-group-max-width: 960px;
  max-width: var(--bubble-group-max-width);
  margin-inline: auto;
}

.pxd-bubble .pxd-bubble--wrapper {
  max-width: calc(var(--bubble-group-max-width) - 160px);
}
</style>
