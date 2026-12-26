<script setup lang="ts">
import type {
  ChatContextCompaction,
  ChatMessage,
  ChatPart,
  ChatQueuedPrompt,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSessionRef,
} from '../../../shared/chat/chat.js'
import type { ChatAttachment } from '../../composables/chat/session.js'
import type {
  AnchorItem,
  BubbleGroup,
  VirtualListScrollSource,
  VirtualListScrollToOptions,
} from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { useDelayChange } from 'pxd/composables/use-delay-change'
import { useMessage } from 'pxd/composables/use-message'
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
import { isNil } from 'pxd/utils/is'
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import ITablerChevronLeft from '~icons/tabler/chevron-left'
import ITablerChevronRight from '~icons/tabler/chevron-right'
import ITablerHistory from '~icons/tabler/history'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import ITablerSend from '~icons/tabler/send'
import ITablerSparkles from '~icons/tabler/sparkles'
import ITablerX from '~icons/tabler/x'
import {
  defaultChatContainerId,
  imagesOf,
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
import { appSettings } from '../../composables/use-app-settings.js'
import { useConnectionDisplay } from '../../composables/use-connection-display.js'
import { connectionOverviewOf, ensureConnection } from '../../composables/use-connections.js'
import { useMessageTime } from '../../composables/use-message-time.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { provideChatTranscript } from '../../contexts/chat-transcript.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import ChatComposer from './ChatComposer.vue'
import ChatFileChanges from './ChatFileChanges.vue'
import ChatFindBar from './ChatFindBar.vue'
import ChatImageChips from './ChatImageChips.vue'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatPromptBubble from './ChatPromptBubble.vue'
import ChatPromptMessage from './ChatPromptMessage.vue'
import ChatPromptText from './ChatPromptText.vue'
import ChatReplyBubble from './ChatReplyBubble.vue'
import ChatRollbackDialog from './ChatRollbackDialog.vue'
import ChatRunPanels from './ChatRunPanels.vue'
import ChatSessionChips from './ChatSessionChips.vue'
import ChatTocRail from './ChatTocRail.vue'
import {
  createMessageCapabilities,
  changesFor,
  changesSeqOf,
  isStreaming,
  suggestionsFor,
  type ChatListItem,
} from './message-capabilities.js'
import { splitReplySegments, type ReplySegment } from './part-rules.js'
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
  compacting: chatCompacting,
  switching: chatSwitching,
  parts: chatParts,
  replyId: chatReplyId,
  loading: chatLoading,
  loadingEarlier: chatLoadingEarlier,
  error: chatError,
  draft: isDraft,
  editing: composerEditing,
  queue,
} = chat

const { panel } = usePanesContext()

provideChatTranscript({
  containerId: computed(() => chat.chat.value?.session.containerId),
  approval: chat.approval,
  answerApproval: chat.answerApproval,
  openSubagent: (childId, title) => {
    const current = chat.chat.value

    if (!current) {
      return
    }

    panel.open({ kind: 'subagents', sessionId: current.session.id, childId, title })
  },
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

const loadEarlierId = '__loadEarlier__'

type EarlierItem = { id: typeof loadEarlierId; kind: 'earlier' }
type PendingSteerItem = { id: string; kind: 'pendingSteer'; prompt: ChatQueuedPrompt }
type CompactionItem = { id: string; kind: 'compaction'; compaction: ChatContextCompaction }
type ChatViewItem = ChatListItem | EarlierItem | PendingSteerItem | CompactionItem

const compactionId = '__compaction__'

const isEarlier = (item: ChatViewItem): item is EarlierItem =>
  'kind' in item && item.kind === 'earlier'

const isPendingSteer = (item: ChatViewItem): item is PendingSteerItem =>
  'kind' in item && item.kind === 'pendingSteer'

const isCompaction = (item: ChatViewItem): item is CompactionItem =>
  'kind' in item && item.kind === 'compaction'

// A steered prompt waits at the end of the transcript until the run absorbs it into the reply, where
// the prompt part keeps the queue item's id
const shownPromptIds = computed(() => {
  const ids = new Set<string>()
  const last = activeChat.value?.session.messages.at(-1)

  for (const part of [
    ...(last?.role === 'assistant' ? (last.parts ?? []) : []),
    ...chatParts.value,
  ]) {
    if (part.type === 'prompt') {
      ids.add(part.id)
    }
  }

  return ids
})

const pendingSteers = computed<PendingSteerItem[]>(() =>
  queue.value
    .filter((prompt) => prompt.mode === 'steer' && !shownPromptIds.value.has(prompt.id))
    .map((prompt) => ({
      id: `pending-steer:${prompt.id}`,
      kind: 'pendingSteer' as const,
      prompt,
    })),
)

const pendingPromptText = (prompt: ChatQueuedPrompt) => {
  if (prompt.display) {
    return prompt.display
  }

  if (prompt.text) {
    return prompt.text
  }

  if (prompt.imageCount) {
    return t('chat.imageCount', { count: prompt.imageCount })
  }

  return prompt.sessionRefCount
    ? t('chat.sessionRef.count', { count: prompt.sessionRefCount }, prompt.sessionRefCount)
    : ''
}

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

/** The reply is still empty, so this is what says the request is alive — and when it is being repeated. */
const waitingText = computed(() => {
  const retrying = activeChat.value?.retrying

  return retrying
    ? t('chat.retrying', { attempt: retrying.attempt, attempts: retrying.attempts })
    : t('chat.waiting')
})

/** The fold point lives in the session, and only marks the transcript when that message is loaded. */
const compactionMarker = computed<CompactionItem | null>(() => {
  const point = activeChat.value?.session.compaction

  return point ? { id: compactionId, kind: 'compaction', compaction: point } : null
})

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

const chatItems = computed<ChatListItem[]>(() => {
  const messages = activeChat.value?.session.messages ?? []
  const replyId = chatReplyId.value

  // Until the main process names the reply there is no id the finished row will share
  if (!chatStreaming.value || !replyId) {
    return messages
  }

  // The finished reply can land one event before `streaming` clears; hide it until then
  return [...messages.filter((item) => item.id !== replyId), { id: replyId, kind: 'streaming' }]
})

type KeyedViewItem = ChatViewItem & { viewKey: string }

const keyedItem = (item: ChatViewItem): KeyedViewItem => ({
  ...item,
  // A fork's copy keeps the key of the message it came from, so opening the fork patches the
  // rows in place instead of remounting the conversation and resetting folds, pictures and scroll.
  viewKey:
    isEarlier(item) || isPendingSteer(item) || isCompaction(item) || isStreaming(item)
      ? item.id
      : chat.rowKeyOf(item),
})

const viewItems = computed<KeyedViewItem[]>(() => {
  const marker = compactionMarker.value
  const items: ChatViewItem[] = []
  let placed = false

  for (const item of chatItems.value) {
    items.push(item)

    if (marker && !placed && !isStreaming(item) && item.seq === marker.compaction.compactedSeq) {
      items.push(marker)
      placed = true
    }
  }

  items.push(...pendingSteers.value)

  const keyed = items.map(keyedItem)

  return hasEarlier.value ? [keyedItem({ id: loadEarlierId, kind: 'earlier' }), ...keyed] : keyed
})

const isAssistantItem = (item: ChatListItem) => isStreaming(item) || item.role === 'assistant'

// The row slot reruns whenever the streaming parts change; history parts keep their array identity,
// so reusing their segments keeps every mounted ChatReply from recomputing on each delta.
const replySegments = new WeakMap<readonly ChatPart[], ReplySegment[]>()
const emptyReplySegments = splitReplySegments([])

const segmentsOfItem = (item: ChatListItem) => {
  let parts: readonly ChatPart[] | undefined

  if (isStreaming(item)) {
    parts = chatParts.value
  } else if (item.role === 'assistant') {
    parts = item.parts
  }

  if (!parts) {
    return emptyReplySegments
  }

  let segments = replySegments.get(parts)

  if (!segments) {
    segments = splitReplySegments(parts)
    replySegments.set(parts, segments)
  }

  return segments
}

const replyMessageIdOf = (item: ChatListItem) =>
  isStreaming(item) ? (chatReplyId.value ?? '__streaming__') : item.id

const filesOf = (item: ChatListItem) =>
  isStreaming(item) || item.role !== 'assistant' ? [] : changesFor(item)

const changesSeqOfItem = (item: ChatListItem) =>
  isStreaming(item) || item.role !== 'assistant' ? 0 : changesSeqOf(item)

const tocEntries = computed<ChatTocEntry[]>(() =>
  (activeChat.value?.session.history.entries ?? []).flatMap((entry) =>
    entry.role === 'user'
      ? [
          {
            id: entry.id,
            label: entry.prompt?.text || t('chat.imageCount', { count: entry.prompt?.images ?? 0 }),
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

  viewItems.value.forEach((item, index) => {
    if (!isEarlier(item)) {
      indexes.set(item.id, index)
    }
  })

  return indexes
})

const bindScrollCancel = (onCancel: () => void) => {
  const container = scrollContainer()

  if (!container) {
    return () => undefined
  }

  const abort = new AbortController()
  const { signal } = abort

  container.addEventListener('wheel', onCancel, { passive: true, signal })
  container.addEventListener('touchmove', onCancel, { passive: true, signal })
  container.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target === container) {
        onCancel()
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
        onCancel()
      }
    },
    { signal },
  )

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

const elapsedText = (times: { dd: string; hh: string; mm: string; ss: string }) => {
  const hours = Number(times.dd) * 24 + Number(times.hh)
  const minutes = Number(times.mm)
  const seconds = Number(times.ss)

  return durationText(((hours * 60 + minutes) * 60 + seconds) * 1000)
}

// Seeded once per run: a computed would read Date.now() again on every event and restart the count.
const liveStartAt = shallowRef<number>()

watch(
  [() => activeChat.value?.startedAt, () => activeChat.value?.resumeDurationMs],
  ([startedAt, resumeDurationMs]) => {
    liveStartAt.value = isNil(startedAt)
      ? undefined
      : Math.max(0, Date.now() - startedAt) + (resumeDurationMs ?? 0)
  },
  { immediate: true },
)

const finishedAt = computed(() => activeChat.value?.durationMs)

/** Localised; `undefined` when the message recorded no generation time. */
const rateText = (message: ChatMessage) => {
  const rate = outputRateOf(message)

  return isNil(rate) ? undefined : t('chat.outputSpeed', { rate: rate.toFixed(1) })
}

const messageTime = useMessageTime()

const send = (text: string, html: string, immediate: boolean, sessionRefs: ChatSessionRef[]) => {
  void chat.send(text, html, { immediate, sessionRefs })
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
  items: chatItems,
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
  if (restore !== 'code') {
    const content = target?.content ?? ''
    const refs = target ? sessionRefsOf(target.message) : []

    chat.dropEdit()
    chat.setComposer(content, refs.length ? restorePromptHtml(content, refs) : undefined)
    chat.clearAttachments()
    chat.addAttachments(target?.images ?? [])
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

  const { signal } = abort

  container.addEventListener('wheel', stop, { passive: true, signal })
  container.addEventListener('touchmove', stop, { passive: true, signal })
  container.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target === container) {
        stop()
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
        stop()
      }
    },
    { signal },
  )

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
  container.addEventListener('wheel', markIntent, { passive: true, signal })
  container.addEventListener('touchmove', markIntent, { passive: true, signal })
  container.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target === container) {
        draggingScrollbar = true
      }
    },
    { signal },
  )
  window.addEventListener('pointerup', () => (draggingScrollbar = false), { signal })
  window.addEventListener(
    'keydown',
    (event) => {
      const target = event.target
      const editable =
        target instanceof HTMLElement &&
        (target.isContentEditable || editableTags.includes(target.tagName))

      if (scrollKeys.includes(event.key) && !editable) {
        markIntent()
      }
    },
    { signal },
  )

  stopEarlierAutoload = () => abort.abort()
}

const focusComposer = () => composerRef.value?.focus()

const findBarRef = shallowRef<InstanceType<typeof ChatFindBar>>()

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
    bubbleGroupRef.value?.forceStickToBottom()

    void open(id).then(focusComposer)
  },
)

watch([isDraft, () => activeChat.value?.session.id], () => bindEarlierAutoload(), { flush: 'post' })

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
        v-else
        ref="bubbleGroupRef"
        class="min-h-0 flex-1 h-full scrollbar-gutter-stable"
        data-key="viewKey"
        :data="viewItems"
      >
        <template #item="{ item }">
          <div v-if="isEarlier(item)" class="flex justify-center py-2">
            <PButton variant="ghost" :loading="chatLoadingEarlier" @click="loadEarlier()">
              {{ t('chat.loadEarlier') }}
            </PButton>
          </div>

          <PBubble
            v-else-if="isPendingSteer(item)"
            :data-message-id="item.id"
            role="user"
            variant="default"
            class="pbe-1.5"
            data-pending-steer
          >
            <ChatPromptMessage
              v-if="pendingPromptText(item.prompt)"
              :text="pendingPromptText(item.prompt)"
              message-id=""
            />

            <template #footer>
              <PButton
                v-if="!chatStreaming"
                icon-only
                size="xxs"
                variant="ghost"
                :title="t('chat.queueSendNow')"
                @click="chat.sendQueuedNow(item.prompt.id)"
              >
                <ITablerSend />
              </PButton>
              <PButton
                icon-only
                size="xxs"
                variant="ghost"
                :title="t('chat.queueEdit')"
                @click="chat.editQueued(item.prompt.id)"
              >
                <ITablerPencil />
              </PButton>
              <PButton
                icon-only
                size="xxs"
                variant="ghost"
                :title="t('chat.queueRemove')"
                @click="chat.removeQueued(item.prompt.id)"
              >
                <ITablerX />
              </PButton>
            </template>
          </PBubble>

          <div v-else-if="isCompaction(item)" class="flex flex-col gap-2 py-2">
            <div class="flex items-center gap-2 text-xs text-foreground-secondary">
              <div class="border-t flex-1" />

              <ITablerHistory aria-hidden="true" class="size-em shrink-0" />
              <span class="min-w-0 text-center">{{ compactionLabel(item.compaction) }}</span>

              <PButton
                size="xxs"
                variant="ghost"
                :aria-expanded="isSummaryOpen(item.compaction)"
                @click="toggleCompactionSummary(item.compaction)"
              >
                {{
                  isSummaryOpen(item.compaction)
                    ? t('chat.context.hideSummary')
                    : t('chat.context.showSummary')
                }}
              </PButton>

              <div class="border-t flex-1" />
            </div>

            <div
              v-if="isSummaryOpen(item.compaction)"
              class="rounded-xl border bg-background-100 px-3.5 py-2.5"
            >
              <ChatMarkdown
                v-for="(segment, index) in item.compaction.segments"
                :key="index"
                :value="segment.summary"
                compact
              />
            </div>
          </div>

          <template v-else-if="isAssistantItem(item)">
            <template v-for="segment in segmentsOfItem(item)" :key="segment.key">
              <ChatPromptBubble
                v-if="segment.kind === 'prompt'"
                :text="segment.part.text"
                :display="segment.part.display"
                :images="segment.part.images"
                :session-refs="segment.part.sessionRefs"
                :message-id="replyMessageIdOf(item)"
                data-prompt-part
              />

              <ChatReplyBubble
                v-else
                :message-id="replyMessageIdOf(item)"
                :data-message-id="segment.last ? item.id : undefined"
                :parts="segment.parts"
                :streaming="isStreaming(item)"
                :waiting="
                  isStreaming(item) && segment.last && !chatCompacting ? waitingText : undefined
                "
                :stopped="!isStreaming(item) && item.stopped"
                :error="isStreaming(item) ? undefined : item.error"
                :interrupted="!isStreaming(item) && item.interrupted"
              >
                <template v-if="segment.last" #after>
                  <ChatFileChanges
                    v-if="filesOf(item).length"
                    class="mbs-1"
                    :files="filesOf(item)"
                    :seq="changesSeqOfItem(item)"
                  />
                </template>

                <template #footer>
                  <template v-if="segment.last && isStreaming(item)">
                    <PCountdown
                      v-if="!isNil(liveStartAt)"
                      count-up
                      :enabled="isNil(finishedAt)"
                      :start-at="finishedAt ?? liveStartAt"
                      class="text-foreground-secondary leading-6 flex! ps-0.5 min-h-6 items-center"
                    >
                      <template #default="{ times }">
                        {{ t('chat.streamingElapsed', { duration: elapsedText(times) }) }}
                      </template>
                    </PCountdown>
                  </template>

                  <template v-else-if="segment.last && item.role === 'assistant'">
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
                      class="flex min-h-6 min-w-0 max-w-full items-center gap-1 text-foreground-secondary [&>button:first-child]:-ms-0.75"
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
                </template>
              </ChatReplyBubble>
            </template>
          </template>

          <PBubble
            v-else
            :data-message-id="item.id"
            role="user"
            variant="secondary"
            class="pbe-1.5"
          >
            <ChatPromptText v-if="promptTextOf(item)" :text="promptTextOf(item)" />

            <ChatImageChips
              v-if="imagesOf(item).length"
              :message-id="item.id"
              :parts="imagesOf(item)"
            />

            <ChatSessionChips v-if="sessionRefsOf(item).length" :parts="sessionRefsOf(item)" />

            <template #footer>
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
          </PBubble>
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

        <ChatComposer ref="composerRef" @send="send" @cancel-edit="chat.cancelEdit" />
      </template>
    </div>

    <div
      v-if="dragActive"
      class="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background-200/95 p-4 text-center text-sm text-foreground-secondary"
    >
      {{ t('chat.dropFiles') }}
    </div>

    <ChatRollbackDialog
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
  --container-max-width: 52rem;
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

[data-role='assistant'] .pxd-bubble--content,
[data-role='assistant'] .pxd-bubble--wrapper {
  width: 100%;
  padding: 0;
  border-radius: 0;
  overflow: visible;
}

.pxd-mention--editor,
.pxd-bubble--content {
  font-size: 0.9375rem;
}

.pxd-bubble-group--item {
  content-visibility: auto;
  contain-intrinsic-size: auto 120px;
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
