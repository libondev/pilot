import type { AgentRow } from '../../../shared/agents/profile.js'
import type {
  ChatAbortMode,
  ChatAnswers,
  ChatApprovalDecision,
  ChatCompactionOutcome,
  ChatDraftImage,
  ChatEffortLevel,
  ChatEvent,
  ChatHistory,
  ChatHistoryEntry,
  ChatImage,
  ChatLimitDecision,
  ChatMessage,
  ChatMessageOp,
  ChatModelRef,
  ChatPart,
  ChatQueuedPrompt,
  ChatRollbackRestore,
  ChatSessionRef,
  ChatSessionState,
  ChatSessionSummary,
} from '../../../shared/chat/chat.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { isNil } from 'pxd/utils/is'
import { escapePlainTextAsHtml, mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, readonly, shallowRef, watch } from 'vue'
import {
  clampEffortLevel,
  defaultChatEffort,
  historyEntryOf,
  imagesOf,
  maxChatImages,
  modelValueOf,
  parseModelValue,
  promptTextOf,
  sameModel,
  sessionRefsOf,
} from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { appSettings, setSetting } from '../use-app-settings.js'
import { availableModels, modelEffortLabelsOf, modelEffortLevelsOf } from './catalog.js'
import { clearDraftRow, draftContainerOf, forgetDraft, moveDraft } from './drafts.js'
import { ensureImage } from './images.js'
import { fileMentionHtml, restorePromptHtml } from './session-mentions.js'
import { rememberLastChat, requestError } from './state.js'

/**
 * A chat page owns one of these and releases it on unmount; app-wide lists live in the sibling modules.
 */

export type ChatAttachment = ChatImage & { id: string }

/** The events a page applies itself; the ones about the lists are handled app-wide. */
type ChatSessionEvent = Extract<
  ChatEvent,
  { type: 'session' | 'messages' | 'run' | 'delta' | 'part' }
>

const instances = new Set<ReturnType<typeof createChatSession>>()

/**
 * The conversation this window shows: a page opens one at a time, and the title bar reads the same
 * instance the page does, so it needs no copy of its own.
 */
const current = shallowRef<ReturnType<typeof createChatSession> | null>(null)

// Started from the startup route so the read overlaps the page chunk and the app's other reads.
const prefetched = new Map<string, Promise<ChatSessionState | null>>()

export const prefetchChatSession = (id: string) => {
  if (!api || prefetched.has(id)) {
    return
  }

  const request = api.chat.get(id)

  prefetched.set(id, request)
  request.catch(() => prefetched.delete(id))
}

const takePrefetched = (id: string) => {
  const request = prefetched.get(id)

  prefetched.delete(id)

  return request
}

export const useCurrentChatSession = () => current

const DRAFT_SAVE_DELAY = 400

/** How long a running conversation may go without an event before the page reads the run back. */
const STALL_MS = 20_000

const withPart = (parts: readonly ChatPart[], part: ChatPart): ChatPart[] => {
  const next: ChatPart[] = []
  let found = false

  for (const entry of parts) {
    if (entry.id === part.id) {
      next.push(part)
      found = true
    } else {
      next.push(entry)
    }
  }

  if (!found) {
    next.push(part)
  }

  return next
}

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
const rememberedAgent = (): string | null => appSettings.value.chatAgent || null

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
): ChatSessionState => ({
  session: {
    id,
    containerId,
    agentId,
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

export const createChatSession = () => {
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
    const next = await api.chat.get(current.session.id).catch(() => undefined)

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

    state.value = keepPauses(latest, next)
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
  ) => {
    void api?.chat.saveDraft(id, html, containerId, agentId, model).catch(() => undefined)
  }

  const flushComposerSave = () => {
    const save = takePendingSave()

    if (!save || !api) {
      return
    }

    // A failed save is not worth interrupting typing for: the next keystroke queues another attempt.
    persistDraft(save.id, save.html, save.containerId, save.agentId, save.model)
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
    composerText.value = shown
    composerHtml.value = refs.length ? restorePromptHtml(shown, refs) : escapePlainTextAsHtml(shown)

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

  const applyOps = (
    messages: readonly ChatMessage[],
    ops: readonly ChatMessageOp[],
  ): ChatMessage[] => {
    let next = messages as ChatMessage[]
    let copied = false
    const copy = () => {
      if (!copied) {
        next = [...next]
        copied = true
      }
    }

    for (const op of ops) {
      if (op.op === 'reset') {
        next = [...op.messages]
        copied = true
        continue
      }

      if (op.op === 'remove') {
        next = next.filter((message) => message.id !== op.id)
        copied = true
        continue
      }

      copy()

      if (op.op === 'append') {
        const last = next.length - 1

        if (last >= 0 && next[last]!.id === op.message.id) {
          next[last] = op.message
        } else {
          next.push(op.message)
        }

        continue
      }

      const last = next.length - 1

      if (last >= 0 && next[last]!.id === op.message.id) {
        next[last] = op.message
        continue
      }

      const index = next.findIndex((message) => message.id === op.message.id)

      if (index < 0) {
        next.push(op.message)
      } else {
        next[index] = op.message
      }
    }

    return next
  }

  const applyHistoryOps = (history: ChatHistory, ops: readonly ChatMessageOp[]): ChatHistory => {
    let entries = history.entries as ChatHistoryEntry[]
    let hasEarlier = history.hasEarlier
    let copied = false
    const copy = () => {
      if (!copied) {
        entries = [...entries]
        copied = true
      }
    }
    const applyEntry = (entry: ChatHistoryEntry) => {
      const last = entries.length - 1

      if (last >= 0 && (entries[last]!.id === entry.id || entries[last]!.seq === entry.seq)) {
        entries[last] = entry
        return
      }

      const index = entries.findIndex((item) => item.id === entry.id || item.seq === entry.seq)

      if (index < 0) {
        entries.push(entry)
      } else {
        entries[index] = entry
      }
    }

    for (const op of ops) {
      if (op.op === 'reset') {
        entries = [...op.history.entries]
        hasEarlier = op.history.hasEarlier
        copied = true
      } else if (op.op === 'remove') {
        entries = entries.filter((entry) => entry.id !== op.id)
        copied = true
      } else if (op.op === 'append') {
        copy()
        const entry = historyEntryOf(op.message)
        const last = entries.length - 1

        if (last >= 0 && (entries[last]!.id === entry.id || entries[last]!.seq === entry.seq)) {
          entries[last] = entry
        } else {
          entries.push(entry)
        }
      } else {
        copy()
        applyEntry(historyEntryOf(op.message))
      }
    }

    return { hasEarlier, entries }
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

    state.value = snapshot
  }

  const handleEvent = (event: ChatSessionEvent) => {
    const current = state.value

    if (!current || current.session.id !== event.sessionId || event.revision <= current.revision) {
      return
    }

    lastEventAt = Date.now()

    if (event.type === 'session') {
      state.value = {
        ...current,
        session: {
          ...event.session,
          messages: current.session.messages,
          history: current.session.history,
        },
        revision: event.revision,
      }

      return
    }

    if (event.type === 'messages') {
      state.value = {
        ...current,
        session: {
          ...current.session,
          messages: applyOps(current.session.messages, event.ops),
          history: applyHistoryOps(current.session.history, event.ops),
        },
        revision: event.revision,
      }

      return
    }

    if (event.type === 'run') {
      state.value = keepPauses(current, {
        ...current,
        ...event.run,
        revision: event.revision,
      })

      // The only report that cannot be stale, so it clears a mark the main process may have missed
      if (current.streaming && !event.run.streaming && focusedId.value === current.session.id) {
        void api?.chat.markRead(current.session.id).catch(() => undefined)
      }

      return
    }

    if (event.type === 'part') {
      const nextParts = withPart(current.parts, event.part)
      current.parts = nextParts
      current.revision = event.revision
      liveParts.value = nextParts

      return
    }

    const parts = liveParts.value
    let nextParts: ChatPart[] | undefined

    for (let position = 0; position < parts.length; position += 1) {
      const part = parts[position]!

      if (part.id !== event.partId || (part.type !== 'text' && part.type !== 'thinking')) {
        continue
      }

      nextParts ??= parts.slice()
      nextParts[position] = { ...part, text: part.text + event.delta }
    }

    if (!nextParts) {
      current.revision = event.revision
      return
    }

    current.parts = nextParts
    current.revision = event.revision
    liveParts.value = nextParts
  }

  // --- focus --------------------------------------------------------------------------------------

  const focus = (id: string | null) => {
    focusedId.value = id

    api?.chat.setActive(id)
  }

  // A hidden window reports nothing to the main process, so coming back re-states what is on screen
  const onVisible = () => {
    if (!document.hidden) {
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
    clearAttachments()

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
    } else {
      loading.value = true
    }

    error.value = ''
    requestError.value = ''

    try {
      const images = api.chat.draftImages(id).catch(() => [])

      const [next, stored] = await Promise.all([
        // A known draft cannot be a stored conversation, so it needs no read of its own
        draftContainer ? Promise.resolve(null) : (takePrefetched(id) ?? api.chat.get(id)),
        api.chat.draft(id),
      ])

      if (!openEpoch.isCurrent(generation)) {
        return
      }

      focus(id)

      if (next) {
        state.value = next
        draft.value = false
        // Being on screen is the read receipt, cleared now rather than on the next open
        void api.chat.markRead(id).catch(() => undefined)
      } else if (draftContainer) {
        // A new chat has no stored session: its id is the state, the row only refines timestamps
        state.value = draftState(
          id,
          draftContainer,
          stored?.model ?? rememberedChatModel(),
          stored?.agentId ?? rememberedAgent(),
          stored?.createdAt,
          stored?.updatedAt,
        )
        draft.value = true
      } else {
        state.value = null
        draft.value = false
        fail(new AppError('chat.notFound'))
      }

      composerHtml.value = stored?.html ?? ''
      composerText.value = mentionHtmlToText(composerHtml.value)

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
        fail(cause)
      }
    } finally {
      if (openEpoch.isCurrent(generation)) {
        loading.value = false
      }
    }
  }

  /** Loads the page immediately before the loaded window, keeping the current view intact. */
  const loadEarlier = async () => {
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

      state.value = {
        ...latest,
        session: {
          ...latest.session,
          messages: [...page.messages, ...latest.session.messages],
          history: { ...latest.session.history, hasEarlier: page.hasEarlier },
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
    let next: ChatSessionState | null

    try {
      next = await api.chat.get(id)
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
      state.value = next
    }
  }

  /** Another window turned this draft into a conversation: stop calling it one and read it. */
  const handleSessionsChanged = (summaries: readonly ChatSessionSummary[]) => {
    const current = state.value

    if (!draft.value || !current) {
      return
    }

    if (!summaries.some((entry) => entry.id === current.session.id)) {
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
    )
  }

  const payloadSessionRefs = (refs: readonly ChatSessionRef[] | undefined): ChatSessionRef[] =>
    (refs ?? []).map((ref) => ({ sessionId: ref.sessionId, title: ref.title }))

  /** Returns the conversation id, or null when nothing was sent. */
  const send = async (
    value: string,
    html = '',
    options: {
      fromSuggestion?: boolean
      immediate?: boolean
      sessionRefs?: readonly ChatSessionRef[]
    } = {},
  ): Promise<string | null> => {
    const { fromSuggestion = false, immediate = false } = options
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
    // A chip is not the box, so it leaves the draft and pictures alone.
    const images = fromSuggestion ? [] : payloadImages(composerImages.value)
    const refs = fromSuggestion ? [] : payloadSessionRefs(options.sessionRefs)
    const refsArg = refs.length ? refs : undefined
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
      if (!fromSuggestion) {
        handOverBox(current)
      }

      try {
        if (steer) {
          await api.chat.steer(
            current.session.id,
            value.trim(),
            images,
            shown || undefined,
            refsArg,
          )
        } else {
          await api.chat.enqueue(
            current.session.id,
            value.trim(),
            images,
            shown || undefined,
            refsArg,
          )
        }
      } catch (cause) {
        fail(cause)

        // The box was cleared for this prompt; a keystroke since then keeps the newer text
        if (!fromSuggestion && !composerHtml.value && !composerImages.value.length) {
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
        const snapshot = await api.chat.editResend(
          current.session.id,
          composerEdit.value.messageId,
          value,
          images,
          shown || undefined,
          refsArg,
        )

        clearBox()
        composerEdit.value = undefined
        applySnapshot(snapshot)

        return snapshot.session.id
      } catch (cause) {
        fail(cause)

        return null
      }
    }

    const wasDraft = draft.value

    if (!fromSuggestion) {
      // The box clears as the message leaves, and the stored copy has to go with it: a queued save
      // would write the sent text back.
      handOverBox(current)
    }
    state.value = {
      ...current,
      streaming: true,
      parts: [],
      error: undefined,
      questionnaire: undefined,
    }

    try {
      const snapshot = wasDraft
        ? await api.chat.start(
            current.session.id,
            current.session.containerId,
            current.session.agentId,
            model,
            current.session.effort,
            value,
            images,
            shown || undefined,
            refsArg,
          )
        : await api.chat.send(current.session.id, value, images, shown || undefined, refsArg)

      draft.value = false
      forgetDraft(current.session.id)
      applySnapshot(snapshot)

      return snapshot.session.id
    } catch (cause) {
      fail(cause)
      state.value = current
      draft.value = wasDraft
      // The text left the box before the call, so a failed send must not lose it; a chip never took
      // the box, so it is not put back here.
      if (!fromSuggestion) {
        setComposer(html ? mentionHtmlToText(html) : value, html)
        addAttachments(images)
      }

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
      applySnapshot(await bridge.chat.regenerate(current.session.id))
      error.value = ''
    })

  const continueReply = () =>
    forCurrent(async (current, bridge) => {
      applySnapshot(await bridge.chat.continueReply(current.session.id))
      error.value = ''
    })

  const switchVariant = (messageId: string, direction: -1 | 1) =>
    forCurrent(async (current, bridge) => {
      state.value = await bridge.chat.switchVariant(current.session.id, messageId, direction)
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
      state.value = outcome.state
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
    if (!api) {
      return
    }

    try {
      await api.chat.answerApproval(requestId, decision, remember)
      error.value = ''
    } catch (cause) {
      fail(cause)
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
        state.value = await api.chat.setEffort(current.session.id, level)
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
        )
      } else {
        state.value = await api.chat.setModel(current.session.id, model)

        // A session has one effort field, not one per model, so the level is written here
        if (current.session.effort !== nextEffort) {
          state.value = await api.chat.setEffort(current.session.id, nextEffort)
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
    // The file's model applies to this draft only, never to the app-wide default; an unknown model is
    // left alone rather than naming a provider the request could not reach.
    const appliesModel =
      !isNil(agent?.model) && availableModels.value.some((entry) => sameModel(entry, agent.model!))
    const model = appliesModel ? agent.model : current.session.model

    state.value = {
      ...current,
      session: {
        ...current.session,
        agentId: next,
        model,
        ...(appliesModel ? { effort: rememberedChatEffort(model) } : {}),
      },
    }

    takePendingSave()
    void setSetting('chatAgent', next ?? '')
    // Written now rather than with the next keystroke: a pick is all this draft may ever hold
    persistDraft(current.session.id, composerHtml.value, current.session.containerId, next, model)
  }

  /**
   * v1 clears the agent on every workspace change: the server answers an unknown id with null instead
   * of an error, so keeping it would show one that no longer applies.
   */
  const applyContainer = (current: ChatSessionState, containerId: string) => {
    state.value = {
      ...current,
      session: { ...current.session, containerId, agentId: null },
    }

    if (current.session.agentId) {
      void setSetting('chatAgent', '')
    }

    persistDraft(current.session.id, composerHtml.value, containerId, null, current.session.model)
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
      const html = item.sessionRefs.length ? restorePromptHtml(shown, item.sessionRefs) : undefined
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
      if (value) {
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
    attachments: readonly(composerImages),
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
  current.value = session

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
