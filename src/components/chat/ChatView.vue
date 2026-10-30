<script setup lang="ts">
import type { ChatAnswers, ChatLimitDecision } from '../../../shared/chat/chat.js'
import type { TocItem, VirtualListScrollSource } from 'pxd'
import type { BubbleGroup } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import { chatContainers, chatSessions, requestError } from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from './ChatComposer.vue'
import ChatParts from './ChatParts.vue'
import ChatTocRail from './ChatTocRail.vue'

interface ChatTocEntry {
  id: string
  label: string
  index: number
}

const props = defineProps<{ sessionId?: string }>()

// The conversation this page shows; its children read the same instance through the context. The
// pieces it renders are taken apart here, so the template reads them like the module state it had.
const chat = provideChatSession()
const {
  chat: activeChat,
  streaming: chatStreaming,
  parts: chatParts,
  partial: chatPartial,
  approval: chatApproval,
  pause: chatPause,
  todos: chatTodos,
  questionnaire: chatQuestionnaire,
  loading: chatLoading,
  error: chatError,
  draft: isDraft,
} = chat

// The conversation's own failure first, then one from a list-level action, which has no other place
const bannerError = computed(() => chatError.value || requestError.value)

const router = useRouter()
const { t, d } = useI18n()

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()

// The sidebar knows every stored conversation; a draft is only in the open instance, which is why
// the container falls back to it when the list has nothing yet.
const currentContainerId = computed(() => {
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

const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)

// The streamed reply has no message row yet, so it rides as a synthetic last item: the virtual list then owns every bubble, and its growth keeps the view pinned to the bottom.
const streamingItem = { id: '__streaming__', kind: 'streaming' as const }

const chatItems = computed(() => {
  const messages = activeChat.value?.session.messages ?? []

  return chatStreaming.value ? [...messages, streamingItem] : messages
})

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
  const source = bubbleGroupRef.value?.scrollSource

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

// A draft has no title yet, so the header names the workspace it is about to be filed under. Reading
// it from the resolved id rather than the prop keeps that working on a session page too.
const container = computed(() =>
  chatContainers.value.find((entry) => entry.id === currentContainerId.value),
)
const containerName = useContainerName()
const title = computed(() => {
  const name = container.value

  return activeChat.value?.session.title || (name ? containerName(name) : '') || t('chat.untitled')
})

const open = (id: string | undefined) => {
  // Without an id the page has nothing to show: the router sends every new conversation to its draft
  if (!id) {
    return
  }

  // The conversation the first message just started is already open, and reloading it would only
  // flash the loading state over the reply. It still has to be reported: the route named it while
  // the instance was still empty.
  if (activeChat.value?.session.id === id) {
    chat.adopt(id)
    void chat.revalidate(id)

    return
  }

  void chat.open(id)
}

const durationText = (ms: number) => t('chat.duration', { seconds: (ms / 1000).toFixed(1) })

const completedText = (iso: string) => {
  const at = new Date(iso)
  const format =
    at.getFullYear() === new Date().getFullYear() ? 'messageTimeThisYear' : 'messageTime'

  return d(at, format)
}

// --- plan panel ---------------------------------------------------------------------------------
// A plan with nothing left in it is chrome above the composer. The panel is hidden rather than
// cleared: the record stays in the conversation and in the database, and the next todoList call
// brings it back. An empty list is finished too, which is what removes a cleared plan.
const planFinished = computed(() =>
  chatTodos.value.every((todo) => todo.status === 'completed' || todo.status === 'canceled'),
)

// The URL already names this conversation, so its first message only fills the page it is on
const send = (text: string) => {
  void chat.send(text)
}

// --- askUser form -------------------------------------------------------------------------------
// The run is blocked on this question, so a second answer for the same request is dropped here
// rather than racing the first one into the main process.

const answering = ref(false)

const answer = async (answers: ChatAnswers) => {
  const pending = chatQuestionnaire.value

  if (!pending || answering.value) {
    return
  }

  answering.value = true

  try {
    await chat.answerQuestion(pending.requestId, answers)
  } finally {
    answering.value = false
  }
}

// --- regenerate and edit -------------------------------------------------------------------------

// Only the last reply can be regenerated and only a prompt edited: both cut the conversation, and a
// reply in flight would be cut by a run the main process is still holding.
const lastReplyId = computed(() => {
  if (chatStreaming.value) {
    return undefined
  }

  const last = chatItems.value.at(-1)

  return last && !('kind' in last) && last.role === 'assistant' ? last.id : undefined
})

const lastPromptId = computed(() => {
  if (chatStreaming.value) {
    return undefined
  }

  return chatItems.value.findLast((item) => !('kind' in item) && item.role === 'user')?.id
})

const regenerating = ref(false)

const regenerate = (messageId: string) => {
  const sessionId = activeChat.value?.session.id

  if (!sessionId || regenerating.value || messageId !== lastReplyId.value) {
    return
  }

  regenerating.value = true
  void chat.regenerate().finally(() => {
    regenerating.value = false
  })
}

// A fork copies the conversation up to this message and opens the copy; the original stays as it is
const forkingSeq = ref<number | undefined>()

const fork = async (seq: number) => {
  const sessionId = activeChat.value?.session.id

  if (!sessionId || forkingSeq.value !== undefined) {
    return
  }

  forkingSeq.value = seq
  const newId = await chat.duplicate(seq)
  forkingSeq.value = undefined

  if (newId) {
    await router.push(`/sessions/${newId}`)
  }
}

// Rollback cuts everything after a prompt; the prompt goes back into the box afterwards
const rollbackTarget = ref<{ id: string; content: string } | undefined>()
const rollingBack = ref(false)

const applyRollback = async () => {
  const target = rollbackTarget.value
  const sessionId = activeChat.value?.session.id

  if (!target || !sessionId || rollingBack.value) {
    return
  }

  rollingBack.value = true

  try {
    await chat.rollback(target.id)
    rollbackTarget.value = undefined
    chat.dropEdit()
    chat.setComposer(target.content)
  } finally {
    rollingBack.value = false
  }
}

// --- refresh context -----------------------------------------------------------------------------
// Dropping the frozen prompt and tool list only shifts the rebuild to the next send, so it must
// not race a run the main process is still holding

const refreshConfirm = ref(false)
const refreshing = ref(false)

const applyRefresh = async () => {
  const sessionId = activeChat.value?.session.id

  if (!sessionId || refreshing.value) {
    return
  }

  refreshing.value = true

  try {
    await chat.refreshContext()
    refreshConfirm.value = false
  } finally {
    refreshing.value = false
  }
}

// --- tool budget ---------------------------------------------------------------------------------

// The run is waiting on this answer, so a second click is dropped here instead of racing the first
const limitAnswering = ref(false)

const answerLimit = async (decision: ChatLimitDecision) => {
  const pending = chatPause.value

  if (!pending || limitAnswering.value) {
    return
  }

  limitAnswering.value = true

  try {
    await chat.answerLimit(pending.requestId, decision)
  } finally {
    limitAnswering.value = false
  }
}

watch(
  () => props.sessionId,
  (id) => {
    bubbleGroupRef.value?.forceStickToBottom()

    open(id)
  },
)

onMounted(() => {
  open(props.sessionId)
})
</script>

<template>
  <section class="relative h-full min-h-0 flex flex-col">
    <header class="flex shrink-0 items-center gap-2 border-b py-2 px-4">
      <h1
        class="min-w-0 flex-1 flex items-center min-h-8 truncate text-sm font-medium text-foreground"
      >
        {{ title }}
      </h1>

      <PButton
        v-if="!isDraft"
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :disabled="chatStreaming"
        :title="t('chat.refreshContext.title')"
        @click="refreshConfirm = true"
      >
        <ITablerReload />
      </PButton>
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

    <PNote v-if="bannerError" variant="error" class="mx-2 mt-2">{{ bannerError }}</PNote>

    <PBubbleGroup
      ref="bubbleGroupRef"
      virtual
      class="min-h-0 flex-1 ps-7 pe-4 py-4 scrollbar-gutter-stable"
      data-key="id"
      :over-scan="3"
      :item-size="78"
      :data="chatItems"
    >
      <template #item="{ item }">
        <PBubble v-if="item.kind === 'streaming'" role="assistant" variant="ghost">
          <ChatParts
            v-if="chatParts.length"
            :parts="chatParts"
            :content="chatPartial"
            :approval="chatApproval"
            streaming
          />
          <PShimmerText
            v-else
            variant="tonic"
            :text="t('chat.thinking')"
            class="text-foreground-secondary"
          />
        </PBubble>

        <PBubble v-else :role="item.role" :variant="item.role === 'user' ? 'default' : 'ghost'">
          <ChatParts v-if="item.role === 'assistant'" :parts="item.parts" :content="item.content" />

          <template v-else>{{ item.content }}</template>

          <PNote v-if="item.interrupted" variant="warning" class="not-first:mbs-2">
            {{ t('chat.interrupted') }}
          </PNote>

          <PNote v-else-if="item.error" variant="error" class="not-first:mbs-2">
            {{ errorText(item.error) }}
          </PNote>

          <template v-if="item.role === 'assistant'" #footer>
            <div class="flex items-center gap-1 text-foreground-secondary ps-1.5 -mbs-2">
              <PCopyButton
                v-if="!item.error"
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :text="item.content"
                :title="t('chat.copy')"
              />

              <PButton
                v-if="lastReplyId === item.id"
                icon
                size="xxs"
                variant="ghost"
                :disabled="regenerating"
                :title="t('chat.regenerate')"
                @click="regenerate(item.id)"
              >
                <ITablerRefresh class="text-gray-900" />
              </PButton>

              <PButton
                v-if="!item.error"
                icon
                size="xxs"
                variant="ghost"
                :disabled="forkingSeq !== undefined"
                :title="t('chat.fork')"
                @click="fork(item.seq)"
              >
                <ITablerGitFork class="text-gray-900" />
              </PButton>

              <span v-if="item.usage?.totalTokens">
                {{
                  $t(
                    'chat.tokens',
                    { count: $n(item.usage.totalTokens, 'tokens') },
                    item.usage.totalTokens,
                  )
                }}
              </span>

              <template v-if="item.durationMs">
                <span class="first:hidden mx-1">·</span>
                <span>{{ durationText(item.durationMs) }}</span>
              </template>

              <span class="first:hidden mx-1">·</span>
              <span>{{ completedText(item.createdAt) }}</span>
            </div>
          </template>

          <template v-else-if="item.role === 'user'" #footer>
            <PButton
              v-if="!chatStreaming"
              icon
              size="xxs"
              variant="ghost"
              class="text-gray-900"
              :disabled="rollingBack"
              :title="t('chat.rollback')"
              @click="rollbackTarget = { id: item.id, content: item.content }"
            >
              <ITablerArrowBackUp />
            </PButton>

            <PButton
              v-if="lastPromptId === item.id"
              icon
              size="xxs"
              variant="ghost"
              class="text-gray-900"
              :title="t('chat.editMessage')"
              @click="chat.beginEdit(item.id, item.content)"
            >
              <ITablerPencil />
            </PButton>

            <PCopyButton
              icon
              size="xxs"
              variant="ghost"
              class="text-gray-900"
              :text="item.content"
              :title="t('chat.copy')"
            />
          </template>
        </PBubble>
      </template>
    </PBubbleGroup>

    <ChatTocRail v-if="tocEntries.length > 1" :data="tocData" :source="scrollSource" />

    <div class="max-w-[980px] flex flex-col px-2 pbe-2 gap-2 mx-auto w-full">
      <section
        v-if="chatTodos.length && !planFinished"
        class="shrink-0 px-2"
        role="region"
        :aria-label="t('chat.todos.title')"
      >
        <PTodoList readonly :options="chatTodos" :title="t('chat.todos.title')" />
      </section>

      <section
        v-if="chatQuestionnaire"
        class="shrink-0 px-2"
        role="region"
        :aria-label="t('chat.questionnaire.title')"
      >
        <PQuestionnaire :data="chatQuestionnaire.questions" @submit="answer" />
      </section>

      <ChatComposer @send="send" @cancel-edit="chat.cancelEdit" />
    </div>

    <PModal
      :model-value="Boolean(chatPause)"
      :title="t('chat.pause.title')"
      :subtitle="t('chat.pause.extensions', { left: chatPause?.extensionsLeft })"
      :closeable="false"
      :close-on-press-escape="false"
      :close-on-click-overlay="false"
      width="420px"
    >
      <div v-if="chatPause" class="text-sm">
        {{
          t(chatPause.reason === 'calls' ? 'chat.pause.calls' : 'chat.pause.rounds', {
            used: chatPause.used,
            limit: chatPause.limit,
          })
        }}
      </div>

      <template #footer>
        <PButton class="text-red-900" :disabled="limitAnswering" @click="answerLimit('stop')">
          {{ t('chat.pause.stop') }}
        </PButton>

        <PButton variant="primary" :disabled="limitAnswering" @click="answerLimit('continue')">
          {{ t('chat.pause.continue') }}
        </PButton>
      </template>
    </PModal>

    <PModal
      width="440px"
      :model-value="Boolean(rollbackTarget)"
      :title="t('chat.rollbackConfirm.title')"
      :subtitle="t('chat.rollbackConfirm.description')"
      @update:model-value="rollbackTarget = undefined"
    >
      <template #footer>
        <PButton :disabled="rollingBack" @click="rollbackTarget = undefined">
          {{ t('chat.rollbackConfirm.cancel') }}
        </PButton>

        <div class="space-x-2">
          <PButton variant="primary" :disabled="rollingBack" @click="applyRollback">
            {{ t('chat.rollbackConfirm.confirm') }}
          </PButton>
        </div>
      </template>
    </PModal>

    <PModal
      width="440px"
      :model-value="refreshConfirm"
      :title="t('chat.refreshContext.title')"
      :subtitle="t('chat.refreshContext.description')"
      @update:model-value="refreshConfirm = false"
    >
      <template #footer>
        <PButton :disabled="refreshing" @click="refreshConfirm = false">
          {{ t('chat.refreshContext.cancel') }}
        </PButton>

        <div class="space-x-2">
          <PButton variant="primary" :disabled="refreshing" @click="applyRefresh">
            {{ t('chat.refreshContext.confirm') }}
          </PButton>
        </div>
      </template>
    </PModal>

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />
  </section>
</template>

<style>
.pxd-stick-to-bottom--content {
  --container-max-width: 960px;
  max-width: var(--container-max-width);
  margin-inline: auto;
}

[data-role='assistant'] .pxd-bubble--content,
[data-role='assistant'] .pxd-bubble--wrapper {
  width: 100%;
}
</style>
