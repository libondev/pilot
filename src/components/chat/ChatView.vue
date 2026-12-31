<script setup lang="ts">
import type {
  ChatAgentRef,
  ChatContextCompaction,
  ChatMessage,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSessionRef,
} from '../../../shared/chat/chat.js'
import type { ChatAttachment } from '../../composables/chat/session.js'
import type { AnchorItem, BubbleGroup, VirtualListScrollSource } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { useDelayChange } from 'pxd/composables/use-delay-change'
import { useMessage } from 'pxd/composables/use-message'
import { isNil } from 'pxd/utils/is'
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import ITablerSparkles from '~icons/tabler/sparkles'
import ITablerX from '~icons/tabler/x'
import {
  agentRefsOf,
  defaultChatContainerId,
  isWakeupMessage,
  promptTextOf,
  sessionRefsOf,
} from '../../../shared/chat/chat.js'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import { setChatArchived } from '../../composables/chat/conversations.js'
import { provideImageViewer } from '../../composables/chat/image-viewer.js'
import { restorePromptHtml } from '../../composables/chat/session-mentions.js'
import {
  chatContainers,
  containerOf,
  requestError,
  sessionById,
} from '../../composables/chat/state.js'
import { useChatDrop } from '../../composables/chat/use-chat-drop.js'
import { useChatFind } from '../../composables/chat/use-chat-find.js'
import { useHistoryMessages } from '../../composables/chat/use-history-messages.js'
import { useReplyActions } from '../../composables/chat/use-reply-actions.js'
import { useSubagents } from '../../composables/chat/use-subagents.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { useConnectionDisplay } from '../../composables/use-connection-display.js'
import { connectionOverviewOf, ensureConnection } from '../../composables/use-connections.js'
import { useMessageTime } from '../../composables/use-message-time.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { provideChatTranscript } from '../../contexts/chat-transcript.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import { provideChatRowContext } from './chat-row-context.js'
import ChatComposer from './ChatComposer.vue'
import ChatLiveTail from './ChatLiveTail.vue'
import ChatOverlayLayout from './ChatOverlayLayout.vue'
import ChatRunPanels from './ChatRunPanels.vue'
import ChatTocRail from './ChatTocRail.vue'
import ChatTranscriptRow from './ChatTranscriptRow.vue'
import { lastReplyIdOf } from './message-capabilities.js'
import { alignElementToTop, createTocRevealer } from './toc-reveal.js'

const ChatFindBar = defineAsyncComponent(() => import('./ChatFindBar.vue'))
const ChatRollbackDialog = defineAsyncComponent(() => import('./ChatRollbackDialog.vue'))

const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])
const editableTags = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

const props = defineProps<{ sessionId?: string }>()

// Provided here; the children read the same instance through the context.
const chat = provideChatSession()
const {
  chat: activeChat,
  streaming: chatStreaming,
  replyId: chatReplyId,
  loading: chatLoading,
  loadingEarlier: chatLoadingEarlier,
  error: chatError,
  draft: isDraft,
  editing: composerEditing,
} = chat

const { items: subagents } = useSubagents(
  () => (isDraft.value ? undefined : activeChat.value?.session.id),
  () => (isDraft.value ? undefined : activeChat.value?.subagents),
)

provideChatTranscript({
  containerId: computed(() => activeChat.value?.session.containerId),
  approval: chat.approval,
  answerApproval: chat.answerApproval,
})

const { value: showLoadingMask, setValue: setShowLoadingMask } = useDelayChange(false, {
  delay: 200,
})

watch(
  chatLoading,
  (loading) => {
    if (loading) {
      setShowLoadingMask(true)
    } else {
      setShowLoadingMask(false, true)
    }
  },
  { immediate: true },
)

const router = useRouter()
const { t } = useI18n()
const showMessage = useMessage

const notifyErrorCode = (error: unknown) => {
  if (error) {
    showMessage(errorText(error), { variant: 'error' })
  }
}

const notifyRequestError = (message: string) => {
  if (!message) {
    return
  }

  showMessage(message, { variant: 'error' })
  requestError.value = ''
}

watch(requestError, notifyRequestError)
watch(() => chatCatalog.value.error, notifyErrorCode)

watch(chatError, (message) => {
  if (message) {
    showMessage(message, { variant: 'error' })
  }
})

watch(() => activeChat.value?.error, notifyErrorCode)

// A failure that landed before this page mounted, such as the first catalog read, still surfaces
// once the message host is listening.
onMounted(() => {
  notifyRequestError(requestError.value)
  notifyErrorCode(chatCatalog.value.error)
})

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()

const hasEarlier = computed(() => activeChat.value?.session.history.hasEarlier === true)
const composerRef = shallowRef<InstanceType<typeof ChatComposer>>()

const onInitialComposerSync = () => {
  if (!isDraft.value) {
    bubbleGroupRef.value?.forceStickToBottom()
  }
}

// An archived conversation is read-only: no composer, no action that cuts or extends it
const archived = computed(() => {
  const id = activeChat.value?.session.id

  return id ? (sessionById.value.get(id)?.archived ?? false) : false
})

const restoreChat = () => {
  const id = activeChat.value?.session.id

  if (id) {
    void setChatArchived(id, false)
  }
}

const { containerConnectionUnavailable } = useConnectionDisplay()

const activeContainer = computed(() => containerOf(activeChat.value?.session.containerId))

const connectionBanner = computed(() => {
  const warning = activeContainer.value
    ? containerConnectionUnavailable(activeContainer.value)
    : null

  if (!warning) {
    return null
  }

  const overview = connectionOverviewOf(warning.connectionId)
  const reason = overview?.state.state === 'unavailable' ? overview.state.reason : ''

  return {
    connectionId: warning.connectionId,
    text: warning.text,
    key: `${warning.connectionId}:${reason}`,
    isStoppedCodespace: overview?.connection.kind === 'codespace' && reason === 'codespace_stopped',
  }
})

const dismissedConnectionKey = shallowRef('')

watch(
  () => connectionBanner.value?.key ?? '',
  (key) => {
    if (key !== dismissedConnectionKey.value) {
      dismissedConnectionKey.value = ''
    }
  },
)

const showConnectionWarning = computed(() => {
  const banner = connectionBanner.value

  return Boolean(banner) && banner?.key !== dismissedConnectionKey.value
})

const dismissingConnection = () => {
  dismissedConnectionKey.value = connectionBanner.value?.key ?? ''
}

const connectionActionPending = shallowRef(false)

const startCodespaceConnection = async () => {
  const banner = connectionBanner.value

  if (!banner || connectionActionPending.value) {
    return
  }

  connectionActionPending.value = true

  try {
    await electronApi?.connections.startCodespace(banner.connectionId)
    await ensureConnection(banner.connectionId)
  } catch (cause) {
    notifyErrorCode(cause)
  } finally {
    connectionActionPending.value = false
  }
}

const retryConnection = async () => {
  const banner = connectionBanner.value

  if (!banner || connectionActionPending.value) {
    return
  }

  connectionActionPending.value = true

  try {
    await ensureConnection(banner.connectionId)
  } catch {
    // The backend broadcasts the state that follows; a failed retry leaves the banner up
  } finally {
    connectionActionPending.value = false
  }
}

const { dragActive, onDragEnter, onDragOver, onDragLeave, onDrop } = useChatDrop({
  disabled: () => archived.value,
  addImages: (files) => void composerRef.value?.addDroppedImages(files),
  addPaths: (paths) => void composerRef.value?.addDroppedPaths(paths),
})

// The store moves a conversation out of a removed workspace and broadcasts the list; the open state
// follows here, so the title and selector do not name a workspace that no longer exists.
watch(
  [() => activeChat.value?.session.containerId, chatContainers],
  ([containerId, containers]) => {
    if (!containerId || !containers.length) {
      return
    }

    if (containers.some((entry) => entry.id === containerId)) {
      return
    }

    chat.rehomeContainer(defaultChatContainerId)
  },
  { immediate: true },
)

const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)

// The one viewer of this window: a picture anywhere in the chat opens through it.
const imageViewer = shallowRef<{ open: (index?: number) => void }>()
const { items: imageViewerItems } = provideImageViewer(imageViewer)

/** The fold point lives in the session, and only marks the transcript when that message is loaded. */
const compactionPoint = computed<ChatContextCompaction | undefined>(
  () => activeChat.value?.session.compaction,
)

const foldedCountOf = (compaction: ChatContextCompaction) => {
  const session = activeChat.value?.session
  const entries = session?.history.entries.length
    ? session.history.entries
    : (session?.messages ?? [])
  let count = 0

  for (const entry of entries) {
    if (entry.seq <= compaction.compactedSeq) {
      count += 1
    }
  }

  return count
}

const messageTime = useMessageTime()

const compactionLabel = computed(() => {
  const compaction = compactionPoint.value

  return compaction
    ? t('chat.context.compactedMarker', {
        count: foldedCountOf(compaction),
        time: messageTime(compaction.compactedAt),
      })
    : ''
})

const openCompactionAt = shallowRef<number | null>(null)

const compactionSummaryOpen = computed(() => {
  const compaction = compactionPoint.value

  return compaction ? openCompactionAt.value === compaction.compactedSeq : false
})

const toggleCompactionSummary = (compaction: ChatContextCompaction) => {
  openCompactionAt.value =
    openCompactionAt.value === compaction.compactedSeq ? null : compaction.compactedSeq
}

const historyMessages = useHistoryMessages({
  messages: () => activeChat.value?.session.messages ?? [],
  streaming: () => chatStreaming.value,
  replyId: () => chatReplyId.value,
  rowKeyOf: chat.rowKeyOf,
})

let lastTocData: AnchorItem[] = []

const tocData = computed<AnchorItem[]>(() => {
  const entries = activeChat.value?.session.history.entries ?? []
  const next: AnchorItem[] = []

  for (const entry of entries) {
    if (entry.role === 'user' && entry.prompt) {
      next.push({
        id: entry.id,
        label: entry.prompt.text || t('chat.imageCount', { count: entry.prompt.images }),
        level: 1,
      })
    }
  }

  if (
    next.length === lastTocData.length &&
    next.every(
      (entry, index) =>
        entry.id === lastTocData[index]!.id && entry.label === lastTocData[index]!.label,
    )
  ) {
    return lastTocData
  }

  lastTocData = next

  return next
})

const viewIndexById = computed(() => {
  const indexes = new Map<string, number>()

  historyMessages.value.forEach((item, index) => {
    indexes.set(item.id, index)
  })

  return indexes
})

const bindScrollActivity = (
  container: HTMLElement,
  signal: AbortSignal,
  onActivity: () => void,
  onScrollbarDown?: () => void,
) => {
  container.addEventListener('wheel', onActivity, { passive: true, signal })
  container.addEventListener('touchmove', onActivity, { passive: true, signal })
  container.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target === container) {
        ;(onScrollbarDown ?? onActivity)()
      }
    },
    { signal },
  )
  window.addEventListener(
    'keydown',
    (event) => {
      const { key, target } = event as KeyboardEvent
      const editable =
        target instanceof HTMLElement &&
        (target.isContentEditable || editableTags.has(target.tagName))

      if (scrollKeys.has(key) && !editable) {
        onActivity()
      }
    },
    { signal },
  )
}

const bindScrollCancel = (onCancel: () => void) => {
  const container = scrollContainer()

  if (!container) {
    return () => undefined
  }

  const abort = new AbortController()
  bindScrollActivity(container, abort.signal, onCancel)

  return () => abort.abort()
}

const tocRevealer = createTocRevealer({
  getSessionId: () => activeChat.value?.session.id,
  getIndex: (entryId) => viewIndexById.value.get(entryId),
  getMessageCount: () => activeChat.value?.session.messages.length ?? 0,
  hasEarlier: () => activeChat.value?.session.history.hasEarlier === true,
  loadEarlier: () => loadEarlier({ preserveScroll: false }),
  stopEarlierTracking: () => cancelEarlierAlign?.(),
  clearAutoloadIntent: () => clearEarlierAutoloadIntent?.(),
  waitRender: () => nextTick(),
  scrollToIndex: (index, options) => {
    bubbleGroupRef.value?.scrollSource?.scrollToIndex(index, options)
  },
  alignToEntry: (entryId) => {
    const container = scrollContainer()
    const element = container ? messageElement(container, entryId) : null

    return container && element ? alignElementToTop(container, element) : false
  },
  bindUserCancel: bindScrollCancel,
})

// The outline lists only the questions, so its row indexes are remapped onto the list's.
const scrollSource: VirtualListScrollSource = {
  getOffsetForIndex: (index) => {
    const source = bubbleGroupRef.value?.scrollSource
    const entry = tocData.value[index]
    const itemIndex = entry ? viewIndexById.value.get(entry.id) : undefined

    // An unloaded question sits before the loaded window; 0 keeps PAnchor's bisect on a loaded
    // entry instead of a question that has no position yet.
    return source && itemIndex !== undefined ? source.getOffsetForIndex(itemIndex) : 0
  },
  getScrollOffset: () => bubbleGroupRef.value?.scrollSource?.getScrollOffset() ?? null,
  getMaxScrollOffset: () => bubbleGroupRef.value?.scrollSource?.getMaxScrollOffset() ?? 0,
  scrollToIndex: (index, options) => {
    const entry = tocData.value[index]

    if (entry) {
      void tocRevealer.reveal(entry.id, options)
    }
  },
}

const open = (id: string | undefined) => {
  // Without an id the page has nothing to show: the router sends every new conversation to its draft
  if (!id) {
    return Promise.resolve()
  }

  // The first message's conversation is already open, and reloading it would flash the loading state
  // over the reply. It still has to be adopted: the route named it while the instance was empty.
  if (activeChat.value?.session.id === id) {
    chat.adopt(id)

    return chat.revalidate(id)
  }

  return chat.open(id)
}

const send = (
  text: string,
  html: string,
  immediate: boolean,
  sessionRefs: ChatSessionRef[],
  agentRefs: ChatAgentRef[],
) => {
  void chat.send(text, html, { immediate, sessionRefs, agentRefs })
}

const isWritable = computed(() => !archived.value)

const draftWithoutModel = computed(() => isDraft.value && modelUnavailable.value)

const lastReplyId = computed(() => lastReplyIdOf(historyMessages.value, chatStreaming.value))

// --- reply actions ------------------------------------------------------------------------------

const { regenerating, regenerate, continuing, continueReply, switchingVariant, switchVariant } =
  useReplyActions({
    chat,
    sessionId: () => activeChat.value?.session.id,
    lastReplyId,
    streaming: chatStreaming,
    stickToBottom: () => bubbleGroupRef.value?.forceStickToBottom(),
  })

// A fork copies the conversation up to this message and opens the copy; the original stays as it is
const forkingSeq = shallowRef<number | undefined>()

const fork = async (seq: number) => {
  const sessionId = activeChat.value?.session.id

  if (!sessionId || !isNil(forkingSeq.value)) {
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

// Rollback cuts a prompt and everything after it; the files the later turns changed can come back too
type RollbackTarget = {
  id: string
  message: ChatMessage
  content: string
  images: readonly ChatAttachment[]
  preview: ChatRollbackPreview | null
}
const rollbackTarget = shallowRef<RollbackTarget | null>(null)

const startEditing = (item: ChatMessage) => {
  void chat.beginEdit(item).then(() => composerRef.value?.focus())
}

// The prompt stays in the conversation until the edited text is sent, so cancelling loses nothing
const editFromRollback = () => {
  const target = rollbackTarget.value

  rollbackTarget.value = null

  if (target) {
    startEditing(target.message)
  }
}

const rolledBack = (outcome: ChatRollbackOutcome, restore: ChatRollbackRestore) => {
  const target = rollbackTarget.value

  rollbackTarget.value = null

  // The prompt only left the conversation when the messages were cut
  if (restore !== 'code' && target && !isWakeupMessage(target.message)) {
    const content = target.content
    const refs = sessionRefsOf(target.message)
    const agentRefs = agentRefsOf(target.message)

    chat.dropEdit()
    chat.setComposer(
      content,
      refs.length || agentRefs.length ? restorePromptHtml(content, refs, agentRefs) : undefined,
    )
    chat.clearAttachments()
    chat.addAttachments(target.images)
  }

  if (outcome.failed.length) {
    showMessage(t('chat.rollbackConfirm.failed', { count: outcome.failed.length }), {
      variant: 'error',
    })
  }

  composerRef.value?.focus()
}

const rewind = async (item: ChatMessage) => {
  const preview = await chat.previewRollback(item.id)

  // Nothing to restore on disk: rewind is just editing the prompt, committed when it is sent
  if (!preview?.files.length) {
    startEditing(item)

    return
  }

  const images = await chat.promptAttachments(item)

  rollbackTarget.value = {
    id: item.id,
    message: item,
    content: promptTextOf(item),
    images,
    preview,
  }
}

provideChatRowContext({
  subagents,
  lastReplyId,
  streaming: chatStreaming,
  writable: isWritable,
  editing: composerEditing,
  switchingVariant,
  continuing,
  regenerating,
  forkingSeq,
  compactionPoint,
  compactionLabel,
  compactionSummaryOpen,
  switchVariant,
  continueReply,
  fork,
  regenerate,
  rewind,
  toggleCompactionSummary,
})

let cancelEarlierAlign: (() => void) | undefined

let cachedScrollContainer: HTMLElement | null = null

const scrollContainer = () => {
  if (cachedScrollContainer?.isConnected) {
    return cachedScrollContainer
  }

  const root = bubbleGroupRef.value?.$el as HTMLElement | undefined

  cachedScrollContainer = root?.querySelector<HTMLElement>('.pxd-stick-to-bottom--wrapper') ?? null

  return cachedScrollContainer
}

const messageElement = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)

const messageOffsetIn = (container: HTMLElement, element: HTMLElement) =>
  element.getBoundingClientRect().top - container.getBoundingClientRect().top

const visibleAnchorOf = (container: HTMLElement): { id: string; offset: number } | null => {
  const containerTop = container.getBoundingClientRect().top
  const nodes = container.querySelectorAll<HTMLElement>('[data-message-id]')
  let spanning: { id: string; offset: number } | null = null
  let fallback: { id: string; offset: number } | null = null

  for (const node of nodes) {
    const id = node.dataset.messageId

    if (!id) {
      continue
    }

    const rect = node.getBoundingClientRect()
    const offset = rect.top - containerTop

    if (!fallback) {
      fallback = { id, offset }
    }

    if (rect.top >= containerTop) {
      return { id, offset }
    }

    if (!spanning && rect.bottom > containerTop) {
      spanning = { id, offset }
    }
  }

  return spanning ?? fallback
}

// Sample the viewport anchor right before Vue commits the prepended page, suppress native scroll
// anchoring for that patch, align once before paint, then hand back to native overflow-anchor.
const loadEarlierOnce = async () => {
  tocRevealer.cancel()

  const container = scrollContainer()

  if (!container) {
    await chat.loadEarlier()
    return
  }

  let cancelled = false
  let anchor: { id: string; offset: number } | null = null
  let frozeAnchor = false

  const cancel = () => {
    cancelled = true
  }

  cancelEarlierAlign = cancel

  try {
    await chat.loadEarlier({
      beforeCommit: () => {
        if (cancelled) {
          return
        }

        anchor = visibleAnchorOf(container)
        container.style.overflowAnchor = 'none'
        frozeAnchor = true
      },
    })

    if (cancelled || !anchor) {
      return
    }

    await nextTick()

    if (cancelled) {
      return
    }

    const target = anchor as { id: string; offset: number }
    const anchorEl = messageElement(container, target.id)

    if (!anchorEl) {
      return
    }

    const delta = messageOffsetIn(container, anchorEl) - target.offset

    if (Math.abs(delta) > 0.5) {
      container.scrollTop += delta
    }
  } finally {
    if (frozeAnchor) {
      container.style.overflowAnchor = ''
    }

    if (cancelEarlierAlign === cancel) {
      cancelEarlierAlign = undefined
    }
  }
}

/** One page at a time: a second caller joins the load in flight instead of starting another. */
let earlierLoad: Promise<void> | null = null

const loadEarlier = (options?: { preserveScroll?: boolean }) => {
  const preserveScroll = options?.preserveScroll !== false

  if (!earlierLoad) {
    if (preserveScroll) {
      earlierLoad = loadEarlierOnce().finally(() => {
        earlierLoad = null
      })
    } else {
      cancelEarlierAlign?.()
      earlierLoad = chat.loadEarlier().finally(() => {
        earlierLoad = null
      })
    }
  }

  return earlierLoad
}

const earlierAutoloadDistance = 320
let boundEarlierContainer: HTMLElement | null = null
let stopEarlierAutoload: (() => void) | undefined
let clearEarlierAutoloadIntent: (() => void) | undefined

/** Approaching the top with an upward user scroll fetches the previous page without a click. */
const bindEarlierAutoload = () => {
  const container = isDraft.value ? null : scrollContainer()

  if (container === boundEarlierContainer) {
    return
  }

  stopEarlierAutoload?.()
  stopEarlierAutoload = undefined
  clearEarlierAutoloadIntent = undefined
  boundEarlierContainer = container

  if (!container) {
    return
  }

  const abort = new AbortController()
  const { signal } = abort
  let intentUntil = 0
  let draggingScrollbar = false

  const clearScrollbarDrag = () => {
    draggingScrollbar = false
  }

  clearEarlierAutoloadIntent = () => {
    intentUntil = 0
    draggingScrollbar = false
  }

  const markIntent = () => {
    intentUntil = performance.now() + 800
  }

  const onScroll = () => {
    if (container.scrollTop > earlierAutoloadDistance) {
      return
    }

    if (!draggingScrollbar && performance.now() > intentUntil) {
      return
    }

    if (!hasEarlier.value || chatLoadingEarlier.value || earlierLoad) {
      return
    }

    markIntent()
    void loadEarlier()
  }

  container.addEventListener('scroll', onScroll, { passive: true, signal })
  bindScrollActivity(container, signal, markIntent, () => {
    draggingScrollbar = true
  })
  window.addEventListener('pointerup', clearScrollbarDrag, { signal })
  window.addEventListener('pointercancel', clearScrollbarDrag, { signal })

  stopEarlierAutoload = () => abort.abort()
}

const focusComposer = () => composerRef.value?.focus()

const findBarRef = shallowRef<{ focusInput: () => void }>()

const chatFind = useChatFind({
  scrollContainer,
  hasEarlier: () => hasEarlier.value,
  loadEarlier,
  beforeScroll: () => {
    cancelEarlierAlign?.()
    tocRevealer.cancel()
  },
  onCloseFocus: () => {
    if (!archived.value) {
      focusComposer()
    }
  },
})

useHotkey(
  'Mod+F',
  () => {
    chatFind.openWithSelection()
    void nextTick(() => findBarRef.value?.focusInput())
  },
  {
    enabled: () => !isDraft.value,
    ignoreDefaultPrevented: true,
  },
)

watch(isDraft, (draft) => {
  if (draft) {
    chatFind.close({ restoreFocus: false })
  }
})

watch(
  () => props.sessionId,
  (id) => {
    chatFind.close({ restoreFocus: false })
    tocRevealer.cancel()
    cancelEarlierAlign?.()

    void open(id).then(focusComposer)
  },
  { immediate: true },
)

watch(
  [isDraft, () => activeChat.value?.session.id],
  ([draft, id], [prevDraft, prevId]) => {
    bindEarlierAutoload()

    if (!draft && id && (id !== prevId || prevDraft)) {
      bubbleGroupRef.value?.forceStickToBottom()
    }
  },
  { flush: 'post' },
)

onMounted(() => {
  bindEarlierAutoload()
})

onBeforeUnmount(() => {
  tocRevealer.cancel()
  cancelEarlierAlign?.()
  stopEarlierAutoload?.()
  boundEarlierContainer = null
  cachedScrollContainer = null
  clearEarlierAutoloadIntent = undefined
})
</script>

<template>
  <ChatOverlayLayout
    as="section"
    class="chat-view"
    @initial-sync="onInitialComposerSync"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div class="relative flex-1 min-h-0 overflow-hidden">
      <ChatTocRail :data="tocData" :source="scrollSource" />

      <ChatFindBar
        v-if="chatFind.open.value"
        ref="findBarRef"
        v-model:query="chatFind.query.value"
        v-model:case-sensitive="chatFind.caseSensitive.value"
        :open="chatFind.open.value"
        :match-count="chatFind.matchCount.value"
        :active-index="chatFind.activeIndex.value"
        :has-earlier="hasEarlier"
        :searching-earlier="chatFind.searchingEarlier.value"
        @next="chatFind.next"
        @prev="chatFind.prev"
        @close="chatFind.close()"
      />

      <PAlert v-if="draftWithoutModel" variant="warning" class="mx-2 mbs-2">
        {{ t('chat.noModels') }}

        <template #action>
          <PLinkButton size="xs" href="/settings">{{ t('chat.configure') }}</PLinkButton>
        </template>
      </PAlert>

      <div
        v-if="isDraft"
        class="h-full flex items-center justify-center px-6"
        style="padding-block-end: calc(var(--composer-clearance) + 2.5rem)"
      >
        <PWelcome :heading="t('chat.welcome.heading')" :description="t('chat.welcome.description')">
          <template #icon>
            <ITablerSparkles class="size-10 text-foreground-secondary" aria-hidden="true" />
          </template>
        </PWelcome>
      </div>

      <PBubbleGroup
        v-show="!isDraft"
        ref="bubbleGroupRef"
        class="min-h-0 flex-1 h-full scrollbar-gutter-stable"
        data-key="viewKey"
        :data="historyMessages"
      >
        <template #header>
          <div v-if="hasEarlier" class="flex justify-center py-2 [overflow-anchor:none]">
            <PButton variant="ghost" :loading="chatLoadingEarlier" @click="loadEarlier()">
              {{ t('chat.loadEarlier') }}
            </PButton>
          </div>
        </template>

        <template #item="{ item }">
          <ChatTranscriptRow :message="item" />
        </template>

        <template #footer>
          <ChatLiveTail show-elapsed show-send-now :subagents="subagents" />
        </template>
      </PBubbleGroup>
    </div>

    <template #composer>
      <PAlert v-if="archived" :text="t('chat.archivedNotice')">
        <template #action>
          <PButton size="xs" @click="restoreChat">{{ t('chat.unarchive') }}</PButton>
        </template>
      </PAlert>
      <template v-else>
        <PAlert v-if="showConnectionWarning" variant="warning">
          <template #action>
            <PButton
              v-if="connectionBanner?.isStoppedCodespace"
              size="xs"
              variant="primary"
              :loading="connectionActionPending"
              :disabled="connectionActionPending"
              @click="startCodespaceConnection"
            >
              {{ t('chat.codespace.start') }}
            </PButton>

            <PButton
              v-else
              size="xs"
              :loading="connectionActionPending"
              :disabled="connectionActionPending"
              @click="retryConnection"
            >
              {{ t('chat.connection.retry') }}
            </PButton>

            <PButton
              icon-only
              size="xxs"
              variant="ghost"
              class="text-foreground-secondary"
              :title="t('chat.connection.dismiss')"
              :aria-label="t('chat.connection.dismiss')"
              @click="dismissingConnection"
            >
              <ITablerX />
            </PButton>
          </template>

          {{ connectionBanner?.text }}
        </PAlert>

        <ChatRunPanels />

        <ChatComposer
          ref="composerRef"
          :subagents="subagents"
          @send="send"
          @cancel-edit="chat.cancelEdit"
        />
      </template>
    </template>

    <template #overlay>
      <div
        v-if="dragActive"
        class="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background-200/95 p-4 text-center text-sm text-foreground-secondary"
      >
        {{ t('chat.dropFiles') }}
      </div>

      <ChatRollbackDialog
        v-if="rollbackTarget"
        :target="rollbackTarget"
        @close="rollbackTarget = null"
        @applied="rolledBack"
        @messages="editFromRollback"
      />

      <PLoadingMask v-if="showLoadingMask" :text="t('chat.loading')" />

      <PImagePreview ref="imageViewer" mode="viewer" :data="imageViewerItems" />
    </template>
  </ChatOverlayLayout>
</template>

<style>
[data-role='assistant'] {
  padding-inline-end: 0.5rem;
}

[data-role='assistant'][data-variant='ghost'] .pxd-bubble--content {
  padding: 0;
}

.pxd-mention--editor,
.pxd-bubble--content {
  font-size: 0.9375rem;
}

.pxd-mention--chip {
  max-width: 16rem;
}

.meta-info-item {
  white-space: nowrap;
}

.meta-info-item + .meta-info-item::before {
  content: '·';
  display: inline-block;
  margin-inline-start: 2px;
  margin-inline-end: 6px;
}

::highlight(chat-find) {
  background-color: color-mix(in oklab, var(--color-amber-700) 35%, transparent);
  color: var(--color-foreground);
}

::highlight(chat-find-active) {
  background-color: var(--color-amber-700);
  color: #171717;
}
</style>
