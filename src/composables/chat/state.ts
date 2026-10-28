import type {
  ChatContainer,
  ChatEvent,
  ChatPart,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
} from '../../../shared/chat/chat.js'
import { computed, readonly, ref } from 'vue'
import { defaultChatThinkingLevel } from '../../../shared/chat/chat.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * The chat's renderer state and the projection the views read. One source for the open conversation:
 * `streaming`, `partial` and the run error are fields of this state, so a delta and a state event
 * cannot leave two copies of the same fact disagreeing. The refs marked as internal are written by
 * the sibling modules in this directory (composer, conversations); everything outside reads the
 * computed projections.
 */

export const sessions = ref<ChatSessionSummary[]>([])
export const containers = ref<ChatContainer[]>([])
export const active = ref<ChatSessionState | null>(null)
/** The conversation a mounted view shows; `active` outlives navigation and cannot say. */
export const viewing = ref<string | null>(null)
// A draft is a conversation with no stored session yet: `active` holds a synthesised state and this
// flag decides whether the first message creates the session or appends to one.
export const activeDraft = ref(false)
// A failure of the call itself (transport, IPC) rather than of the run; the run reports its own error
// inside `active`.
export const requestError = ref('')
export const loading = ref(false)

/** The sidebar's main list. Archived conversations are exported separately, not dropped. */
export const chatSessions = computed(() => sessions.value.filter((session) => !session.archived))
export const archivedChatSessions = computed(() =>
  sessions.value.filter((session) => session.archived),
)
export const chatContainers = computed<readonly ChatContainer[]>(() => containers.value)
export const activeChat = readonly(active)
export const chatPartial = computed(() => active.value?.partial ?? '')
export const chatParts = computed<readonly ChatPart[]>(() => active.value?.parts ?? [])
/** The question the open run is blocked on; the form is shown whenever it is set. */
export const chatQuestionnaire = computed(() => active.value?.questionnaire)
/** The tool budget the open run is paused on; the prompt is shown while it is set. */
export const chatPause = computed(() => active.value?.pause)

/**
 * Texts handed to the send button while a reply is streaming, sent in order when it ends. Volatile on
 * purpose: the queue only exists to bridge one run, and a closed window has nothing left to queue.
 */
export const chatQueue = ref<{ id: string; text: string }[]>([])

export const removeQueuedMessage = (id: string) => {
  chatQueue.value = chatQueue.value.filter((item) => item.id !== id)
}
/** The plan the todoList tool maintains; the panel is shown while it holds anything. */
export const chatTodos = computed(() => active.value?.session.todos ?? [])
export const chatEffort = computed<ChatThinkingLevel>(
  () => active.value?.session.effort ?? defaultChatThinkingLevel,
)
export const chatStreaming = computed(() => active.value?.streaming ?? false)
/** A summary is being written for the open conversation; sending waits for it to finish. */
export const chatCompacting = computed(() => active.value?.compacting ?? false)
export const chatLoading = readonly(loading)

// The run's parts arrive one by one; a part that is already there is replaced, which is what lets a
// finished thinking block or tool result land on the card the stream created.
const withPart = (state: ChatSessionState, part: ChatPart): ChatSessionState => ({
  ...state,
  parts: state.parts.some((entry) => entry.id === part.id)
    ? state.parts.map((entry) => (entry.id === part.id ? part : entry))
    : [...state.parts, part],
})

export const handleEvent = (event: ChatEvent) => {
  if (event.type === 'sessions') {
    sessions.value = event.sessions
    return
  }

  if (event.type === 'containers') {
    containers.value = event.containers
    return
  }

  if (event.type === 'state') {
    const current = active.value

    if (!current || current.session.id !== event.state.session.id) {
      return
    }

    active.value = event.state

    // The run of the conversation on screen just ended: the view that rendered the reply is the one
    // report that cannot be stale, so it clears the mark the main process may have missed. Judged off
    // `viewing`, not the cache: a reply that lands while the user is on another page is still unread.
    if (viewing.value === event.state.session.id && current.streaming && !event.state.streaming) {
      void api?.chat.markRead(event.state.session.id).catch(() => undefined)
    }

    return
  }

  const state = active.value

  if (!state || state.session.id !== event.sessionId) {
    return
  }

  if (event.type === 'part') {
    active.value = withPart(state, event.part)
    return
  }

  // A delta carries one chunk, so it is appended rather than replacing the accumulated text. The
  // next state event re-sends the authoritative run, so a chunk that arrives out of order is
  // corrected instead of corrupting the bubble.
  if (event.type === 'delta') {
    active.value = {
      ...state,
      parts: state.parts.map((part) =>
        part.id === event.partId && part.type !== 'tool'
          ? { ...part, text: part.text + event.delta }
          : part,
      ),
      partial: state.parts.some((part) => part.id === event.partId && part.type === 'text')
        ? state.partial + event.delta
        : state.partial,
    }
  }
}

export const refreshChatState = async () => {
  if (!api) {
    return
  }

  try {
    const [nextSessions, nextContainers] = await Promise.all([
      api.chat.list(),
      api.chat.containers(),
    ])

    sessions.value = nextSessions
    containers.value = nextContainers
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}
