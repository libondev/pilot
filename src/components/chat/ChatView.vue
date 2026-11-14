<script setup lang="ts">
import type {
  ChatMessage,
  ChatPart,
  ChatRollbackOutcome,
  ChatRollbackRestore,
} from '../../../shared/chat/chat.js'
import type { BubbleGroup, TocItem, VirtualListScrollSource } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ITablerChevronLeft from '~icons/tabler/chevron-left'
import ITablerChevronRight from '~icons/tabler/chevron-right'
import ITablerDownload from '~icons/tabler/download'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import ITablerUpload from '~icons/tabler/upload'
import { imagesOf } from '../../../shared/chat/chat.js'
import { isAttachableImage } from '../../composables/chat/attachments.js'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import { renameChatSession, setChatArchived } from '../../composables/chat/conversations.js'
import { bindImageViewer, imageViewerItems } from '../../composables/chat/image-viewer.js'
import {
  chatContainers,
  chatSessions,
  requestError,
  sessions,
} from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import ChatComposer from './ChatComposer.vue'
import ChatImageChips from './ChatImageChips.vue'
import ChatParts from './ChatParts.vue'
import ChatRefreshContextDialog from './ChatRefreshContextDialog.vue'
import ChatRollbackDialog from './ChatRollbackDialog.vue'
import ChatRunPanels from './ChatRunPanels.vue'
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
  replyId: chatReplyId,
  loading: chatLoading,
  error: chatError,
  draft: isDraft,
  editing: composerEditing,
} = chat

// The conversation's own failure first, then one from a list-level action, which has no other place.
const bannerError = computed(
  () =>
    chatError.value ||
    (activeChat.value?.error ? errorText(activeChat.value.error) : '') ||
    rollbackFailure.value ||
    requestError.value,
)

const router = useRouter()
const { t, d } = useI18n()

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()
const composerRef = ref<InstanceType<typeof ChatComposer>>()

// An archived conversation is read-only: no composer, no action that cuts or extends it
const archived = computed(
  () => sessions.value.find((entry) => entry.id === props.sessionId)?.archived ?? false,
)

const restoreChat = () => {
  if (props.sessionId) {
    void setChatArchived(props.sessionId, false)
  }
}

// Drops are counted rather than flagged: every child the pointer crosses sends its own enter/leave
const dragDepth = ref(0)
const dragActive = computed(() => dragDepth.value > 0)

const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true

const onDragEnter = (event: DragEvent) => {
  if (archived.value || !isFileDrag(event)) {
    return
  }

  event.preventDefault()
  dragDepth.value += 1
}

const onDragOver = (event: DragEvent) => {
  if (!isFileDrag(event)) {
    return
  }

  // Only a target that cancelled the drag receives the drop
  event.preventDefault()

  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
}

const onDragLeave = (event: DragEvent) => {
  if (isFileDrag(event)) {
    dragDepth.value = Math.max(0, dragDepth.value - 1)
  }
}

/**
 * A drop lands in the composer as the picture itself for an image, and as a mention for anything
 * else — the same split a paste makes.
 */
const onDrop = (event: DragEvent) => {
  dragDepth.value = 0

  if (!isFileDrag(event)) {
    return
  }

  event.preventDefault()

  if (archived.value) {
    return
  }

  const dropped = Array.from(event.dataTransfer?.items ?? []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null

    return file ? [file] : []
  })

  // The path has to be read while the drop is handled: a File in the sandboxed renderer carries none
  const paths = dropped.flatMap((file) => {
    if (isAttachableImage(file)) {
      return []
    }

    const path = electronApi?.getPathForFile(file) ?? ''

    return path ? [path] : []
  })

  void composerRef.value?.addDroppedImages(dropped.filter(isAttachableImage))
  void composerRef.value?.addDroppedPaths(paths)
}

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

// The one viewer of this window: a picture anywhere in the chat opens through it, so no bubble has
// to carry an overlay of its own
const imageViewer = ref<{ open: (index?: number) => void }>()

watch(
  imageViewer,
  (viewer, _previous, onCleanup) => {
    if (viewer) {
      onCleanup(bindImageViewer(viewer))
    }
  },
  { flush: 'post' },
)

// The reply being written has no finished row yet, so it rides as a synthetic last item.
const streamingItem = { id: '__streaming__', kind: 'streaming' as const }

const chatItems = computed(() => {
  const messages = activeChat.value?.session.messages ?? []

  if (!chatStreaming.value) {
    return messages
  }

  // The finished reply can land one event before `streaming` clears; hide it until then
  const pending = chatReplyId.value
    ? messages.filter((item) => item.id !== chatReplyId.value)
    : messages

  return [...pending, streamingItem]
})

const tocEntries = computed<ChatTocEntry[]>(() => {
  const entries: ChatTocEntry[] = []

  chatItems.value.forEach((item, index) => {
    if (!('kind' in item) && item.role === 'user') {
      const images = imagesOf(item).length
      entries.push({
        id: item.id,
        label: item.content || t('chat.imageCount', { count: images }),
        index,
      })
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
const { panel } = usePanesContext()

// The panel lists the workspace's own roots, which the main process resolves from this id
const openChanges = () => {
  if (currentContainerId.value) {
    panel.open({ kind: 'changes', containerId: currentContainerId.value })
  }
}

const title = computed(() => {
  const name = container.value

  return activeChat.value?.session.title || (name ? containerName(name) : '') || t('chat.untitled')
})

// Enter or blur commits; the store's broadcast brings the sidebar and this header back in step
const renameTitle = (event: Event) => {
  const input = event.target as HTMLInputElement
  const id = props.sessionId ?? activeChat.value?.session.id
  const next = input.value.trim()

  if (!id || isDraft.value || !next || next === title.value) {
    input.value = title.value

    return
  }

  void renameChatSession(id, next)
}

const open = (id: string | undefined) => {
  // Without an id the page has nothing to show: the router sends every new conversation to its draft
  if (!id) {
    return Promise.resolve()
  }

  // The conversation the first message just started is already open, and reloading it would only
  // flash the loading state over the reply. It still has to be reported: the route named it while
  // the instance was still empty.
  if (activeChat.value?.session.id === id) {
    chat.adopt(id)

    return chat.revalidate(id)
  }

  return chat.open(id)
}

/** A prompt's images: they sit below its text, in the order they were attached. */
const durationText = (ms: number) => t('chat.duration', { seconds: (ms / 1000).toFixed(1) })

// `ms` is the token span, not the request: the wait for the first token is not part of the rate
const speedText = (output: number, ms: number) =>
  t('chat.outputSpeed', { rate: (output / (ms / 1000)).toFixed(1) })

const completedText = (iso: string) => {
  const at = new Date(iso)
  const format =
    at.getFullYear() === new Date().getFullYear() ? 'messageTimeThisYear' : 'messageTime'

  return d(at, format)
}

// The URL already names this conversation, so its first message only fills the page it is on
const send = (text: string, html: string) => {
  void chat.send(text, html)
}

// A chip is sent as the user's own message; the box, its draft and its pictures are left alone
const sendSuggestion = (text: string) => {
  if (chatStreaming.value || composerEditing.value) {
    return
  }

  void chat.send(text, '', false, [], true)
}

/** The follow-ups stored on a finished reply; anything else on its parts is a step, not a button. */
const suggestionsFor = (item: ChatMessage) =>
  (item.parts ?? []).flatMap((part) => (part.type === 'suggestions' ? part.items : []))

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
  bubbleGroupRef.value?.forceStickToBottom()
  void chat.regenerate().finally(() => {
    regenerating.value = false
  })
}

const continuing = ref(false)

const continueReply = (messageId: string) => {
  if (continuing.value || messageId !== lastReplyId.value) {
    return
  }

  continuing.value = true
  bubbleGroupRef.value?.forceStickToBottom()
  void chat.continueReply().finally(() => {
    continuing.value = false
  })
}

const switchingVariant = ref(false)

/** The box a bubble scrolls in: the nearest ancestor that actually scrolls. */
const scrollParentOf = (element: HTMLElement) => {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY

    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
  }

  return undefined
}

const switchVariant = async (messageId: string, direction: -1 | 1, event?: MouseEvent) => {
  if (switchingVariant.value || chatStreaming.value) {
    return
  }

  switchingVariant.value = true

  // Two answers to one question rarely have the same length, so the bubble changes height under the
  // pointer. When its start is already scrolled past, the reader is looking at the end of it — the
  // row this button lives in — so that end is what has to stay put; the list itself keeps scrollTop,
  // which would otherwise move the row out from under the click.
  const bubble = (event?.currentTarget as HTMLElement | null)?.closest<HTMLElement>('[data-index]')
  const container = bubble ? scrollParentOf(bubble) : undefined
  const before = bubble?.getBoundingClientRect()
  const pastTop = before && container ? before.top < container.getBoundingClientRect().top : false

  try {
    await chat.switchVariant(messageId, direction)

    if (bubble && container && before && pastTop) {
      await nextTick()
      container.scrollTop += bubble.getBoundingClientRect().height - before.height
    }
  } finally {
    switchingVariant.value = false
  }
}

// --- export and import ---------------------------------------------------------------------------

const archiveError = ref('')
const exporting = ref(false)
const importing = ref(false)

const exportChat = async () => {
  const id = activeChat.value?.session.id

  if (!id || exporting.value) {
    return
  }

  archiveError.value = ''
  exporting.value = true

  try {
    await electronApi?.chat.exportChat(id)
  } catch (cause) {
    archiveError.value = errorText(cause)
  } finally {
    exporting.value = false
  }
}

const importChat = async () => {
  if (importing.value) {
    return
  }

  archiveError.value = ''
  importing.value = true

  try {
    const id = await electronApi?.chat.importChat(t('chat.importedTitle'))

    if (id) {
      await router.push(`/sessions/${id}`)
    }
  } catch (cause) {
    archiveError.value = errorText(cause)
  } finally {
    importing.value = false
  }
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

// --- rollback ------------------------------------------------------------------------------------

// Rollback cuts everything after a prompt; the files the later turns changed can come back with it
const rollbackTarget = ref<{ id: string; content: string } | null>(null)
const rollbackFailure = ref('')

const openRollback = (target: { id: string; content: string }) => {
  rollbackFailure.value = ''
  rollbackTarget.value = target
}

const rolledBack = (outcome: ChatRollbackOutcome, restore: ChatRollbackRestore) => {
  const target = rollbackTarget.value

  rollbackTarget.value = null
  chat.dropEdit()

  // The prompt only left the conversation when the messages were cut
  if (restore !== 'code') {
    chat.setComposer(target?.content ?? '')
  }

  rollbackFailure.value = outcome.failed.length
    ? t('chat.rollbackConfirm.failed', { count: outcome.failed.length })
    : ''

  // The box now holds the restored prompt, so the caret goes back there
  composerRef.value?.focus()
}

const beginEdit = (item: ChatMessage) => {
  void chat.beginEdit(item).then(() => composerRef.value?.focus())
}

const refreshConfirm = ref(false)

// Entering a conversation should leave the caret where the next turn starts, not on the sidebar
const focusComposer = () => composerRef.value?.focus()

watch(
  () => props.sessionId,
  (id) => {
    bubbleGroupRef.value?.forceStickToBottom()

    void open(id).then(focusComposer)
  },
)

onMounted(() => {
  void open(props.sessionId).then(focusComposer)
})
</script>

<template>
  <section
    class="relative h-full min-h-0 flex flex-col"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div
      v-if="dragActive"
      class="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background-200/95 p-4 text-center text-sm text-foreground-secondary"
    >
      {{ t('chat.dropFiles') }}
    </div>

    <header class="flex shrink-0 items-center gap-1 border-b py-2 px-4">
      <h1
        class="min-w-0 flex-1 flex items-center min-h-8 truncate text-sm font-medium text-foreground"
      >
        <input
          :value="title"
          class="appearance-none py-1 outline-none w-full truncate"
          :disabled="isDraft"
          @change="renameTitle"
        />
      </h1>

      <PButton
        v-if="!isDraft && !archived"
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.viewChanges')"
        :aria-label="t('chat.viewChanges')"
        @click="openChanges"
      >
        <ITablerFileDiff class="text-sm" />
      </PButton>

      <PButton
        v-if="!isDraft && !archived"
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :disabled="chatStreaming"
        :title="t('chat.refreshContext.title')"
        :aria-label="t('chat.refreshContext.title')"
        @click="refreshConfirm = true"
      >
        <ITablerReload class="text-sm" />
      </PButton>

      <PButton
        v-if="!isDraft"
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :disabled="exporting"
        :title="t('chat.exportChat')"
        :aria-label="t('chat.exportChat')"
        @click="exportChat"
      >
        <ITablerDownload class="text-sm" />
      </PButton>

      <PButton
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :disabled="importing"
        :title="t('chat.importChat')"
        :aria-label="t('chat.importChat')"
        @click="importChat"
      >
        <ITablerUpload class="text-sm" />
      </PButton>
    </header>

    <div class="relative flex flex-1 min-h-0">
      <ChatTocRail :data="tocData" :source="scrollSource" />

      <PNote v-if="isDraft && chatCatalog.error" variant="error" class="mx-2 mbs-2">
        {{ errorText(chatCatalog.error) }}
      </PNote>

      <PNote v-else-if="isDraft && modelUnavailable" variant="warning" class="mx-2 mbs-2">
        {{ t('chat.noModels') }}

        <template #action>
          <PLinkButton href="/settings">{{ t('chat.configure') }}</PLinkButton>
        </template>
      </PNote>

      <PNote v-if="bannerError" variant="error" class="mx-2 mbs-2">{{ bannerError }}</PNote>

      <PNote v-if="archiveError" variant="error" class="mx-2 mbs-2">{{ archiveError }}</PNote>

      <PBubbleGroup
        ref="bubbleGroupRef"
        class="min-h-0 flex-1 h-full scrollbar-gutter-stable"
        data-key="id"
        :item-size="80"
        :data="chatItems"
      >
        <template #item="{ item }">
          <PBubble
            v-if="item.kind === 'streaming'"
            role="assistant"
            variant="ghost"
            class="min-h-[4.25rem]"
          >
            <ChatParts
              v-if="chatParts.length"
              :message-id="chatReplyId ?? '__streaming__'"
              :parts="chatParts"
              streaming
            />
            <PShimmerText
              v-else
              variant="tonic"
              :text="t('chat.waiting')"
              class="text-foreground-secondary text-sm"
            />
          </PBubble>

          <PBubble
            v-else
            v-memo="[item.id]"
            :role="item.role"
            :variant="item.role === 'user' ? 'secondary' : 'ghost'"
            class="min-h-[4.25rem]"
          >
            <ChatParts v-if="item.role === 'assistant'" :message-id="item.id" :parts="item.parts" />

            <div v-else class="flex flex-col gap-2">
              <template v-if="item.content">{{ item.content }}</template>

              <ChatImageChips
                v-if="imagesOf(item).length"
                :message-id="item.id"
                :parts="imagesOf(item)"
              />
            </div>

            <PNote v-if="item.stopped" variant="default" class="not-first:mbs-2">
              {{ t('chat.stopped') }}
            </PNote>

            <PNote v-else-if="item.interrupted" variant="warning" class="not-first:mbs-2">
              {{ t('chat.interrupted') }}
            </PNote>

            <PNote v-else-if="item.error" variant="error" class="not-first:mbs-2">
              {{ errorText(item.error) }}
            </PNote>

            <template v-if="item.role === 'assistant'" #footer>
              <div
                v-if="
                  appSettings.followUpSuggestions &&
                  !archived &&
                  !composerEditing &&
                  item.id === lastReplyId &&
                  !item.error &&
                  !item.stopped &&
                  !item.interrupted &&
                  suggestionsFor(item).length
                "
                class="flex flex-wrap gap-1.5 ps-2 -mbs-1 mbe-3"
              >
                <PButton
                  v-for="suggestion in suggestionsFor(item)"
                  :key="suggestion.text"
                  size="xs"
                  shape="rounded"
                  @click="sendSuggestion(suggestion.text)"
                >
                  {{ suggestion.label }}
                </PButton>
              </div>

              <div class="flex items-center gap-1 text-foreground-secondary flex-wrap ps-2 -mbs-2">
                <template v-if="(item.variantCount ?? 1) > 1">
                  <PButton
                    icon
                    size="xxs"
                    variant="ghost"
                    :disabled="switchingVariant || chatStreaming"
                    :title="t('chat.previousVersion')"
                    @click="switchVariant(item.id, -1, $event)"
                  >
                    <ITablerChevronLeft class="text-gray-900" />
                  </PButton>

                  <span class="meta-info-item">
                    {{ (item.variantIndex ?? 0) + 1 }} / {{ item.variantCount }}
                  </span>

                  <PButton
                    icon
                    size="xxs"
                    variant="ghost"
                    :disabled="switchingVariant || chatStreaming"
                    :title="t('chat.nextVersion')"
                    @click="switchVariant(item.id, 1, $event)"
                  >
                    <ITablerChevronRight class="text-gray-900" />
                  </PButton>
                </template>

                <PButton
                  v-if="lastReplyId === item.id && !archived"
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
                  v-if="
                    lastReplyId === item.id &&
                    !archived &&
                    item.content &&
                    !item.error &&
                    !item.interrupted
                  "
                  icon
                  size="xxs"
                  variant="ghost"
                  :disabled="continuing"
                  :title="t('chat.continue')"
                  @click="continueReply(item.id)"
                >
                  <ITablerPlayerPlay class="text-gray-900" />
                </PButton>

                <PCopyButton
                  v-if="!item.error && item.content"
                  icon
                  size="xxs"
                  variant="ghost"
                  class="text-gray-900"
                  :text="item.content"
                  :title="t('chat.copy')"
                />

                <PButton
                  v-if="!item.error && item.content && !archived"
                  icon
                  size="xxs"
                  variant="ghost"
                  :disabled="forkingSeq !== undefined"
                  :title="t('chat.fork')"
                  @click="fork(item.seq)"
                >
                  <ITablerGitFork class="text-gray-900" />
                </PButton>

                <span v-if="item.usage?.totalTokens" class="meta-info-item">
                  {{
                    $t(
                      'chat.tokens',
                      { count: $n(item.usage.totalTokens, 'tokens') },
                      item.usage.totalTokens,
                    )
                  }}
                </span>

                <span v-if="item.durationMs" class="meta-info-item">
                  {{ durationText(item.durationMs) }}
                </span>

                <span v-if="item.usage?.output && item.decodeMs" class="meta-info-item">
                  {{ speedText(item.usage.output, item.decodeMs) }}
                </span>

                <span v-if="item.model" class="meta-info-item">
                  {{ item.model.providerId }}/{{ item.model.modelId }}
                </span>

                <span class="meta-info-item">{{ completedText(item.createdAt) }}</span>
              </div>
            </template>

            <template v-else-if="item.role === 'user'" #footer>
              <PButton
                v-if="!chatStreaming && !archived"
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :title="t('chat.rollback')"
                @click="openRollback({ id: item.id, content: item.content })"
              >
                <ITablerArrowBackUp />
              </PButton>

              <PButton
                v-if="lastPromptId === item.id && !archived"
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :title="t('chat.editMessage')"
                @click="beginEdit(item)"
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
    </div>

    <div class="max-w-[60rem] max-w- flex flex-col px-2 pbe-2 gap-2 mx-auto w-full">
      <PNote v-if="archived" :text="t('chat.archivedNotice')">
        <template #action>
          <PButton size="xs" @click="restoreChat">{{ t('chat.unarchive') }}</PButton>
        </template>
      </PNote>
      <template v-else>
        <ChatRunPanels />

        <ChatComposer ref="composerRef" @send="send" @cancel-edit="chat.cancelEdit" />
      </template>
    </div>

    <ChatRollbackDialog
      :target="rollbackTarget"
      @close="rollbackTarget = null"
      @applied="rolledBack"
    />

    <ChatRefreshContextDialog :open="refreshConfirm" @close="refreshConfirm = false" />

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />

    <PImagePreview ref="imageViewer" variant="viewer" :data="imageViewerItems" />
  </section>
</template>

<style>
.pxd-stick-to-bottom {
  padding-inline: 0.5rem;
  padding-block-end: 2rem;
}

.pxd-stick-to-bottom--content {
  --container-max-width: 58rem;
  max-width: var(--container-max-width);
  margin-inline: auto;
}

[data-role='assistant'] .pxd-bubble--content,
[data-role='assistant'] .pxd-bubble--wrapper {
  width: 100%;
}

.pxd-bubble--content {
  font-size: 0.9375rem;
}

.pxd-mention--chip {
  max-width: 16rem;
}

.meta-info-item + .meta-info-item::before {
  content: '·';
  display: inline-block;
  margin-inline-start: 2px;
  margin-inline-end: 6px;
}
</style>
