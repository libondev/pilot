import type { AgentRow } from '../../../shared/agents/profile.js'
import type {
  ChatAbortMode,
  ChatAgentRef,
  ChatAnswers,
  ChatApprovalDecision,
  ChatCompactionOutcome,
  ChatDraftImage,
  ChatEffortLevel,
  ChatImage,
  ChatLimitDecision,
  ChatMessage,
  ChatModelRef,
  ChatPart,
  ChatQueuedPrompt,
  ChatRollbackRestore,
  ChatSessionRef,
  ChatSessionState,
  ChatSessionSummary,
} from '../../../shared/chat/chat.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { ChatSessionEvent } from './chat-reduce.js'
import { isNil } from 'pxd/utils/is'
import { escapePlainTextAsHtml, mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, readonly, shallowReadonly, shallowRef, watch } from 'vue'
import {
  agentRefsOf,
  clampEffortLevel,
  defaultChatEffort,
  imagesOf,
  maxChatImages,
  modelValueOf,
  parseModelValue,
  promptTextOf,
  sameModel,
  sessionRefsOf,
} from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import {
  initialWarmMaxChars,
  warmMessagesMarkdown,
  warmSessionMarkdown,
} from '../../components/chat/markdown/parser.js'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { appSettings, setSetting } from '../use-app-settings.js'
import { whenIdle } from '../when-idle.js'
import { sendApproval } from './approvals.js'
import { availableModels, modelEffortLabelsOf, modelEffortLevelsOf } from './catalog.js'
import { applyChatEvent, keepLoadedEarlier } from './chat-reduce.js'
import { clearDraftRow, draftContainerOf, forgetDraft, moveDraft } from './drafts.js'
import { ensureImage } from './images.js'
import { fileMentionHtml, restorePromptHtml } from './session-mentions.js'
import { rememberLastChat, requestError, sessionById } from './state.js'

/**
 * A chat page owns one of these and releases it on unmount; app-wide lists live in the sibling modules.
 */

export type ChatAttachment = ChatImage & { id: string }

const instances = new Set<ReturnType<typeof createChatSession>>()

/**
 * The conversation this window shows: a page opens one at a time, and the title bar reads the same
 * instance the page does, so it needs no copy of its own.
 */
const current = shallowRef<ReturnType<typeof createChatSession> | null>(null)

const prefetchTtlMs = 15_000
const prefetchCap = 8
type PrefetchedSession = { promise: Promise<ChatSessionState | null>; expiresAt: number }
const prefetched = new Map<string, PrefetchedSession>()

export const prefetchChatSession = (id: string) => {
  if (!api || draftContainerOf(id) || current.value?.chat.value?.session.id === id) {
    return
  }

  const now = Date.now()
  const existing = prefetched.get(id)

  if (existing && existing.expiresAt > now) {
    return
  }

  if (existing) {
    prefetched.delete(id)
  }

  if (prefetched.size >= prefetchCap) {
    const oldest = prefetched.keys().next().value

    if (oldest !== undefined) {
      prefetched.delete(oldest)
    }
  }

  const promise = api.chat.get(id).then((snapshot) => {
    if (snapshot) {
      warmSessionMarkdown(snapshot.session.messages)
    }

    return snapshot
  })

  prefetched.set(id, { promise, expiresAt: now + prefetchTtlMs })
  promise.catch(() => {
    if (prefetched.get(id)?.promise === promise) {
      prefetched.delete(id)
    }
  })
}

const takePrefetched = (id: string): Promise<ChatSessionState | null> | undefined => {
  const entry = prefetched.get(id)

  prefetched.delete(id)

  return entry && entry.expiresAt > Date.now() ? entry.promise : undefined
}

export const useCurrentChatSession = () => current

const DRAFT_SAVE_DELAY = 400

/** How long a running conversation may go without an event before the page reads the run back. */
const STALL_MS = 20_000

/**
 * A push repeats the pause the renderer already holds. Every event crosses IPC, so the clone is a new
 * object even when nothing changed, and a form reading the questions would reset on each push.
 */
const keepPauses = (before: ChatSessionState, after: ChatSessionState): ChatSessionState => ({
  ...after,
  questionnaire:
    before.questionnaire?.requestId === after.questionnaire?.requestId
      ? before.questionnaire
      : after.questionnaire,
  pause: before.pause?.requestId === after.pause?.requestId ? before.pause : after.pause,
  approval:
    before.approval?.requestId === after.approval?.requestId ? before.approval : after.approval,
})

/** A read or a send hands back the newest page; messages this page already loaded above it stay. */
const withLoadedEarlier = (latest: ChatSessionState, next: ChatSessionState): ChatSessionState => {
  if (latest.session.id !== next.session.id) {
    return next
  }

  const kept = keepLoadedEarlier(
    latest.session.messages,
    latest.session.history.hasEarlier,
    next.session.messages,
    next.session.history,
  )

  if (
    kept.messages === next.session.messages &&
    kept.hasEarlier === next.session.history.hasEarlier
  ) {
    return next
  }

  return {
    ...next,
    session: {
      ...next.session,
      messages: kept.messages,
      history: { ...next.session.history, hasEarlier: kept.hasEarlier },
    },
  }
}

/** A read generation: only the newest read a page started may apply its result. */
const createGeneration = () => {
  let value = 0

  return {
    current: () => value,
    next: () => {
      value += 1

      return value
    },
    isCurrent: (token: number) => token === value,
  }
}

/** A remembered model whose provider is gone is dropped; one that lost its key still comes back. */
const rememberedChatModel = (): ChatModelRef | null => {
  const remembered = parseModelValue(appSettings.value.chatModel)

  return remembered && availableModels.value.some((model) => sameModel(model, remembered))
    ? remembered
    : null
}

/**
 * The agent the last new chat was started in. A deleted file is kept, so the picker shows it as
 * missing rather than silently falling back.
 */
const rememberedAgent = (): string | null =>
  appSettings.value.chatSquad ? null : appSettings.value.chatAgent || null

const rememberedSquad = (): string | null => appSettings.value.chatSquad || null

const effortForAgent = (agent: AgentRow | null, model: ChatModelRef | null): ChatEffortLevel => {
  if (agent?.effort) {
    return clampEffortLevel(agent.effort, modelEffortLevelsOf(model))
  }

  return rememberedChatEffort(model)
}

const rememberedChatEffort = (model: ChatModelRef | null): ChatEffortLevel =>
  clampEffortLevel(
    (model ? appSettings.value.chatEfforts[modelValueOf(model)] : undefined) ?? defaultChatEffort,
    modelEffortLevelsOf(model),
  )

const rememberChatEffort = (model: ChatModelRef, effort: ChatEffortLevel) => {
  // A new object, so nothing reactive reaches the IPC clone
  void setSetting('chatEfforts', {
    ...appSettings.value.chatEfforts,
    [modelValueOf(model)]: effort,
  })
}

const draftState = (
  id: string,
  containerId: string,
  model: ChatModelRef | null,
  agentId: string | null,
  createdAt = new Date().toISOString(),
  updatedAt = createdAt,
  squadId: string | null = null,
): ChatSessionState => ({
  session: {
    id,
    containerId,
    agentId,
    squadId,
    title: '',
    titleAuto: false,
    createdAt,
    updatedAt,
    model,
    effort: rememberedChatEffort(model),
    messages: [],
    history: { hasEarlier: false, entries: [] },
    todos: [],
  },
  revision: 0,
  streaming: false,
  compacting: false,
  queue: [],
  parts: [],
})

/**
 * A secondary instance (`primary: false`) serves a panel beside the page: it never claims the window's
 * current conversation, the active-conversation report or the last-chat memory.
 */
export const createChatSession = (options: { primary?: boolean } = {}) => {
  const { primary = true } = options
  const state = shallowRef<ChatSessionState | null>(null)
  // Decoupled from `state` so 30Hz streaming deltas only re-render parts, not the whole chat page.
  const liveParts = shallowRef<readonly ChatPart[]>([])

  watch(
    state,
    (next) => {
      liveParts.value = next?.parts ?? []
    },
    { flush: 'sync' },
  )
  /** The open conversation has no stored session yet; its first message creates one. */
  const draft = shallowRef(false)
  const loading = shallowRef(false)
  const loadingEarlier = shallowRef(false)
  /** A draft is being moved to another workspace, so its id must not be sent yet. */
  const switching = shallowRef(false)
  /**
   * The stop this page asked for and has not seen the run end for; null while none is in flight.
   * `afterThinking` waits for the open thought block, `now` cuts at once.
   */
  const stopRequest = shallowRef<ChatAbortMode | null>(null)
  // A failure of the call itself (transport, IPC), not of the run: the run reports inside `state`.
  const error = shallowRef('')
  const composerText = shallowRef('')
  /** The box's mention HTML, chips included; `composerText` is what it converts to. */
  const composerHtml = shallowRef('')
  /** Bumped when another surface adds to the box so the composer can place the caret at its end. */
  const composerFocus = shallowRef(0)
  const composerImages = shallowRef<readonly ChatAttachment[]>([])
  const composerEdit = shallowRef<{ messageId: string } | undefined>()
  /** The conversation reported to the main process as on screen; `state` outlives navigation. */
  const focusedId = shallowRef<string | null>(null)

  /** The newest open wins: a slow reply must not replace the conversation the user switched to. */
  const openEpoch = createGeneration()
  /** A page load of earlier messages is applied only while it is the newest one asked for. */
  const earlierEpoch = createGeneration()
  let draftBeforeEdit: { text: string; html: string; images: readonly ChatAttachment[] } | undefined
  /** Reads back the images of the message being edited; sending waits for it first. */
  let editImagesReady: Promise<void> = Promise.resolve()
  let pendingSave:
    | {
        id: string
        html: string
        containerId: string
        agentId: string | null
        squadId: string | null
        model: ChatModelRef | null
      }
    | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  /** A fork's state read back with the copy, waiting for the route to open it without a mask. */
  let prepared:
    | { id: string; state: ChatSessionState; box: DraftBox; origins: Record<string, string> }
    | undefined
  /** Fork copy message id → source message id: reused row keys keep the copied rows in place. */
  let rowOrigins = new Map<string, string>()

  /** The key a message renders under; a fork's copy keeps the key of the message it was copied from. */
  const rowKeyOf = (message: ChatMessage) => rowOrigins.get(message.id) ?? message.id

  // Streaming deltas mutate the snapshot's parts/revision in place so the page does not rerender;
  // live parts are read through `parts`, never from `chat.value.parts`.
  const chat = computed(() => state.value)
  const streaming = computed(() => state.value?.streaming ?? false)
  const compacting = computed(() => state.value?.compacting ?? false)
  /** The session's queue lives in the main process, so a page leaving cannot strand it in a draft. */
  const queue = computed<readonly ChatQueuedPrompt[]>(() => state.value?.queue ?? [])
  const parts = computed<readonly ChatPart[]>(() => liveParts.value)
  const replyId = computed(() => state.value?.replyId)
  const todos = computed(() => state.value?.session.todos ?? [])
  const effort = computed<ChatEffortLevel>(() => state.value?.session.effort ?? defaultChatEffort)
  const questionnaire = computed(() => state.value?.questionnaire)
  const pause = computed(() => state.value?.pause)
  const approval = computed(() => state.value?.approval)
  /** A run parked on the user sends nothing: silence is the pause, not a lost stream. */
  const waitingForUser = computed(() =>
    Boolean(questionnaire.value || pause.value || approval.value),
  )
  const editing = computed(() => Boolean(composerEdit.value))
  /** The stops the open conversation's model declares; empty means no effort slider. */
  const effortLevels = computed(() => modelEffortLevelsOf(state.value?.session.model))
  const effortLabels = computed(() => modelEffortLabelsOf(state.value?.session.model))
  /** A pending stop waits for the thought being written, so the next click has to force it. */
  const stopping = computed(() => stopRequest.value !== null)
  const waitingForThought = computed(() => stopRequest.value === 'afterThinking')

  const fail = (cause: unknown) => {
    error.value = errorText(cause)
  }

  /** A failure lands in `error` and answers `undefined`, so no caller repeats the guard. */
  const forCurrent = async <T>(
    action: (current: ChatSessionState, bridge: NonNullable<typeof api>) => Promise<T>,
  ): Promise<T | undefined> => {
    const current = state.value

    if (!api || !current) {
      return undefined
    }

    try {
      return await action(current, api)
    } catch (cause) {
      fail(cause)

      return undefined
    }
  }

  // --- a silent run -------------------------------------------------------------------------------

  // Silence reads as a page that stopped hearing the run: a fetch either ends the stream or refills
  // the parts it never got.
  let lastEventAt = 0
  let stallTimer: ReturnType<typeof setTimeout> | undefined

  const resync = async () => {
    const current = state.value

    if (!api || !current) {
      return
    }

    const generation = openEpoch.current()
    const fromSeq = current.session.messages[0]?.seq
    const next = await (
      fromSeq !== undefined
        ? api.chat.get(current.session.id, fromSeq)
        : api.chat.get(current.session.id)
    ).catch(() => undefined)

    // A reply that landed during the read is newer than a state assembled before it; the id alone
    // cannot tell A read twice from A read once, so reopening bumps the generation.
    const latest = state.value

    if (
      !next ||
      !openEpoch.isCurrent(generation) ||
      !latest ||
      latest.session.id !== next.session.id
    ) {
      return
    }

    // Deltas that arrived during the read are newer than the snapshot it was built from
    if (next.revision < latest.revision) {
      return
    }

    state.value = keepPauses(latest, withLoadedEarlier(latest, next))
  }

  const disarmWatchdog = () => {
    if (!isNil(stallTimer)) {
      clearTimeout(stallTimer)
      stallTimer = undefined
    }
  }

  /** Re-arms itself while a run is in flight, so a quiet run costs one read per window. */
  const armWatchdog = () => {
    disarmWatchdog()
    lastEventAt = Date.now()

    if (!streaming.value) {
      return
    }

    const tick = () => {
      stallTimer = undefined

      if (!streaming.value) {
        return
      }

      if (Date.now() - lastEventAt >= STALL_MS && !waitingForUser.value) {
        lastEventAt = Date.now()
        void resync()
      }

      stallTimer = setTimeout(tick, STALL_MS)
    }

    stallTimer = setTimeout(tick, STALL_MS)
  }

  // --- draft saving -------------------------------------------------------------------------------

  const takePendingSave = () => {
    if (!isNil(saveTimer)) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }

    const save = pendingSave
    pendingSave = undefined

    return save
  }

  const persistDraft = (
    id: string,
    html: string,
    containerId: string,
    agentId: string | null,
    model: ChatModelRef | null,
    squadId: string | null = null,
  ) => {
    void api?.chat.saveDraft(id, html, containerId, agentId, model, squadId).catch(() => undefined)
  }

  const flushComposerSave = () => {
    const save = takePendingSave()

    if (!save || !api) {
      return
    }

    // A failed save is not worth interrupting typing for: the next keystroke queues another attempt.
    persistDraft(save.id, save.html, save.containerId, save.agentId, save.model, save.squadId)
  }

  /** A plain value is stored as escaped markup. */
  const setComposer = (value: string, html = '') => {
    composerText.value = value
    composerHtml.value = html || escapePlainTextAsHtml(value)

    // The box is holding an edited prompt, not a draft: queueing it would overwrite the real draft
    if (composerEdit.value) {
      return
    }

    const current = state.value

    if (!current) {
      return
    }

    // A draft has a row from its first keystroke, before any model is picked
    pendingSave = {
      id: current.session.id,
      html: composerHtml.value,
      containerId: current.session.containerId,
      agentId: current.session.agentId,
      squadId: current.session.squadId ?? null,
      model: current.session.model,
    }

    if (!isNil(saveTimer)) {
      clearTimeout(saveTimer)
    }

    saveTimer = setTimeout(flushComposerSave, DRAFT_SAVE_DELAY)
  }

  /** Appends given paths that resolve on the target connection as mention chips at the box's end. */
  const addMentions = async (
    paths: readonly string[],
    connectionId?: ConnectionId,
  ): Promise<boolean> => {
    const target = state.value?.session.id

    if (!api || !target || !paths.length) {
      return false
    }

    const resolved = await withApi(
      (client) => client.files.mention([...paths], connectionId),
      [],
      (cause) => api?.log.error('files:mention failed', String(cause)),
    )

    if (!resolved.length || state.value?.session.id !== target) {
      return false
    }

    const current = composerHtml.value
    const separator = current && !/\s$/.test(mentionHtmlToText(current)) ? ' ' : ''
    const html = `${current}${separator}${fileMentionHtml(resolved)}`

    setComposer(mentionHtmlToText(html), html)
    composerFocus.value += 1

    return true
  }

  const draftImagesPayload = (images: readonly ChatAttachment[]): ChatDraftImage[] =>
    images.map((image) => ({
      id: image.id,
      mimeType: image.mimeType,
      data: image.data,
      ...(image.name ? { name: image.name } : {}),
    }))

  const persistAttachments = () => {
    const id = state.value?.session.id

    if (!api || !id || composerEdit.value) {
      return
    }

    void api.chat
      .saveDraftImages(id, draftImagesPayload(composerImages.value))
      .catch(() => undefined)
  }

  /** The clipboard names an image afresh each time, so the bytes are what is compared. */
  const addAttachments = (images: readonly ChatImage[]): { over: number; duplicates: number } => {
    if (!images.length) {
      return { over: 0, duplicates: 0 }
    }

    const known = new Set(composerImages.value.map((image) => image.data))
    const fresh = images.filter((image) => {
      if (known.has(image.data)) {
        return false
      }

      known.add(image.data)

      return true
    })

    const room = Math.max(0, maxChatImages - composerImages.value.length)
    const fitting = fresh.slice(0, room)

    composerImages.value = [
      ...composerImages.value,
      ...fitting.map((image) => ({ ...image, id: crypto.randomUUID() })),
    ]

    persistAttachments()

    return { over: fresh.length - fitting.length, duplicates: images.length - fresh.length }
  }

  const removeAttachment = (id: string) => {
    composerImages.value = composerImages.value.filter((image) => image.id !== id)
    persistAttachments()
  }

  /** `discardStored` when the pictures already made it into a sent message. */
  const clearAttachments = (discardStored = false) => {
    composerImages.value = []

    if (discardStored) {
      persistAttachments()
    }
  }

  const payloadImages = (images: readonly ChatImage[]): ChatImage[] =>
    images.map((image) => ({
      mimeType: image.mimeType,
      data: image.data,
      ...(image.name ? { name: image.name } : {}),
    }))

  /** Its images are read back by `ensureImage`: their bytes may still be in the database. */
  const beginEdit = async (message: ChatMessage) => {
    draftBeforeEdit = {
      text: composerText.value,
      html: composerHtml.value,
      images: composerImages.value,
    }
    composerEdit.value = { messageId: message.id }
    // A command keeps its shorthand here too: sending re-expands it against the templates of the day
    const shown = promptTextOf(message)
    const refs = sessionRefsOf(message)
    const agentRefs = agentRefsOf(message)
    composerText.value = shown
    composerHtml.value =
      refs.length || agentRefs.length
        ? restorePromptHtml(shown, refs, agentRefs)
        : escapePlainTextAsHtml(shown)

    editImagesReady = Promise.all(
      imagesOf(message).map(async (part) => ({
        id: part.id,
        mimeType: part.mimeType,
        data: (await ensureImage(message.id, part.id))?.data ?? '',
      })),
    ).then((images) => {
      // The box may have been sent, closed or borrowed for another message while the reads were out
      if (composerEdit.value?.messageId === message.id) {
        composerImages.value = images.filter((image) => image.data)
      }
    })
  }

  const cancelEdit = () => {
    const draftBefore = draftBeforeEdit

    composerEdit.value = undefined
    draftBeforeEdit = undefined

    composerImages.value = draftBefore?.images ?? []
    setComposer(draftBefore?.text ?? '', draftBefore?.html ?? '')
    persistAttachments()
  }

  const dropEdit = () => {
    composerEdit.value = undefined
    draftBeforeEdit = undefined
  }

  /** Read before a rollback deletes the message that holds them; the box takes them as draft pictures. */
  const promptAttachments = (message: ChatMessage): Promise<ChatAttachment[]> =>
    Promise.all(
      imagesOf(message).map(async (part) => ({
        id: crypto.randomUUID(),
        mimeType: part.mimeType,
        data: (await ensureImage(message.id, part.id))?.data ?? '',
      })),
    ).then((images) => images.filter((image) => image.data))

  // --- events -------------------------------------------------------------------------------------

  /** Applies a state read back from the main process on top of the messages already on screen. */
  const adoptState = (next: ChatSessionState) => {
    const latest = state.value

    state.value = latest ? withLoadedEarlier(latest, next) : next
  }

  const applySnapshot = (snapshot: ChatSessionState) => {
    const latest = state.value

    // Never overwrite a newer event stream (parts or fast-settled completion/error) with an older snapshot.
    if (
      latest &&
      latest.session.id === snapshot.session.id &&
      latest.revision > snapshot.revision
    ) {
      return
    }

    adoptState(snapshot)
  }

  const handleEvent = (event: ChatSessionEvent) => {
    const current = state.value

    if (!current) {
      return
    }

    const next = applyChatEvent(current, event)

    if (!next) {
      return
    }

    lastEventAt = Date.now()

    if (event.type === 'part' || event.type === 'delta') {
      if (next.parts === current.parts) {
        current.revision = next.revision
        return
      }

      current.parts = next.parts
      current.revision = next.revision
      liveParts.value = next.parts

      return
    }

    if (event.type === 'run') {
      state.value = keepPauses(current, next)

      if (current.streaming && !event.run.streaming) {
        warmSessionMarkdown(next.session.messages, 2)

        // The only report that cannot be stale, so it clears a mark the main process may have missed
        if (focusedId.value === current.session.id) {
          void api?.chat.markRead(current.session.id).catch(() => undefined)
        }
      }

      return
    }

    if (event.type === 'messages' && current.streaming) {
      warmSessionMarkdown(next.session.messages, 2)
    }

    state.value = next
  }

  // --- focus --------------------------------------------------------------------------------------

  const focus = (id: string | null) => {
    if (primary) {
      focusedId.value = id

      api?.chat.setActive(id)
    }
  }

  // A hidden window reports nothing to the main process, so coming back re-states what is on screen
  const onVisible = () => {
    if (primary && !document.hidden) {
      api?.chat.setActive(focusedId.value)
    }
  }

  // --- opening ------------------------------------------------------------------------------------

  const open = async (id: string) => {
    if (!api) {
      return
    }

    if (prepared?.id === id) {
      const { state: next, box, origins } = prepared

      prepared = undefined
      rowOrigins = new Map(Object.entries(origins))
      flushComposerSave()
      dropEdit()
      openEpoch.next()
      earlierEpoch.next()
      loading.value = false
      loadingEarlier.value = false
      draft.value = false
      error.value = ''
      requestError.value = ''
      state.value = next
      composerText.value = box.text
      composerHtml.value = box.html
      composerImages.value = [...box.images]
      focus(id)

      return
    }

    prepared = undefined

    // Whatever is in the box belongs to the conversation being left
    flushComposerSave()
    dropEdit()

    const generation = openEpoch.next()
    earlierEpoch.next()
    loadingEarlier.value = false
    const draftContainer = draftContainerOf(id)

    // A draft is drawn from its id alone, without a loading mask; its stored row only refines it later
    if (draftContainer) {
      state.value = draftState(id, draftContainer, rememberedChatModel(), rememberedAgent())
      draft.value = true
      composerText.value = ''
      composerHtml.value = ''
      composerImages.value = []
    } else {
      loading.value = true
    }

    error.value = ''
    requestError.value = ''

    try {
      const [next, draftRow] = await Promise.all([
        // A known draft cannot be a stored conversation, so it needs no read of its own
        draftContainer ? Promise.resolve(null) : (takePrefetched(id) ?? api.chat.get(id)),
        draftContainer ? api.chat.draft(id) : Promise.resolve(undefined),
      ])
      const stored = draftContainer ? draftRow : (next?.draft ?? undefined)
      const shouldLoadImages = draftContainer || next?.hasDraftImages === true
      const images = shouldLoadImages
        ? api.chat.draftImages(id).catch(() => [])
        : Promise.resolve([])

      if (!openEpoch.isCurrent(generation)) {
        return
      }

      focus(id)

      if (next) {
        await warmMessagesMarkdown(next.session.messages, { maxChars: initialWarmMaxChars })

        if (!openEpoch.isCurrent(generation)) {
          return
        }

        state.value = next
        draft.value = false
        whenIdle(() => {
          if (openEpoch.isCurrent(generation) && state.value?.session.id === id) {
            void warmMessagesMarkdown(next.session.messages)
          }
        })
        // Being on screen is the read receipt, cleared now rather than on the next open
        if (sessionById.value.get(id)?.unread === true) {
          void api.chat.markRead(id).catch(() => undefined)
        }
      } else if (draftContainer) {
        // A new chat has no stored session: its id is the state, the row only refines timestamps
        const storedSquad = stored?.squadId ?? (stored?.agentId ? null : rememberedSquad())
        state.value = draftState(
          id,
          draftContainer,
          stored?.model ?? rememberedChatModel(),
          storedSquad ? (stored?.agentId ?? null) : (stored?.agentId ?? rememberedAgent()),
          stored?.createdAt,
          stored?.updatedAt,
          storedSquad,
        )
        draft.value = true
      } else {
        state.value = null
        draft.value = false
        fail(new AppError('chat.notFound'))
      }

      composerHtml.value = stored?.html ?? ''
      composerText.value = mentionHtmlToText(composerHtml.value)
      composerImages.value = []

      // Whatever the user attached in the meantime wins over the stored draft
      void images.then((value) => {
        if (
          !openEpoch.isCurrent(generation) ||
          !state.value ||
          composerEdit.value ||
          composerImages.value.length
        ) {
          return
        }

        composerImages.value = value
      })
    } catch (cause) {
      if (openEpoch.isCurrent(generation)) {
        state.value = null
        draft.value = false
        composerText.value = ''
        composerHtml.value = ''
        composerImages.value = []
        fail(cause)
      }
    } finally {
      if (openEpoch.isCurrent(generation)) {
        loading.value = false
      }
    }
  }

  /** Loads the page immediately before the loaded window, keeping the current view intact. */
  const loadEarlier = async (options?: { beforeCommit?: () => void }) => {
    const current = state.value
    const first = current?.session.messages[0]

    if (!api || !current || !first || !current.session.history.hasEarlier || loadingEarlier.value) {
      return
    }

    const id = current.session.id
    const beforeSeq = first.seq
    const request = earlierEpoch.next()

    loadingEarlier.value = true

    try {
      const page = await api.chat.earlier(id, beforeSeq)
      const latest = state.value

      if (
        !earlierEpoch.isCurrent(request) ||
        !latest ||
        latest.session.id !== id ||
        latest.session.messages[0]?.seq !== beforeSeq
      ) {
        return
      }

      // Pre-parse the entire prepended page before sampling the anchor and committing DOM.
      await warmMessagesMarkdown(page.messages)

      const committed = state.value

      if (
        !earlierEpoch.isCurrent(request) ||
        !committed ||
        committed.session.id !== id ||
        committed.session.messages[0]?.seq !== beforeSeq
      ) {
        return
      }

      options?.beforeCommit?.()

      state.value = {
        ...committed,
        session: {
          ...committed.session,
          messages: [...page.messages, ...committed.session.messages],
          history: { ...committed.session.history, hasEarlier: page.hasEarlier },
        },
      }
    } catch (cause) {
      if (earlierEpoch.isCurrent(request)) {
        fail(cause)
      }
    } finally {
      if (earlierEpoch.isCurrent(request)) {
        loadingEarlier.value = false
      }
    }
  }

  /** Adopts the conversation in memory and invalidates any open still in flight. */
  const adopt = (id: string) => {
    openEpoch.next()
    earlierEpoch.next()
    loading.value = false
    loadingEarlier.value = false
    error.value = ''
    requestError.value = ''
    focus(id)
  }

  const revalidate = async (id: string) => {
    if (!api) {
      return
    }

    const current = state.value

    if (!current || current.session.id !== id || current.streaming || draft.value) {
      return
    }

    const generation = openEpoch.current()
    const fromSeq = current.session.messages[0]?.seq
    let next: ChatSessionState | null

    try {
      next = await api.chat.get(id, fromSeq)
    } catch {
      return
    }

    const latest = state.value

    if (
      !openEpoch.isCurrent(generation) ||
      !latest ||
      latest.session.id !== id ||
      latest.streaming ||
      draft.value
    ) {
      return
    }

    if (!next) {
      state.value = null
      fail(new AppError('chat.notFound'))

      return
    }

    if (next.revision < latest.revision) {
      return
    }

    if (next.revision > latest.revision || next.session.updatedAt !== latest.session.updatedAt) {
      state.value = withLoadedEarlier(latest, next)
    }
  }

  /** Another window turned this draft into a conversation: stop calling it one and read it. */
  const handleSessionsChanged = (_summaries: readonly ChatSessionSummary[]) => {
    const current = state.value

    if (!draft.value || !current || !sessionById.value.has(current.session.id)) {
      return
    }

    draft.value = false
    void revalidate(current.session.id)
  }

  // --- sending ------------------------------------------------------------------------------------

  const clearBox = () => {
    composerText.value = ''
    composerHtml.value = ''
    clearAttachments(true)
  }

  const handOverBox = (current: ChatSessionState) => {
    clearBox()
    takePendingSave()
    // The agent and model stay on the row until the session replaces it: a failed send keeps the pick,
    // and an agent's model is not the app-wide default it could be re-derived from
    persistDraft(
      current.session.id,
      '',
      current.session.containerId,
      current.session.agentId,
      current.session.model,
      current.session.squadId ?? null,
    )
  }

  const payloadSessionRefs = (refs: readonly ChatSessionRef[] | undefined): ChatSessionRef[] =>
    (refs ?? []).map((ref) => ({ sessionId: ref.sessionId, title: ref.title }))

  const payloadAgentRefs = (refs: readonly ChatAgentRef[] | undefined): ChatAgentRef[] =>
    (refs ?? []).map((ref) => ({ agentId: ref.agentId, name: ref.name }))

  /** Returns the conversation id, or null when nothing was sent. */
  const send = async (
    value: string,
    html = '',
    options: {
      immediate?: boolean
      sessionRefs?: readonly ChatSessionRef[]
      agentRefs?: readonly ChatAgentRef[]
    } = {},
  ): Promise<string | null> => {
    const { immediate = false } = options
    // An edit reads the prompt's images back before it starts; sending first would drop them
    if (composerEdit.value) {
      await editImagesReady
    }

    // A workspace switch is rewriting the draft's mapping; sending now could file it under the old one
    if (switching.value) {
      return null
    }

    const current = state.value
    const model = current?.session.model
    const images = payloadImages(composerImages.value)
    const refs = payloadSessionRefs(options.sessionRefs)
    const refsArg = refs.length ? refs : undefined
    const agentRefs = payloadAgentRefs(options.agentRefs)
    const agentRefsArg = agentRefs.length ? agentRefs : undefined
    // The model reads the expanded `value`; the reader's shorthand rides along for the bubble.
    const shown = html ? mentionHtmlToText(html).trim() : ''

    // A run cannot start without a model, so a draft needs one picked before its first message
    if (!api || !current || !model || (!value.trim() && !images.length && !refs.length)) {
      return null
    }

    // While streaming, a prompt joins the queue by default; with the modifier it steers, taking over
    // once the current step ends without cutting it off. A message typed while a stop waits for its
    // thought still joins the queue instead of racing it.
    if (current.streaming) {
      const steer = immediate && !waitingForThought.value

      // The box hands over before the call: a second click must not queue the same prompt twice, and
      // the stored draft must not keep text that now lives in the queue
      handOverBox(current)

      try {
        if (steer) {
          await api.chat.steer(
            current.session.id,
            value.trim(),
            images,
            shown || undefined,
            refsArg,
            agentRefsArg,
          )
        } else {
          await api.chat.enqueue(
            current.session.id,
            value.trim(),
            images,
            shown || undefined,
            refsArg,
            agentRefsArg,
          )
        }
      } catch (cause) {
        fail(cause)

        // The box was cleared for this prompt; a keystroke since then keeps the newer text
        if (!composerHtml.value && !composerImages.value.length) {
          setComposer(html ? mentionHtmlToText(html) : value, html)
          addAttachments(images)
        }

        return null
      }

      return null
    }

    error.value = ''

    // Sending replaces the edited message; a failure keeps both the box and the edit alive
    if (composerEdit.value) {
      try {
        await api.chat.editResend(
          current.session.id,
          composerEdit.value.messageId,
          value,
          images,
          shown || undefined,
          refsArg,
          agentRefsArg,
        )

        clearBox()
        composerEdit.value = undefined

        return current.session.id
      } catch (cause) {
        fail(cause)

        return null
      }
    }

    const wasDraft = draft.value

    // The box clears as the message leaves, and the stored copy has to go with it: a queued save
    // would write the sent text back.
    handOverBox(current)
    state.value = {
      ...current,
      streaming: true,
      parts: [],
      error: undefined,
      questionnaire: undefined,
    }

    try {
      if (wasDraft) {
        const snapshot = await api.chat.start(
          current.session.id,
          current.session.containerId,
          current.session.agentId,
          model,
          current.session.effort,
          value,
          images,
          shown || undefined,
          refsArg,
          current.session.squadId ?? null,
          agentRefsArg,
        )

        draft.value = false
        forgetDraft(current.session.id)
        applySnapshot(snapshot)

        return snapshot.session.id
      }

      await api.chat.send(
        current.session.id,
        value,
        images,
        shown || undefined,
        refsArg,
        agentRefsArg,
      )

      draft.value = false
      forgetDraft(current.session.id)

      return current.session.id
    } catch (cause) {
      fail(cause)
      state.value = current
      draft.value = wasDraft
      // The text left the box before the call, so a failed send must not lose it.
      setComposer(html ? mentionHtmlToText(html) : value, html)
      addAttachments(images)

      return null
    }
  }

  // --- actions on the open conversation -----------------------------------------------------------

  /** `now` cuts at once; `afterThinking` lets the thought finish, since a block cut mid-thought cannot
   * be replayed. Answers whether a run took the stop. */
  const abort = async (mode: ChatAbortMode = 'now'): Promise<boolean> => {
    const current = state.value

    if (!api || !current) {
      return false
    }

    if (stopRequest.value !== null && mode === 'afterThinking') {
      return true
    }

    stopRequest.value = mode

    clearTimeout(stopTimer)

    // An immediate stop is expected to land at once; one waiting on a thought has its own clock
    if (mode === 'now') {
      stopTimer = setTimeout(() => {
        stopRequest.value = null
      }, 10_000)
    }

    try {
      // The answer is whether a run took the stop; its end arrives as the next state event.
      if (await api.chat.abort(current.session.id, mode)) {
        return true
      }

      // What is on screen belongs to a run that already ended without its end reaching this page;
      // reading the state back is the only recovery.
      await resync()

      return false
    } catch (cause) {
      fail(cause)

      return false
    } finally {
      if (!streaming.value) {
        stopRequest.value = null
      }
    }
  }

  const regenerate = () =>
    forCurrent(async (current, bridge) => {
      await bridge.chat.regenerate(current.session.id)
      error.value = ''
    })

  const continueReply = () =>
    forCurrent(async (current, bridge) => {
      await bridge.chat.continueReply(current.session.id)
      error.value = ''
    })

  const switchVariant = (messageId: string, direction: -1 | 1) =>
    forCurrent(async (current, bridge) => {
      await bridge.chat.switchVariant(current.session.id, messageId, direction)
      error.value = ''
    })

  const previewRollback = async (messageId: string) => {
    const current = state.value

    if (!api || !current) {
      return null
    }

    try {
      return await api.chat.rollbackPreview(current.session.id, messageId)
    } catch {
      // A preview is an explanation, not a prerequisite: the dialog still offers the plain rollback
      return null
    }
  }

  /**
   * Rewinds to a prompt: the conversation, the files the later turns changed, or both. The prompt
   * returns to the composer only when the messages are cut.
   */
  const rollback = async (
    messageId: string,
    restore: ChatRollbackRestore,
    confirmation?: string,
  ) => {
    const current = state.value

    if (!api || !current) {
      return null
    }

    try {
      const outcome = await api.chat.rollback(current.session.id, messageId, restore, confirmation)
      error.value = ''

      return outcome
    } catch (cause) {
      fail(cause)

      return null
    }
  }

  /** Hands the answers to the blocked `askUser`. The main process pushes the state that reopens it. */
  const answerQuestion = async (requestId: string, answers: ChatAnswers) => {
    if (!api) {
      return
    }

    try {
      await api.chat.answerQuestion(requestId, answers)
      error.value = ''
    } catch (cause) {
      fail(cause)
    }
  }

  const answerLimit = async (requestId: string, decision: ChatLimitDecision) => {
    if (!api) {
      return
    }

    try {
      await api.chat.answerLimit(requestId, decision)
      error.value = ''
    } catch (cause) {
      fail(cause)
    }
  }

  /** Allows or refuses the tool call the run is holding; `remember` stores an always-allow rule. */
  const answerApproval = async (
    requestId: string,
    decision: ChatApprovalDecision,
    remember = false,
  ) => {
    if (await sendApproval(requestId, decision, remember, fail)) {
      error.value = ''
    }
  }

  /**
   * Stored messages stay, so only the context gauge and the next request change. `null` when it cannot
   * compact right now.
   */
  const compact = async (): Promise<ChatCompactionOutcome | 'failed' | null> => {
    const current = state.value

    if (!api || !current || draft.value || current.streaming || current.compacting) {
      return null
    }

    error.value = ''

    try {
      return await api.chat.compact(current.session.id)
    } catch (cause) {
      fail(cause)

      return 'failed'
    }
  }

  /** The level is local until the conversation exists: the message that starts it writes it down. */
  const setEffort = async (level: ChatEffortLevel) => {
    const current = state.value

    if (!api || !current || current.streaming) {
      return
    }

    error.value = ''

    try {
      if (draft.value) {
        state.value = { ...current, session: { ...current.session, effort: level } }
      } else {
        await api.chat.setEffort(current.session.id, level)
        const latest = state.value

        if (latest?.session.id === current.session.id && latest.session.effort !== level) {
          state.value = { ...latest, session: { ...latest.session, effort: level } }
        }
      }

      if (current.session.model) {
        rememberChatEffort(current.session.model, level)
      }
    } catch (cause) {
      fail(cause)
    }
  }

  /** Drops the plan a finished run left behind; only that run's own todo call writes one again. */
  const clearTodos = async () => {
    const current = state.value

    if (!api || !current || draft.value || current.streaming) {
      return
    }

    error.value = ''

    try {
      await api.chat.clearTodos(current.session.id)
    } catch (cause) {
      fail(cause)
    }
  }

  // One switch at a time: two overlapping writes could leave the older model in place
  let modelSwitch: Promise<void> = Promise.resolve()

  const switchModel = async (model: ChatModelRef) => {
    const current = state.value

    if (!api || !current || current.streaming) {
      return
    }

    error.value = ''

    try {
      const nextEffort = rememberedChatEffort(model)

      if (draft.value) {
        takePendingSave()
        // A draft stores no session; the draft row is kept in sync so leaving keeps the chosen model
        state.value = { ...current, session: { ...current.session, model, effort: nextEffort } }
        persistDraft(
          current.session.id,
          composerHtml.value,
          current.session.containerId,
          current.session.agentId,
          model,
          current.session.squadId ?? null,
        )
      } else {
        await api.chat.setModel(current.session.id, model)
        const afterModel = state.value

        if (
          afterModel?.session.id === current.session.id &&
          (!afterModel.session.model || !sameModel(afterModel.session.model, model))
        ) {
          state.value = { ...afterModel, session: { ...afterModel.session, model } }
        }

        // A session has one effort field, not one per model, so the level is written here
        if (current.session.effort !== nextEffort) {
          await api.chat.setEffort(current.session.id, nextEffort)
          const afterEffort = state.value

          if (
            afterEffort?.session.id === current.session.id &&
            afterEffort.session.effort !== nextEffort
          ) {
            state.value = {
              ...afterEffort,
              session: { ...afterEffort.session, effort: nextEffort },
            }
          }
        }
      }

      // Remembered only once the switch landed: a rejected model must not become the next default
      void setSetting('chatModel', modelValueOf(model))
    } catch (cause) {
      fail(cause)
    }
  }

  const setModel = (model: ChatModelRef) => {
    const next = modelSwitch.then(() => switchModel(model))

    modelSwitch = next.catch(() => undefined)

    return next
  }

  /**
   * Only a draft has a choice: a stored conversation froze its prompt and tool set, and changing them
   * would drop the prefix its provider cached.
   */
  const setAgent = (agent: AgentRow | null) => {
    const current = state.value

    if (!current || !draft.value) {
      return
    }

    const next = agent?.id ?? null
    const appliesModel =
      !isNil(agent?.model) && availableModels.value.some((entry) => sameModel(entry, agent.model!))
    const model = appliesModel ? agent.model : current.session.model
    const effort =
      appliesModel || agent?.effort ? effortForAgent(agent, model) : current.session.effort

    state.value = {
      ...current,
      session: {
        ...current.session,
        agentId: next,
        squadId: null,
        model,
        effort,
      },
    }

    takePendingSave()
    void setSetting('chatSquad', '')
    void setSetting('chatAgent', next ?? '')
    persistDraft(
      current.session.id,
      composerHtml.value,
      current.session.containerId,
      next,
      model,
      null,
    )
  }

  const setSquad = (squad: SquadRow | null, leader: AgentRow | null = null) => {
    const current = state.value

    if (!current || !draft.value) {
      return
    }

    const nextSquad = squad?.id ?? null
    const nextAgent = leader?.id ?? squad?.leaderId ?? null
    const leaderModel =
      squad && squad.leaderModel !== undefined ? squad.leaderModel : (leader?.model ?? null)
    const leaderEffort =
      squad && squad.leaderEffort !== undefined ? squad.leaderEffort : (leader?.effort ?? null)
    const appliesModel =
      !isNil(leaderModel) && availableModels.value.some((entry) => sameModel(entry, leaderModel))
    const model = appliesModel ? leaderModel : current.session.model
    let effort = current.session.effort

    if (leaderEffort) {
      effort = clampEffortLevel(leaderEffort, modelEffortLevelsOf(model))
    } else if (appliesModel) {
      effort = rememberedChatEffort(model)
    }

    state.value = {
      ...current,
      session: {
        ...current.session,
        squadId: nextSquad,
        agentId: nextAgent,
        model,
        effort,
      },
    }

    takePendingSave()
    void setSetting('chatAgent', '')
    void setSetting('chatSquad', nextSquad ?? '')
    persistDraft(
      current.session.id,
      composerHtml.value,
      current.session.containerId,
      nextAgent,
      model,
      nextSquad,
    )
  }

  /**
   * v1 clears the agent and squad on every workspace change: the server answers an unknown id with
   * null instead of an error, so keeping it would show one that no longer applies.
   */
  const applyContainer = (current: ChatSessionState, containerId: string) => {
    state.value = {
      ...current,
      session: { ...current.session, containerId, agentId: null, squadId: null },
    }

    if (current.session.agentId) {
      void setSetting('chatAgent', '')
    }

    if (current.session.squadId) {
      void setSetting('chatSquad', '')
    }

    persistDraft(
      current.session.id,
      composerHtml.value,
      containerId,
      null,
      current.session.model,
      null,
    )
  }

  /** Whether the target draft holds something the user would lose if the move overwrote it. */
  const draftHasContent = async (id: string) => {
    if (!api) {
      return false
    }

    const [stored, images] = await Promise.all([api.chat.draft(id), api.chat.draftImages(id)])

    return Boolean(stored?.html.trim() || images.length)
  }

  /** Writes a draft's new workspace; the caller holds the switch lock. */
  const moveContainer = async (
    current: ChatSessionState,
    containerId: string,
    replacedDraftId?: string,
  ) => {
    // The pending save still belongs to the old workspace, so it lands before the mapping moves
    flushComposerSave()

    if (!(await moveDraft(current.session.id, containerId, replacedDraftId))) {
      return false
    }

    // The page moved on while the mapping was written; a draft that became a stored conversation
    // in the meantime must not keep a draft mapping, or reopening it would show an empty box
    if (state.value !== current) {
      if (state.value?.session.id === current.session.id && !draft.value) {
        forgetDraft(current.session.id)

        return false
      }

      return true
    }

    applyContainer(current, containerId)

    return true
  }

  /**
   * Moves an unsent draft to another workspace. One lock covers the target-content read and the
   * mapping write; returns the target draft's id when that one should be opened instead.
   */
  const switchDraftWorkspace = async (target: string): Promise<{ openId?: string }> => {
    const current = state.value

    if (!current || !draft.value || streaming.value || switching.value) {
      return {}
    }

    if (target === current.session.containerId) {
      return {}
    }

    switching.value = true

    try {
      requestError.value = ''

      const mapped = appSettings.value.draftIds[target]
      const targetId = mapped && mapped !== current.session.id ? mapped : undefined
      const currentHasContent = Boolean(composerText.value.trim() || composerImages.value.length)

      let targetHasContent = false

      if (targetId) {
        try {
          targetHasContent = await draftHasContent(targetId)
        } catch (cause) {
          // Deleting a draft whose text could not be read would lose it without asking
          requestError.value = errorText(cause)

          return {}
        }
      }

      // The read above takes a while; a send that started during it wins, and the workspace stays put
      if (!draft.value || streaming.value || state.value?.session.id !== current.session.id) {
        return {}
      }

      if (!currentHasContent && targetId && targetHasContent) {
        forgetDraft(current.session.id)
        await clearDraftRow(current.session.id, current.session.containerId).catch(() => undefined)

        return { openId: targetId }
      }

      if (!(await moveContainer(current, target, targetId))) {
        return {}
      }

      // The mapping lands first; the target's old row is cleared only once it did
      if (targetId) {
        await clearDraftRow(targetId, target)
      }

      return {}
    } finally {
      switching.value = false
    }
  }

  /** Follows a conversation the store moved out of a workspace that was removed. */
  const rehomeContainer = (containerId: string) => {
    const current = state.value

    if (!current || switching.value || current.session.containerId === containerId) {
      return
    }

    if (!draft.value) {
      state.value = { ...current, session: { ...current.session, containerId } }

      return
    }

    // A first send already froze the workspace it started in; its snapshot brings the new one
    if (streaming.value) {
      return
    }

    applyContainer(current, containerId)
  }

  type DraftBox = { text: string; html: string; images: readonly ChatAttachment[] }

  /** Moves the unsent draft to the copy so the box carries on in the conversation the fork opens. */
  const carryDraft = async (current: ChatSessionState, toId: string, box: DraftBox) => {
    if (!api) {
      return
    }

    if (!box.html.trim() && box.images.length === 0) {
      return
    }

    await Promise.all([
      api.chat.saveDraft(
        toId,
        box.html,
        current.session.containerId,
        current.session.agentId,
        current.session.model,
        current.session.squadId ?? null,
      ),
      api.chat.saveDraftImages(toId, draftImagesPayload(box.images)),
    ])

    await clearDraftRow(current.session.id, current.session.containerId)
  }

  /**
   * The fork's view comes back with the copy, so opening it takes that state instead of showing the
   * loading mask for a second read of what the main process just copied.
   */
  const duplicate = async (untilSeq?: number) => {
    const current = state.value

    if (!api || !current) {
      return undefined
    }

    try {
      takePendingSave()
      const beforeEdit = composerEdit.value ? draftBeforeEdit : undefined
      const box: DraftBox = {
        text: beforeEdit ? beforeEdit.text : composerText.value,
        html: beforeEdit ? beforeEdit.html : composerHtml.value,
        images: beforeEdit ? beforeEdit.images : composerImages.value,
      }
      const { id, state: fork, origins } = await api.chat.duplicate(current.session.id, untilSeq)
      error.value = ''

      await carryDraft(current, id, box).catch(() => undefined)
      prepared = { id, state: fork, box, origins }

      return id
    } catch (cause) {
      fail(cause)

      return undefined
    }
  }

  const removeQueued = async (id: string) => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      await api.chat.removeQueued(current.session.id, id)
    } catch (cause) {
      fail(cause)
    }
  }

  const editQueued = async (id: string) => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      const item = await api.chat.takeQueued(current.session.id, id)

      if (!item) {
        return
      }

      dropEdit()
      const shown = item.display ?? item.text
      const html =
        item.sessionRefs.length || item.agentRefs.length
          ? restorePromptHtml(shown, item.sessionRefs, item.agentRefs)
          : undefined
      setComposer(shown, html)
      addAttachments(item.images)
    } catch (cause) {
      fail(cause)
    }
  }

  const sendQueuedNow = async (id: string) => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      await api.chat.sendQueuedNow(current.session.id, id)
    } catch (cause) {
      fail(cause)
    }
  }

  // --- lifecycle ----------------------------------------------------------------------------------

  // Cross-page readers (the header's new-chat link, the settings roots) need the workspace of the last
  // conversation, which no view owns once the page is gone.
  const stopRemember = watch(
    state,
    (value) => {
      if (value && primary) {
        rememberLastChat(value.session.id, value.session.containerId)
      }
    },
    { flush: 'sync' },
  )

  // `immediate` because a page can open onto a run already in flight, which no change would report
  const stopWatchdog = watch(
    streaming,
    (value) => {
      if (value) {
        armWatchdog()
      } else {
        disarmWatchdog()
        clearTimeout(stopTimer)
        stopRequest.value = null
      }
    },
    { immediate: true },
  )

  const release = () => {
    openEpoch.next()
    earlierEpoch.next()
    loadingEarlier.value = false
    instances.delete(session)

    if (current.value === session) {
      current.value = null
    }

    stopRemember()
    stopWatchdog()
    clearTimeout(stopTimer)
    disarmWatchdog()
    document.removeEventListener('visibilitychange', onVisible)

    focus(null)
    flushComposerSave()
  }

  document.addEventListener('visibilitychange', onVisible)

  const session = {
    chat,
    draft: readonly(draft),
    loading: readonly(loading),
    loadingEarlier: readonly(loadingEarlier),
    stopping,
    switching: readonly(switching),
    waitingForThought,
    error: readonly(error),
    queue,
    streaming,
    compacting,
    parts,
    todos,
    effort,
    effortLevels,
    effortLabels,
    questionnaire,
    pause,
    approval,
    composer: readonly(composerText),
    composerHtml: readonly(composerHtml),
    composerFocus: readonly(composerFocus),
    addMentions,
    replyId,
    attachments: shallowReadonly(composerImages),
    addAttachments,
    removeAttachment,
    clearAttachments,
    promptAttachments,
    editing,
    open,
    rowKeyOf,
    loadEarlier,
    adopt,
    revalidate,
    send,
    regenerate,
    continueReply,
    switchVariant,
    rollback,
    previewRollback,
    answerQuestion,
    answerLimit,
    answerApproval,
    abort,
    compact,
    clearTodos,
    setEffort,
    setModel,
    setAgent,
    setSquad,
    switchDraftWorkspace,
    rehomeContainer,
    duplicate,
    beginEdit,
    cancelEdit,
    dropEdit,
    setComposer,
    removeQueued,
    editQueued,
    sendQueuedNow,
    handleEvent,
    handleSessionsChanged,
    release,
  }

  instances.add(session)

  if (primary) {
    current.value = session
  }

  return session
}

export type ChatSession = ReturnType<typeof createChatSession>

/** One app-wide subscription, one event: every live page applies the ones that name its conversation. */
export const dispatchChatEvent = (event: ChatSessionEvent) => {
  for (const session of instances) {
    session.handleEvent(event)
  }
}

export const dispatchSessionsChanged = (summaries: readonly ChatSessionSummary[]) => {
  for (const session of instances) {
    session.handleSessionsChanged(summaries)
  }
}
