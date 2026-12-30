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
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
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
import ITablerChevronLeft from '~icons/tabler/chevron-left'
import ITablerChevronRight from '~icons/tabler/chevron-right'
import ITablerHistory from '~icons/tabler/history'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import ITablerSparkles from '~icons/tabler/sparkles'
import ITablerX from '~icons/tabler/x'
import {
  agentRefsOf,
  defaultChatContainerId,
  isWakeupMessage,
  outputRateOf,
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
import ChatComposer from './ChatComposer.vue'
import ChatFileChanges from './ChatFileChanges.vue'
import ChatHistoryMessage from './ChatHistoryMessage.vue'
import ChatLiveTail from './ChatLiveTail.vue'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatRunPanels from './ChatRunPanels.vue'
import ChatTocRail from './ChatTocRail.vue'

const ChatFindBar = defineAsyncComponent(() => import('./ChatFindBar.vue'))
const ChatRollbackDialog = defineAsyncComponent(() => import('./ChatRollbackDialog.vue'))
import {
  createMessageCapabilities,
  changesFor,
  changesSeqOf,
  suggestionsFor,
} from './message-capabilities.js'
import { alignElementToTop, createTocRevealer } from './toc-reveal.js'

interface ChatTocEntry {
  id: string
  label: string
  seq: number
}

const props = defineProps<{ sessionId?: string }>()

// Provided here; the children read the same instance through the context.
const chat = provideChatSession()
const {
  chat: activeChat,
  streaming: chatStreaming,
  switching: chatSwitching,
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
  containerId: computed(() => chat.chat.value?.session.containerId),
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
const { t, locale } = useI18n()
const showMessage = useMessage

const notifyRequestError = (message: string) => {
  if (!message) {
    return
  }

  showMessage(message, { variant: 'error' })
  requestError.value = ''
}

const notifyCatalogError = (error: string | null) => {
  if (error) {
    showMessage(errorText(error), { variant: 'error' })
  }
}

watch(requestError, notifyRequestError)
watch(() => chatCatalog.value.error, notifyCatalogError)

watch(chatError, (message) => {
  if (message) {
    showMessage(message, { variant: 'error' })
  }
})

watch(
  () => activeChat.value?.error,
  (error) => {
    if (error) {
      showMessage(errorText(error), { variant: 'error' })
    }
  },
)

// A failure that landed before this page mounted, such as the first catalog read, still surfaces
// once the message host is listening.
onMounted(() => {
  notifyRequestError(requestError.value)
  notifyCatalogError(chatCatalog.value.error)
})

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()

const hasEarlier = computed(() => activeChat.value?.session.history.hasEarlier === true)
const composerRef = shallowRef<InstanceType<typeof ChatComposer>>()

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

const connectionWarning = computed(() =>
  activeContainer.value ? containerConnectionUnavailable(activeContainer.value) : null,
)

const connectionWarningKey = computed(() => {
  const warning = connectionWarning.value

  if (!warning) {
    return ''
  }

  const state = connectionOverviewOf(warning.connectionId)?.state

  return `${warning.connectionId}:${state?.state === 'unavailable' ? state.reason : ''}`
})

const dismissedConnectionKey = shallowRef('')

watch(connectionWarningKey, (key) => {
  if (key !== dismissedConnectionKey.value) {
    dismissedConnectionKey.value = ''
  }
})

const showConnectionWarning = computed(
  () =>
    Boolean(connectionWarning.value) && connectionWarningKey.value !== dismissedConnectionKey.value,
)

const dismissingConnection = () => {
  dismissedConnectionKey.value = connectionWarningKey.value
}

const retryingConnection = shallowRef(false)
const startingCodespace = shallowRef(false)

const connectionIsStoppedCodespace = computed(() => {
  const warning = connectionWarning.value

  if (!warning) {
    return false
  }

  const overview = connectionOverviewOf(warning.connectionId)

  return (
    overview?.connection.kind === 'codespace' &&
    overview.state.state === 'unavailable' &&
    overview.state.reason === 'codespace_stopped'
  )
})

const startCodespaceConnection = async () => {
  const warning = connectionWarning.value

  if (!warning || startingCodespace.value) {
    return
  }

  startingCodespace.value = true

  try {
    await electronApi?.connections.startCodespace(warning.connectionId)
    await ensureConnection(warning.connectionId)
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    startingCodespace.value = false
  }
}

const retryConnection = async () => {
  const warning = connectionWarning.value

  if (!warning || retryingConnection.value) {
    return
  }

  retryingConnection.value = true

  try {
    await ensureConnection(warning.connectionId)
  } catch {
    // The backend broadcasts the state that follows; a failed retry leaves the banner up
  } finally {
    retryingConnection.value = false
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
  [() => activeChat.value?.session.containerId, chatContainers, chatStreaming, chatSwitching],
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

  return entries.filter((entry) => entry.seq <= compaction.compactedSeq).length
}

const compactionLabel = (compaction: ChatContextCompaction) =>
  t('chat.context.compactedMarker', {
    count: foldedCountOf(compaction),
    time: messageTime(compaction.compactedAt),
  })

const openCompactionAt = shallowRef<number | null>(null)

const isSummaryOpen = (compaction: ChatContextCompaction) =>
  openCompactionAt.value === compaction.compactedSeq

const toggleCompactionSummary = (compaction: ChatContextCompaction) => {
  openCompactionAt.value = isSummaryOpen(compaction) ? null : compaction.compactedSeq
}

// Only persisted messages live in `:data`; the streaming reply and pending steers live in `#footer`.
const historyMessages = computed<(ChatMessage & { viewKey: string })[]>(() => {
  const messages = activeChat.value?.session.messages ?? []
  const live = chatStreaming.value && chatReplyId.value ? chatReplyId.value : undefined
  // The finished reply can land one event before `streaming` clears; hide it until then
  const filtered = live ? messages.filter((item) => item.id !== live) : messages

  // A fork's copy keeps the key of the message it came from, so opening the fork patches the
  // rows in place instead of remounting the conversation and resetting folds, pictures and scroll.
  return filtered.map((item) => ({ ...item, viewKey: chat.rowKeyOf(item) }))
})

const filesOf = (item: ChatMessage) => (item.role === 'assistant' ? changesFor(item) : [])

const changesSeqOfItem = (item: ChatMessage) => (item.role === 'assistant' ? changesSeqOf(item) : 0)

const tocEntries = computed<ChatTocEntry[]>(() =>
  (activeChat.value?.session.history.entries ?? []).flatMap((entry) =>
    entry.role === 'user' && entry.prompt
      ? [
          {
            id: entry.id,
            label: entry.prompt.text || t('chat.imageCount', { count: entry.prompt.images }),
            seq: entry.seq,
          },
        ]
      : [],
  ),
)

const tocData = computed<AnchorItem[]>(() =>
  tocEntries.value.map((entry) => ({ id: entry.id, label: entry.label, level: 1 })),
)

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
        (target.isContentEditable || editableTags.includes(target.tagName))

      if (scrollKeys.includes(key) && !editable) {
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
  stopEarlierTracking: () => stopEarlierTracking?.(),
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
const scrollSource = computed<VirtualListScrollSource | null>(() => {
  const source = bubbleGroupRef.value?.scrollSource

  if (!source) {
    return null
  }

  const entries = tocEntries.value
  const indexes = viewIndexById.value

  return {
    getOffsetForIndex: (index) => {
      const entry = entries[index]
      const itemIndex = entry ? indexes.get(entry.id) : undefined

      // An unloaded question sits before the loaded window; 0 keeps PAnchor's bisect on a loaded
      // entry instead of a question that has no position yet.
      return itemIndex === undefined ? 0 : source.getOffsetForIndex(itemIndex)
    },
    getScrollOffset: () => source.getScrollOffset(),
    getMaxScrollOffset: () => source.getMaxScrollOffset(),
    scrollToIndex: (index, options) => {
      const entry = entries[index]

      if (entry) {
        void tocRevealer.reveal(entry.id, options)
      }
    },
  }
})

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

const durationText = (ms: number) => {
  const total = Math.floor(ms / 1000)

  if (total < 60) {
    return t('chat.duration', { seconds: total })
  }

  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)

  return hours
    ? t('chat.durationHours', { hours, minutes, seconds })
    : t('chat.durationMinutes', { minutes, seconds })
}

/** Localised; `undefined` when the message recorded no generation time. */
const rateText = (message: ChatMessage) => {
  const rate = outputRateOf(message)

  return isNil(rate) ? undefined : t('chat.outputSpeed', { rate: rate.toFixed(1) })
}

const messageTime = useMessageTime()

const send = (
  text: string,
  html: string,
  immediate: boolean,
  sessionRefs: ChatSessionRef[],
  agentRefs: ChatAgentRef[],
) => {
  void chat.send(text, html, { immediate, sessionRefs, agentRefs })
}

// A chip is sent as the user's own message; the box, its draft and its pictures are left alone
const sendSuggestion = (text: string) => {
  if (chatStreaming.value || composerEditing.value) {
    return
  }

  void chat.send(text, '', { fromSuggestion: true })
}

// --- what a message offers ----------------------------------------------------------------------
// The rules live in message-capabilities.ts; the page supplies the facts they read.

const isWritable = computed(() => !archived.value)

const draftWithoutModel = computed(() => isDraft.value && modelUnavailable.value)

const {
  lastReplyId,
  canRegenerate,
  canContinue,
  canForkReply,
  canShowSuggestions,
  canRewind,
  canCopyReply,
  hasVariants,
} = createMessageCapabilities({
  items: historyMessages,
  streaming: chatStreaming,
  writable: isWritable,
  editing: composerEditing,
  followUps: computed(() => appSettings.value.toolsFollowUpSuggestions),
})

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

let stopEarlierTracking: (() => void) | undefined

const earlierContent = shallowRef<HTMLElement>()
let earlierContentResized: (() => void) | undefined

// Shares pxd's pooled native observer instead of creating another instance for each page load.
useResizeObserver(
  () => earlierContent.value,
  () => earlierContentResized?.(),
)

const scrollContainer = () => {
  const root = bubbleGroupRef.value?.$el as HTMLElement | undefined

  return root?.querySelector<HTMLElement>('.pxd-stick-to-bottom--wrapper') ?? null
}

const messageElement = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)

const messageOffsetIn = (container: HTMLElement, element: HTMLElement) =>
  element.getBoundingClientRect().top - container.getBoundingClientRect().top

const scrollKeys = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']
const editableTags = ['INPUT', 'TEXTAREA', 'SELECT']

// Markdown, prompt folds and pictures keep changing heights above the old first message after the
// page lands; hold that message at its viewport offset until the content settles.
const loadEarlierOnce = async () => {
  tocRevealer.cancel()
  stopEarlierTracking?.()

  const first = activeChat.value?.session.messages[0]
  const container = scrollContainer()
  const content = container?.querySelector<HTMLElement>('.pxd-stick-to-bottom--content')
  const anchorId = first?.id
  const anchor = container && anchorId ? messageElement(container, anchorId) : null
  const anchorOffset = container && anchor ? messageOffsetIn(container, anchor) : undefined
  const abort = new AbortController()

  let stopped = false
  let quietTimer: ReturnType<typeof setTimeout> | undefined
  let maxTimer: ReturnType<typeof setTimeout> | undefined

  const stop = () => {
    if (stopped) {
      return
    }

    stopped = true
    clearTimeout(quietTimer)
    clearTimeout(maxTimer)
    earlierContentResized = undefined
    earlierContent.value = undefined
    abort.abort()

    if (stopEarlierTracking === stop) {
      stopEarlierTracking = undefined
    }
  }

  stopEarlierTracking = stop

  if (!container) {
    try {
      await chat.loadEarlier()
    } finally {
      stop()
    }

    return
  }

  bindScrollActivity(container, abort.signal, stop)

  try {
    await chat.loadEarlier()

    if (stopped) {
      return
    }

    await nextTick()

    if (stopped) {
      return
    }

    if (activeChat.value?.session.messages[0]?.id === anchorId) {
      stop()

      return
    }

    const quiet = () => {
      clearTimeout(quietTimer)
      quietTimer = setTimeout(stop, 1200)
    }

    const settle = () => {
      if (stopped) {
        return
      }

      const element = anchorId ? messageElement(container, anchorId) : null

      if (!element || isNil(anchorOffset)) {
        stop()

        return
      }

      const delta = messageOffsetIn(container, element) - anchorOffset

      if (Math.abs(delta) > 0.5) {
        container.scrollTop += delta
        quiet()
      }
    }

    settle()

    if (content) {
      earlierContentResized = () => {
        settle()

        if (!stopped) {
          quiet()
        }
      }
      earlierContent.value = content
    }

    quiet()
    maxTimer = setTimeout(stop, 10_000)
  } catch {
    stop()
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
      stopEarlierTracking?.()
      earlierLoad = chat.loadEarlier().finally(() => {
        earlierLoad = null
      })
    }
  }

  return earlierLoad
}

const earlierAutoloadDistance = 160
let stopEarlierAutoload: (() => void) | undefined
let clearEarlierAutoloadIntent: (() => void) | undefined

/** Approaching the top with an upward user scroll fetches the previous page without a click. */
const bindEarlierAutoload = () => {
  stopEarlierAutoload?.()
  stopEarlierAutoload = undefined
  clearEarlierAutoloadIntent = undefined

  if (isDraft.value) {
    return
  }

  const container = scrollContainer()

  if (!container) {
    return
  }

  const abort = new AbortController()
  const { signal } = abort
  let intentUntil = 0
  let draggingScrollbar = false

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
  window.addEventListener('pointerup', () => (draggingScrollbar = false), { signal })

  stopEarlierAutoload = () => abort.abort()
}

const focusComposer = () => composerRef.value?.focus()

const findBarRef = shallowRef<{ focusInput: () => void }>()

const chatFind = useChatFind({
  scrollContainer,
  hasEarlier: () => hasEarlier.value,
  loadEarlier,
  beforeScroll: () => {
    stopEarlierTracking?.()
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
    stopEarlierTracking?.()

    void open(id).then(focusComposer)
  },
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
  void open(props.sessionId).then(focusComposer)
})

onBeforeUnmount(() => {
  tocRevealer.cancel()
  stopEarlierTracking?.()
  stopEarlierAutoload?.()
  clearEarlierAutoloadIntent = undefined
})
</script>

<template>
  <section
    class="chat-view relative h-full min-h-0 flex flex-col overflow-hidden"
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

      <div v-if="isDraft" class="h-full flex items-center justify-center px-6 pbe-10">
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
          <div v-if="hasEarlier" class="flex justify-center py-2">
            <PButton variant="ghost" :loading="chatLoadingEarlier" @click="loadEarlier()">
              {{ t('chat.loadEarlier') }}
            </PButton>
          </div>
        </template>

        <template #item="{ item }">
          <ChatHistoryMessage :message="item" :subagents="subagents">
            <template v-if="item.role === 'assistant' && filesOf(item).length" #reply-after>
              <ChatFileChanges class="mbs-1" :files="filesOf(item)" :seq="changesSeqOfItem(item)" />
            </template>

            <template v-if="item.role === 'assistant'" #reply-footer>
              <div v-if="canShowSuggestions(item)" class="flex flex-wrap gap-1.5 mbe-3">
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

              <div
                class="flex min-h-6 min-w-0 max-w-full items-center gap-1 text-foreground-secondary has-[button:first-child]:-ms-1"
              >
                <template v-if="hasVariants(item)">
                  <PButton
                    icon-only
                    size="xxs"
                    variant="ghost"
                    class="shrink-0"
                    :disabled="switchingVariant || chatStreaming"
                    :title="t('chat.previousVersion')"
                    @click="switchVariant(item.id, -1, $event)"
                  >
                    <ITablerChevronLeft class="text-gray-900" />
                  </PButton>

                  <span class="meta-info-item shrink-0">
                    {{ (item.variantIndex ?? 0) + 1 }} / {{ item.variantCount }}
                  </span>

                  <PButton
                    icon-only
                    size="xxs"
                    variant="ghost"
                    class="shrink-0"
                    :disabled="switchingVariant || chatStreaming"
                    :title="t('chat.nextVersion')"
                    @click="switchVariant(item.id, 1, $event)"
                  >
                    <ITablerChevronRight class="text-gray-900" />
                  </PButton>
                </template>

                <PButton
                  v-if="canContinue(item)"
                  icon-only
                  size="xxs"
                  variant="ghost"
                  class="shrink-0"
                  :disabled="continuing"
                  :title="t('chat.continue')"
                  @click="continueReply(item.id)"
                >
                  <ITablerPlayerPlay class="text-gray-900" />
                </PButton>

                <PCopyButton
                  v-if="canCopyReply(item)"
                  icon
                  size="xxs"
                  variant="ghost"
                  class="shrink-0 text-gray-900"
                  :title="t('chat.copy')"
                  :content="item.content"
                />

                <PButton
                  v-if="canForkReply(item)"
                  icon-only
                  size="xxs"
                  variant="ghost"
                  class="shrink-0"
                  :disabled="!isNil(forkingSeq)"
                  :title="t('chat.fork')"
                  @click="fork(item.seq)"
                >
                  <ITablerGitFork class="text-gray-900" />
                </PButton>
                
                <PButton
                  v-if="canRegenerate(item)"
                  icon-only
                  size="xxs"
                  variant="ghost"
                  class="shrink-0"
                  :disabled="regenerating"
                  :title="t('chat.regenerate')"
                  @click="regenerate(item.id)"
                >
                  <ITablerRefresh class="text-gray-900" />
                </PButton>

                <span v-if="!isNil(item.durationMs)" class="meta-info-item ms-1 shrink-0">
                  {{ durationText(item.durationMs) }}
                </span>

                <span v-if="rateText(item)" class="meta-info-item shrink-0">
                  {{ rateText(item) }}
                </span>

                <span v-if="item.model" class="meta-info-item min-w-0 truncate">
                  {{ item.model.providerId }}/{{ item.model.modelId }}
                </span>

                <span class="meta-info-item shrink-0">{{ messageTime(item.createdAt) }}</span>
              </div>
            </template>

            <template v-if="item.role !== 'assistant' && !isWakeupMessage(item)" #prompt-footer>
              <PButton
                v-if="canRewind"
                icon-only
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :title="t('chat.rollback')"
                @click="rewind(item)"
              >
                <ITablerArrowBackUp />
              </PButton>

              <PCopyButton
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :content="promptTextOf(item)"
                :title="t('chat.copy')"
              />
            </template>
          </ChatHistoryMessage>

          <div
            v-if="compactionPoint && item.seq === compactionPoint.compactedSeq"
            class="flex flex-col gap-2 py-2"
          >
            <div class="flex items-center gap-2 text-xs text-foreground-secondary">
              <div class="border-t flex-1" />

              <ITablerHistory aria-hidden="true" class="size-em shrink-0" />
              <span class="min-w-0 text-center">{{ compactionLabel(compactionPoint) }}</span>

              <PButton
                size="xxs"
                variant="ghost"
                :aria-expanded="isSummaryOpen(compactionPoint)"
                @click="toggleCompactionSummary(compactionPoint)"
              >
                {{
                  isSummaryOpen(compactionPoint)
                    ? t('chat.context.hideSummary')
                    : t('chat.context.showSummary')
                }}
              </PButton>

              <div class="border-t flex-1" />
            </div>

            <div
              v-if="isSummaryOpen(compactionPoint)"
              class="rounded-xl border bg-background-100 px-3.5 py-2.5"
            >
              <ChatMarkdown
                v-for="(segment, index) in compactionPoint.segments"
                :key="index"
                :value="segment.summary"
                compact
              />
            </div>
          </div>
        </template>

        <template #footer>
          <ChatLiveTail show-elapsed show-send-now :subagents="subagents" />
        </template>
      </PBubbleGroup>
    </div>

    <div
      class="chat-composer-container mx-auto relative flex flex-col px-2 min-h-41 justify-end pbe-2 gap-1 w-full"
    >
      <PAlert v-if="archived" :text="t('chat.archivedNotice')">
        <template #action>
          <PButton size="xs" @click="restoreChat">{{ t('chat.unarchive') }}</PButton>
        </template>
      </PAlert>
      <template v-else>
        <PAlert v-if="showConnectionWarning" variant="warning">
          <template #action>
            <PButton
              v-if="connectionIsStoppedCodespace"
              size="xs"
              variant="primary"
              :loading="startingCodespace"
              :disabled="startingCodespace"
              @click="startCodespaceConnection"
            >
              {{ t('chat.codespace.start') }}
            </PButton>

            <PButton
              v-else
              size="xs"
              :loading="retryingConnection"
              :disabled="retryingConnection"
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

          {{ connectionWarning?.text }}
        </PAlert>

        <ChatRunPanels />

        <ChatComposer
          ref="composerRef"
          :subagents="subagents"
          @send="send"
          @cancel-edit="chat.cancelEdit"
        />
      </template>
    </div>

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
  </section>
</template>

<style>
.chat-view {
  --container-max-width: 50rem;
}

.pxd-stick-to-bottom .pxd-fader--item,
.pxd-stick-to-bottom--content {
  max-width: var(--container-max-width);
  margin-inline: auto;
}

.chat-composer-container {
  max-width: calc(var(--container-max-width) + 2rem);
}

.pxd-stick-to-bottom--wrapper {
  padding-inline: 0.75rem;
}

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
