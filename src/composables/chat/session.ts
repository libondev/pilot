import type { AgentRow } from '../../../shared/agents/profile.js'
import type {
  ChatAbortMode,
  ChatAnswers,
  ChatApprovalDecision,
  ChatCompactionOutcome,
  ChatEffortLevel,
  ChatEvent,
  ChatImage,
  ChatLimitDecision,
  ChatMessage,
  ChatMessageOp,
  ChatModelRef,
  ChatPart,
  ChatRollbackRestore,
  ChatSessionState,
  ChatSessionSummary,
} from '../../../shared/chat/chat.js'
import { escapePlainTextAsHtml, mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, readonly, ref, watch } from 'vue'
import {
  clampEffortLevel,
  defaultChatEffort,
  imagesOf,
  maxChatImages,
  modelValueOf,
  parseModelValue,
  promptTextOf,
  sameModel,
} from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { plain } from '../../ipc/plain.js'
import { appSettings, setSetting } from '../use-app-settings.js'
import { availableModels, modelEffortLabelsOf, modelEffortLevelsOf } from './catalog.js'
import { draftContainerOf, forgetDraft, moveDraft } from './drafts.js'
import { ensureImage } from './images.js'
import { clearRequestError, rememberLastChat } from './state.js'

/**
 * A chat page owns one of these and releases it on unmount; app-wide lists live in the sibling modules.
 */

export type ChatAttachment = ChatImage & { id: string }

export type ChatQueueItem = {
  id: string
  /** What the model is sent, already expanded. */
  text: string
  /** The box's shorthand when it differs from `text`: a `/` command and its arguments. */
  display?: string
  images: readonly ChatImage[]
}

/** The events a page applies itself; the ones about the lists are handled app-wide. */
export type ChatSessionEvent = Extract<
  ChatEvent,
  { type: 'session' | 'messages' | 'run' | 'delta' | 'part' }
>

const instances = new Set<ReturnType<typeof createChatSession>>()

const DRAFT_SAVE_DELAY = 400

/** How long a running conversation may go without an event before the page reads the run back. */
const STALL_MS = 20_000

const withPart = (state: ChatSessionState, part: ChatPart): ChatSessionState => ({
  ...state,
  parts: state.parts.some((entry) => entry.id === part.id)
    ? state.parts.map((entry) => (entry.id === part.id ? part : entry))
    : [...state.parts, part],
})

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
    todos: [],
  },
  revision: 0,
  streaming: false,
  compacting: false,
  parts: [],
})

export const createChatSession = () => {
  const state = ref<ChatSessionState | null>(null)
  /** The open conversation has no stored session yet; its first message creates one. */
  const draft = ref(false)
  const loading = ref(false)
  /** A draft is being moved to another workspace, so its id must not be sent yet. */
  const switching = ref(false)
  /** A stop was sent and its end has not reached this page yet. */
  const stopping = ref(false)
  const stopMode = ref<ChatAbortMode>('now')
  // A failure of the call itself (transport, IPC), not of the run: the run reports inside `state`.
  const error = ref('')
  const queue = ref<readonly ChatQueueItem[]>([])
  const composerText = ref('')
  /** The box's mention HTML, chips included; `composerText` is what it converts to. */
  const composerHtml = ref('')
  const composerImages = ref<readonly ChatAttachment[]>([])
  const composerEdit = ref<{ messageId: string } | undefined>()
  /** The conversation reported to the main process as on screen; `state` outlives navigation. */
  const focusedId = ref<string | null>(null)

  // The newest open wins: a slow reply must not replace the conversation the user switched to.
  let openGeneration = 0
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

  const chat = computed(() => state.value)
  const streaming = computed(() => state.value?.streaming ?? false)
  const compacting = computed(() => state.value?.compacting ?? false)
  const parts = computed<readonly ChatPart[]>(() => state.value?.parts ?? [])
  const replyId = computed(() => state.value?.replyId)
  const todos = computed(() => state.value?.session.todos ?? [])
  const effort = computed<ChatEffortLevel>(() => state.value?.session.effort ?? defaultChatEffort)
  const questionnaire = computed(() => state.value?.questionnaire)
  const pause = computed(() => state.value?.pause)
  const approval = computed(() => state.value?.approval)
  const editing = computed(() => Boolean(composerEdit.value))
  /** The stops the open conversation's model declares; empty means no effort slider. */
  const effortLevels = computed(() => modelEffortLevelsOf(state.value?.session.model))
  const effortLabels = computed(() => modelEffortLabelsOf(state.value?.session.model))
  /** A pending stop waits for the thought being written, so the next click has to force it. */
  const waitingForThought = computed(() => stopping.value && stopMode.value === 'afterThinking')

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

    const generation = openGeneration
    const next = await api.chat.get(current.session.id).catch(() => undefined)

    // A reply that landed during the read is newer than a state assembled before it; the id alone
    // cannot tell A read twice from A read once, so reopening bumps the generation.
    const latest = state.value

    if (
      !next ||
      generation !== openGeneration ||
      !latest ||
      latest.session.id !== next.session.id
    ) {
      return
    }

    // Deltas that arrived during the read are newer than the snapshot it was built from
    if (next.revision < latest.revision) {
      return
    }

    state.value = next
  }

  const disarmWatchdog = () => {
    if (stallTimer !== undefined) {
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

      if (Date.now() - lastEventAt >= STALL_MS) {
        lastEventAt = Date.now()
        void resync()
      }

      stallTimer = setTimeout(tick, STALL_MS)
    }

    stallTimer = setTimeout(tick, STALL_MS)
  }

  // --- draft saving -------------------------------------------------------------------------------

  const takePendingSave = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }

    const save = pendingSave
    pendingSave = undefined

    return save
  }

  const flushComposerSave = () => {
    const save = takePendingSave()

    if (!save || !api) {
      return
    }

    // A failed save is not worth interrupting typing for: the next keystroke queues another attempt.
    void api.chat
      .saveDraft(save.id, save.html, save.containerId, save.agentId, plain(save.model))
      .catch(() => undefined)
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

    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
    }

    saveTimer = setTimeout(flushComposerSave, DRAFT_SAVE_DELAY)
  }

  const persistAttachments = () => {
    const id = state.value?.session.id

    if (!api || !id || composerEdit.value) {
      return
    }

    void api.chat
      .saveDraftImages(
        id,
        composerImages.value.map((image) => ({
          id: image.id,
          mimeType: image.mimeType,
          data: image.data,
          ...(image.name ? { name: image.name } : {}),
        })),
      )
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
    composerText.value = shown
    // A stored message is plain text: the box needs escaped markup, not a chip form
    composerHtml.value = escapePlainTextAsHtml(shown)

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

  // --- events -------------------------------------------------------------------------------------

  const applyOps = (
    messages: readonly ChatMessage[],
    ops: readonly ChatMessageOp[],
  ): ChatMessage[] => {
    let next = [...messages]

    for (const op of ops) {
      if (op.op === 'reset') {
        next = [...op.messages]
        continue
      }

      if (op.op === 'remove') {
        next = next.filter((message) => message.id !== op.id)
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

  const handleEvent = (event: ChatSessionEvent) => {
    const current = state.value

    if (!current || current.session.id !== event.sessionId) {
      return
    }

    lastEventAt = Date.now()

    if (event.type === 'session') {
      state.value = {
        ...current,
        session: { ...event.session, messages: current.session.messages },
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
        },
        revision: event.revision,
      }

      return
    }

    if (event.type === 'run') {
      state.value = { ...current, ...event.run, revision: event.revision }

      // The only report that cannot be stale, so it clears a mark the main process may have missed
      if (current.streaming && !event.run.streaming && focusedId.value === current.session.id) {
        void api?.chat.markRead(current.session.id).catch(() => undefined)
      }

      return
    }

    if (event.type === 'part') {
      state.value = { ...withPart(current, event.part), revision: event.revision }

      return
    }

    // A delta is appended; the next run event re-sends the authoritative parts and fixes ordering.
    state.value = {
      ...current,
      revision: event.revision,
      parts: current.parts.map((part) =>
        part.id === event.partId && (part.type === 'text' || part.type === 'thinking')
          ? { ...part, text: part.text + event.delta }
          : part,
      ),
    }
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

    // Whatever is in the box belongs to the conversation being left
    flushComposerSave()
    dropEdit()
    clearAttachments()
    // The queue is local to this page and would otherwise drain into the conversation opened next
    queue.value = []

    const generation = (openGeneration += 1)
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
    clearRequestError()

    try {
      const images = api.chat.draftImages(id).catch(() => [])

      const [next, stored] = await Promise.all([
        // A known draft cannot be a stored conversation, so it needs no read of its own
        draftContainer ? Promise.resolve(null) : api.chat.get(id),
        api.chat.draft(id),
      ])

      if (generation !== openGeneration) {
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
          generation !== openGeneration ||
          !state.value ||
          composerEdit.value ||
          composerImages.value.length
        ) {
          return
        }

        composerImages.value = value
      })
    } catch (cause) {
      if (generation === openGeneration) {
        state.value = null
        draft.value = false
        composerText.value = ''
        composerHtml.value = ''
        fail(cause)
      }
    } finally {
      if (generation === openGeneration) {
        loading.value = false
      }
    }
  }

  /** Adopts the conversation in memory and invalidates any open still in flight. */
  const adopt = (id: string) => {
    openGeneration += 1
    loading.value = false
    error.value = ''
    clearRequestError()
    focus(id)
  }

  const revalidate = async (id: string) => {
    if (!api) {
      return
    }

    const generation = openGeneration
    const next = await api.chat.get(id).catch(() => undefined)
    const current = state.value

    // A run in flight is ahead of the store; a draft's text lives in the box, not the store
    if (
      generation !== openGeneration ||
      !current ||
      next === undefined ||
      current.session.id !== id ||
      current.streaming ||
      draft.value
    ) {
      return
    }

    if (!next) {
      state.value = null
      fail(new AppError('chat.notFound'))

      return
    }

    if (next.revision < current.revision) {
      return
    }

    if (next.revision > current.revision || next.session.updatedAt !== current.session.updatedAt) {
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

  /** True once the run ends; after `ms` it reads the state back and answers whether it did. */
  const streamingSettled = (ms = 15_000) =>
    new Promise<boolean>((resolve) => {
      if (!streaming.value) {
        resolve(true)

        return
      }

      let done = false

      const finish = (settled: boolean) => {
        if (done) {
          return
        }

        done = true
        clearTimeout(timer)
        stop()
        resolve(settled)
      }

      const stop = watch(streaming, (value) => {
        if (!value) {
          finish(true)
        }
      })

      const timer = setTimeout(() => {
        void resync().finally(() => finish(!streaming.value))
      }, ms)
    })

  /** Resolves after as many windows as the run needs: a graceful stop waits on the model. */
  const runSettled = async () => {
    let settled = !streaming.value

    while (!settled) {
      settled = await streamingSettled()
    }
  }

  const handOverBox = (current: ChatSessionState) => {
    composerText.value = ''
    composerHtml.value = ''
    clearAttachments(true)
    takePendingSave()
    // The agent and model stay on the row until the session replaces it: a failed send keeps the pick,
    // and an agent's model is not the app-wide default it could be re-derived from
    void api?.chat
      .saveDraft(
        current.session.id,
        '',
        current.session.containerId,
        current.session.agentId,
        plain(current.session.model),
      )
      .catch(() => undefined)
  }

  /** Returns the conversation id, or null when nothing was sent. */
  const send = async (
    value: string,
    html = '',
    fromQueue = false,
    queued: readonly ChatImage[] = [],
    fromSuggestion = false,
    /** The box was already handed over for this message, so a failed send has to put it back. */
    handedOver = false,
    /** The box's shorthand, when it differs from `value`: a `/` command and its expansion. */
    display = '',
  ): Promise<string | null> => {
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
    // A queued item comes out of a ref, and its arrays are Proxies the IPC clone cannot copy; a chip
    // is not the box, so it leaves the draft and pictures alone.
    const images = fromSuggestion
      ? []
      : payloadImages(fromQueue || handedOver ? queued : composerImages.value)
    // The model reads the expanded `value`; the reader's shorthand rides along for the bubble.
    const shown = (display || (html ? mentionHtmlToText(html) : '')).trim()

    // A run cannot start without a model, so a draft needs one picked before its first message
    if (!api || !current || !model || (!value.trim() && !images.length)) {
      return null
    }

    // While streaming, the send mode chooses between queuing and stopping the run first; a message
    // typed while an interject waits for its thought joins the queue instead of racing it.
    if (current.streaming) {
      if (appSettings.value.sendMode === 'interject' && !waitingForThought.value) {
        // The box hands over before the wait: a second click would otherwise send it twice.
        if (!fromQueue && !fromSuggestion && !handedOver) {
          handOverBox(current)
        }

        const accepted = await abort('afterThinking')

        // A stop nobody took is a run this page no longer hears; reading the state back settles it
        if (!accepted && streaming.value) {
          fail(new AppError('chat.busy'))

          if (!fromQueue && !fromSuggestion && !handedOver) {
            setComposer(html ? mentionHtmlToText(html) : value, html)
            addAttachments(images)
          }

          return null
        }

        await runSettled()

        return send(value, html, fromQueue, images, fromSuggestion, true, shown)
      }

      queue.value = [
        ...queue.value,
        {
          id: crypto.randomUUID(),
          text: value.trim(),
          ...(shown ? { display: shown } : {}),
          images,
        },
      ]

      // A queued item never was in the box: clearing it would wipe what the user is typing meanwhile
      if (!fromQueue) {
        setComposer('')
        clearAttachments(true)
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
        )

        composerText.value = ''
        composerHtml.value = ''
        clearAttachments(true)
        composerEdit.value = undefined
        state.value = snapshot

        return snapshot.session.id
      } catch (cause) {
        fail(cause)

        return null
      }
    }

    const wasDraft = draft.value

    if (!fromQueue && !fromSuggestion && !handedOver) {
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
            plain(model),
            current.session.effort,
            value,
            images,
            shown || undefined,
          )
        : await api.chat.send(current.session.id, value, images, shown || undefined)

      draft.value = false
      // The draft is a stored conversation now: the next empty page needs an id of its own
      forgetDraft(current.session.id)

      const latest = state.value

      // The reply can land after the first delta; a higher revision means that delta is newer
      const ahead =
        latest?.session.id === snapshot.session.id && latest.revision > snapshot.revision

      state.value =
        ahead && latest ? { ...snapshot, revision: latest.revision, parts: latest.parts } : snapshot

      return snapshot.session.id
    } catch (cause) {
      fail(cause)
      state.value = current
      draft.value = wasDraft
      // The text left the box before the call, so a failed send must not lose it; a chip never took the
      // box, and a queued item returns to the queue, so neither is put back here.
      if (!fromSuggestion && (!fromQueue || handedOver)) {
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

    if (stopping.value && mode === 'afterThinking') {
      return true
    }

    stopping.value = true
    stopMode.value = mode

    clearTimeout(stopTimer)

    // An immediate stop is expected to land at once; one waiting on a thought has its own clock
    if (mode === 'now') {
      stopTimer = setTimeout(() => {
        stopping.value = false
      }, 10_000)
    }

    try {
      // The answer is whether a run took the stop; `runSettled` waits for the next state event.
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
        stopping.value = false
      }
    }
  }

  const regenerate = () =>
    forCurrent(async (current, bridge) => {
      state.value = await bridge.chat.regenerate(current.session.id)
      error.value = ''
    })

  const continueReply = () =>
    forCurrent(async (current, bridge) => {
      state.value = await bridge.chat.continueReply(current.session.id)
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
  const rollback = async (messageId: string, restore: ChatRollbackRestore) => {
    const current = state.value

    if (!api || !current) {
      return null
    }

    try {
      const outcome = await api.chat.rollback(current.session.id, messageId, restore)
      state.value = outcome.state
      error.value = ''

      return outcome
    } catch (cause) {
      fail(cause)

      return null
    }
  }

  /** Drops the frozen prompt and tool list; the next send rebuilds both from current settings. */
  const refreshContext = () =>
    forCurrent(async (current, bridge) => {
      await bridge.chat.refreshContext(current.session.id)
      error.value = ''
    })

  /** Hands the answers to the blocked `askUser`. The main process pushes the state that reopens it. */
  const answerQuestion = async (requestId: string, answers: ChatAnswers) => {
    if (!api) {
      return
    }

    try {
      await api.chat.answerQuestion(requestId, plain(answers))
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
        // A draft stores no session; the draft row is kept in sync so leaving keeps the chosen model
        state.value = { ...current, session: { ...current.session, model, effort: nextEffort } }
        void api.chat
          .saveDraft(
            current.session.id,
            composerHtml.value,
            current.session.containerId,
            current.session.agentId,
            plain(model),
          )
          .catch(() => undefined)
      } else {
        state.value = await api.chat.setModel(current.session.id, plain(model))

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
      agent?.model !== null &&
      agent?.model !== undefined &&
      availableModels.value.some((entry) => sameModel(entry, agent.model!))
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

    void setSetting('chatAgent', next ?? '')
    // Written now rather than with the next keystroke: a pick is all this draft may ever hold
    void api?.chat
      .saveDraft(
        current.session.id,
        composerHtml.value,
        current.session.containerId,
        next,
        plain(model),
      )
      .catch(() => undefined)
  }

  /**
   * v1 clears the agent on every workspace change: the server answers an unknown id with null instead
   * of an error, so keeping it would show one that no longer applies.
   */
  const applyContainer = (current: ChatSessionState, containerId: string) => {
    const agentId = null

    state.value = {
      ...current,
      session: { ...current.session, containerId, agentId },
    }

    if (current.session.agentId) {
      void setSetting('chatAgent', '')
    }

    void api?.chat
      .saveDraft(
        current.session.id,
        composerHtml.value,
        containerId,
        agentId,
        plain(current.session.model),
      )
      .catch(() => undefined)
  }

  /** Moves an unsent draft to another workspace; a started conversation keeps the one it was sent in. */
  const setContainer = async (containerId: string, replacedDraftId?: string) => {
    const current = state.value

    if (!current || !draft.value || streaming.value || switching.value) {
      return false
    }

    if (current.session.containerId === containerId) {
      return true
    }

    switching.value = true

    try {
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

  const duplicate = async (untilSeq?: number) => {
    const current = state.value

    if (!api || !current) {
      return undefined
    }

    try {
      const { id } = await api.chat.duplicate(current.session.id, untilSeq)
      error.value = ''

      return id
    } catch (cause) {
      fail(cause)

      return undefined
    }
  }

  const removeQueued = (id: string) => {
    queue.value = queue.value.filter((item) => item.id !== id)
  }

  const editQueued = (id: string) => {
    const item = queue.value.find((entry) => entry.id === id)

    if (!item) {
      return
    }

    queue.value = queue.value.filter((entry) => entry.id !== id)
    dropEdit()
    setComposer(item.display ?? item.text)
    addAttachments(item.images)
  }

  const sendQueuedNow = async (id: string) => {
    const item = queue.value.find((entry) => entry.id === id)

    if (!item) {
      return
    }

    if (!streaming.value) {
      // Only a failed send leaves a queue with no run to cut, and it has to be drained by hand
      queue.value = queue.value.filter((entry) => entry.id !== id)

      if (
        !(await send(item.text, '', true, item.images, false, false, item.display)) &&
        !streaming.value
      ) {
        queue.value = [item, ...queue.value]
      }

      return
    }

    // It becomes the head so the run's end picks it first; `send` would queue it again
    queue.value = [item, ...queue.value.filter((entry) => entry.id !== id)]

    await abort('afterThinking')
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
        stopping.value = false
      }
    },
    { immediate: true },
  )

  // One message per run, in send order; `draining` keeps a failed send from re-entering the loop
  let draining = false

  const stopQueue = watch(
    streaming,
    async (value, was) => {
      if (!was || value || draining || !queue.value.length) {
        return
      }

      draining = true

      try {
        while (queue.value.length && !streaming.value) {
          const [next] = queue.value

          queue.value = queue.value.slice(1)

          if (await send(next.text, '', true, next.images, false, false, next.display)) {
            continue
          }

          // A send that queued the item itself leaves the run streaming; only a real failure is put back
          if (!streaming.value) {
            queue.value = [next, ...queue.value]
          }

          break
        }
      } finally {
        draining = false
      }
    },
    { flush: 'post' },
  )

  const release = () => {
    instances.delete(session)
    stopRemember()
    stopWatchdog()
    clearTimeout(stopTimer)
    disarmWatchdog()
    stopQueue()
    document.removeEventListener('visibilitychange', onVisible)

    // Queued texts never reached the store, and the page that would have sent them is gone; they go
    // back into the draft for the next open.
    if (queue.value.length) {
      setComposer(
        [...queue.value.map((item) => item.display ?? item.text), composerText.value]
          .filter(Boolean)
          .join('\n'),
      )
      addAttachments(queue.value.flatMap((item) => item.images))
      queue.value = []
    }

    focus(null)
    flushComposerSave()
  }

  document.addEventListener('visibilitychange', onVisible)

  const session = {
    chat,
    draft: readonly(draft),
    loading: readonly(loading),
    stopping: readonly(stopping),
    switching: readonly(switching),
    waitingForThought,
    error: readonly(error),
    queue: readonly(queue),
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
    replyId,
    attachments: readonly(composerImages),
    addAttachments,
    removeAttachment,
    editing,
    open,
    adopt,
    revalidate,
    send,
    regenerate,
    continueReply,
    switchVariant,
    rollback,
    previewRollback,
    refreshContext,
    answerQuestion,
    answerLimit,
    answerApproval,
    abort,
    compact,
    setEffort,
    setModel,
    setAgent,
    setContainer,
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
