<script setup lang="ts">
import type { ChatAnswers, ChatModelRef } from '../../../shared/chat/chat.js'
import type { TocItem, VirtualListScrollSource } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import {
  answerChatQuestion,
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
  chatQuestionnaire,
  chatSessions,
  chatStreaming,
  chatTodos,
} from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from './ChatComposer.vue'
import ChatParts from './ChatParts.vue'
import ChatTocRail from './ChatTocRail.vue'

interface ChatTocEntry {
  id: string
  label: string
  index: number
}

const props = defineProps<{ sessionId?: string; containerId?: string }>()

const router = useRouter()
const { t, d } = useI18n()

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

// An assistant row is stored only when its run finishes, so `createdAt` is already the moment the
// reply was complete.
const completedText = (iso: string) => d(iso, 'messageTime')

// --- plan panel ---------------------------------------------------------------------------------
// A plan with nothing left in it is chrome above the composer. The panel is hidden rather than
// cleared: the record stays in the conversation and in the database, and the next todoList call
// brings it back. An empty list is finished too, which is what removes a cleared plan.
const planFinished = computed(() =>
  chatTodos.value.every((todo) => todo.status === 'completed' || todo.status === 'canceled'),
)

const send = async (text: string) => {
  // sendChat clears the box itself, as soon as the message is on its way
  const id = await sendChat(text)

  // The first message creates the conversation, so the empty page has to give the URL up
  if (id && isDraft.value) {
    await router.push(`/sessions/${id}`)
  }
}

// --- askUser form -------------------------------------------------------------------------------
// The run is blocked on this question, so a second answer for the same request is dropped here
// rather than racing the first one into the main process.

const answering = ref(false)
const questionPanel = ref<HTMLElement | null>(null)
let skipWatcher: MutationObserver | undefined

const answer = async (answers: ChatAnswers) => {
  const pending = chatQuestionnaire.value

  if (!pending || answering.value) {
    return
  }

  answering.value = true

  try {
    await answerChatQuestion(pending.requestId, answers)
  } finally {
    answering.value = false
  }
}

const skippedAnswers = (): ChatAnswers =>
  Object.fromEntries(
    (chatQuestionnaire.value?.questions ?? []).map((question) => [
      question.header,
      { selected: [], freeText: null, skipped: true },
    ]),
  )

/**
 * The X in the component's header skips every question but only changes the component's own state:
 * it never emits `submit`, so the run would wait forever. The placeholder it renders instead is the
 * only signal it gives, so that is what we watch — an unanswered question reaches the model as
 * skipped. A `submit` on skip-all upstream would make this unnecessary.
 */
const watchSkipAll = () => {
  skipWatcher?.disconnect()

  const panel = questionPanel.value

  if (!panel) {
    return
  }

  skipWatcher = new MutationObserver(() => {
    if (!panel.querySelector('.pxd-questionnaire--skipped')) {
      return
    }

    skipWatcher?.disconnect()
    void answer(skippedAnswers())
  })

  skipWatcher.observe(panel, { childList: true, subtree: true })
}

// The panel only exists while a question waits, so the observer follows the question, not the page
watch(
  () => chatQuestionnaire.value?.requestId ?? null,
  (requestId) => {
    if (requestId) {
      watchSkipAll()
    } else {
      skipWatcher?.disconnect()
    }
  },
  { flush: 'post' },
)

// A conversation can open straight into a pending question, and then nothing changes to react to
onMounted(() => {
  if (chatQuestionnaire.value) {
    watchSkipAll()
  }
})

onUnmounted(() => skipWatcher?.disconnect())
</script>

<template>
  <section class="relative h-full min-h-0 flex flex-col" style="--container-max-width: 960px">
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

    <PBubbleGroup
      ref="group"
      class="min-h-0 flex-1 px-4 py-4"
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

          <template v-if="item.role === 'assistant'" #footer>
            <div class="flex items-center text-xs gap-2 text-foreground-secondary -mbs-1 ps-2">
              <span v-if="item.usage">
                {{
                  $t(
                    'chat.tokens',
                    { count: $n(item.usage.totalTokens, 'tokens') },
                    item.usage.totalTokens,
                  )
                }}
              </span>

              <template v-if="item.durationMs">
                <span class="first:hidden">·</span>
                <span>{{ durationText(item.durationMs) }}</span>
              </template>

              <span class="first:hidden">·</span>
              <span>{{ completedText(item.createdAt) }}</span>
            </div>
          </template>
        </PBubble>

        <PBubble v-else role="assistant" variant="ghost">
          <ChatParts v-if="chatParts.length" :parts="chatParts" :content="chatPartial" streaming />
          <PShimmerText
            v-else
            :text="t('chat.thinking')"
            class="text-foreground-secondary"
            variant="tonic"
          />
        </PBubble>
      </template>
    </PBubbleGroup>

    <!-- <ChatTocRail v-if="tocEntries.length > 1" :data="tocData" :source="scrollSource" /> -->

    <div class="max-w-[980px] flex flex-col px-2 pbe-2 gap-2 mx-auto w-full">
      <section
        v-if="chatTodos.length && !planFinished"
        class="shrink-0 px-2"
        role="region"
        :aria-label="t('chat.todos.title')"
      >
        <PTodoList readonly size="md" :options="chatTodos" :title="t('chat.todos.title')" />
      </section>

      <section
        v-if="chatQuestionnaire"
        ref="questionPanel"
        class="shrink-0 px-2"
        role="region"
        :aria-label="t('chat.questionnaire.title')"
      >
        <PQuestionnaire :data="chatQuestionnaire.questions" @submit="answer" />
      </section>

      <ChatComposer @send="send" />
    </div>

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />
  </section>
</template>

<style>
.pxd-stick-to-bottom--content {
  max-width: var(--container-max-width);
  margin-inline: auto;
}

.pxd-bubble .pxd-bubble--wrapper {
  max-width: calc(var(--container-max-width) - 120px);
}
</style>
