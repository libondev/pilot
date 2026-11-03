import type {
  ChatAgentMode,
  ChatAnswers,
  ChatApprovalDecision,
  ChatCompactionOutcome,
  ChatEvent,
  ChatImage,
  ChatLimitDecision,
  ChatMessageRef,
  ChatModelRef,
  ChatPart,
  ChatPartRef,
  ChatRollbackRestore,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
} from '../../../shared/chat/chat.js'
import { mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, readonly, ref, watch } from 'vue'
import {
  clampThinkingLevel,
  defaultChatContainerId,
  defaultChatThinkingLevel,
  imagePartsOf,
  maxChatImages,
  modelValueOf,
  parseModelValue,
} from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { plain } from '../../ipc/plain.js'
import { appSettings, setSetting } from '../use-app-settings.js'
import { availableModels, modelEffortLabelsOf, modelEffortLevelsOf } from './catalog.js'
import { draftContainerOf, forgetDraft } from './drafts.js'
import { ensureImage } from './images.js'
import { clearRequestError, rememberLastChat } from './state.js'

/**
 * The conversation a chat page shows, as an object rather than module state: the page creates one,
 * hands it to its children and releases it when it unmounts. Application-wide data — the session and
 * container lists, the model catalog — stays in the sibling modules.
 *
 * A run keeps going in the main process when the page goes away; the released instance simply stops
 * receiving the events, and opening the conversation again re-reads the authoritative state.
 */

/** An image in the box: the transport shape plus a key the preview list is rendered by. */
export type ChatAttachment = ChatImage & { id: string }

export type ChatQueueItem = { id: string; text: string; images: readonly ChatImage[] }

/** The events a page applies itself; the ones about the lists are handled app-wide. */
export type ChatSessionEvent = Extract<ChatEvent, { type: 'state' | 'delta' | 'part' }>

// Every live instance, so the one app-wide subscription can hand each event to the page it belongs to
const instances = new Set<ReturnType<typeof createChatSession>>()

const DRAFT_SAVE_DELAY = 400

/** How long a running conversation may go without an event before the page reads the run back. */
const STALL_MS = 20_000

/** A part that is already there is replaced, which is what lets a finished block land on its card. */
const withPart = (state: ChatSessionState, part: ChatPart): ChatSessionState => ({
  ...state,
  parts: state.parts.some((entry) => entry.id === part.id)
    ? state.parts.map((entry) => (entry.id === part.id ? part : entry))
    : [...state.parts, part],
})

/**
 * The remembered model outlives the provider it names, so one that is no longer configured is dropped
 * here rather than failing the first message. A model that exists but lost its key still comes back.
 */
const rememberedChatModel = (): ChatModelRef | null => {
  const remembered = parseModelValue(appSettings.value.chatModel)

  return remembered &&
    availableModels.value.some(
      (model) => model.providerId === remembered.providerId && model.modelId === remembered.modelId,
    )
    ? remembered
    : null
}

/**
 * A model keeps the level it was last given, because its levels are not the other model's levels.
 * A level the model no longer offers falls to the nearest one it does, so a curated-away tier
 * cannot come back through the memory.
 */
const rememberedChatEffort = (model: ChatModelRef | null): ChatThinkingLevel =>
  clampThinkingLevel(
    (model ? appSettings.value.chatEfforts[modelValueOf(model)] : undefined) ??
      defaultChatThinkingLevel,
    modelEffortLevelsOf(model),
  )

const rememberChatEffort = (model: ChatModelRef, effort: ChatThinkingLevel) => {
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
  createdAt = new Date().toISOString(),
  updatedAt = createdAt,
): ChatSessionState => ({
  session: {
    version: 1,
    id,
    containerId,
    title: '',
    createdAt,
    updatedAt,
    model,
    effort: rememberedChatEffort(model),
    // Remembered like the model: a new conversation opens in the mode last picked
    mode: appSettings.value.chatMode,
    messages: [],
    todos: [],
  },
  streaming: false,
  compacting: false,
  partial: '',
  parts: [],
})

export const createChatSession = () => {
  const state = ref<ChatSessionState | null>(null)
  /** The open conversation has no stored session yet; its first message creates one. */
  const draft = ref(false)
  const loading = ref(false)
  // A failure of the call itself (transport, IPC) rather than of the run; the run reports its own
  // error inside `state`.
  const error = ref('')
  const queue = ref<readonly ChatQueueItem[]>([])
  const composerText = ref('')
  /** The box's mention HTML, empty when the text alone describes it; what makes a chip a chip. */
  const composerHtml = ref('')
  /** Pasted images of the box; they belong to the draft, so switching conversations clears them. */
  const composerImages = ref<readonly ChatAttachment[]>([])
  const composerEdit = ref<{ messageId: string } | undefined>()
  /** The conversation reported to the main process as on screen; `state` outlives navigation. */
  const focusedId = ref<string | null>(null)

  // Opening is asynchronous, so a slow reply may arrive after the user has already switched away. The
  // newest open wins: a late reply must not replace the conversation the user is actually looking at.
  let openGeneration = 0
  let draftBeforeEdit: { text: string; html: string; images: readonly ChatAttachment[] } | undefined
  /** Reads back the images of the message being edited; sending waits for it before it sends any. */
  let editImagesReady: Promise<void> = Promise.resolve()
  let pendingSave: { id: string; text: string; html: string; containerId: string } | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  const chat = computed(() => state.value)
  const streaming = computed(() => state.value?.streaming ?? false)
  const compacting = computed(() => state.value?.compacting ?? false)
  const partial = computed(() => state.value?.partial ?? '')
  const parts = computed<readonly ChatPartRef[]>(() => state.value?.parts ?? [])
  /** The reply row the run is writing: the streaming bubble reads its pictures back by this id. */
  const replyId = computed(() => state.value?.replyId)
  const todos = computed(() => state.value?.session.todos ?? [])
  const effort = computed<ChatThinkingLevel>(
    () => state.value?.session.effort ?? defaultChatThinkingLevel,
  )
  const questionnaire = computed(() => state.value?.questionnaire)
  const pause = computed(() => state.value?.pause)
  const approval = computed(() => state.value?.approval)
  const editing = computed(() => Boolean(composerEdit.value))
  /** The stops the open conversation's model offers — the list the effort slider renders. */
  const effortLevels = computed(() => modelEffortLevelsOf(state.value?.session.model))
  const effortLabels = computed(() => modelEffortLabelsOf(state.value?.session.model))

  const fail = (cause: unknown) => {
    error.value = errorText(cause)
  }

  // --- a silent run -------------------------------------------------------------------------------

  // A run that has gone quiet and a page that stopped hearing one look the same from here, so silence
  // is read as the second: the state is fetched again, which either ends the page's stream or refills
  // the parts it never got. A whole window with no event applied is the test, so a model that streams
  // normally never causes a read.
  let lastEventAt = 0
  let stallTimer: ReturnType<typeof setTimeout> | undefined

  const resync = async () => {
    const current = state.value

    if (!api || !current) {
      return
    }

    const next = await api.chat.get(current.session.id).catch(() => undefined)

    // The page may have moved on while the read was in flight, and a reply that landed meanwhile is
    // newer than a state assembled before it
    if (!next || state.value?.session.id !== next.session.id) {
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

  /** Re-arms itself while a run is in flight, so a run that stays quiet costs one read per window. */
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

  /** Drops the queued save and hands it back, so the caller decides whether it still lands. */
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

    // A failed save is not worth interrupting typing for: the text is still in the box, and the next
    // keystroke queues another attempt.
    void api.chat
      .saveDraftText(save.id, save.text, save.html, save.containerId)
      .catch(() => undefined)
  }

  /**
   * Writes the box directly: a failed send puts what was there back, bypassing the two-way binding.
   * `html` carries the chips; without it the text alone describes the box.
   */
  const setComposer = (value: string, html = '') => {
    composerText.value = value
    composerHtml.value = html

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
      text: value,
      html,
      containerId: current.session.containerId,
    }

    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
    }

    saveTimer = setTimeout(flushComposerSave, DRAFT_SAVE_DELAY)
  }

  /**
   * Writes the box's pictures beside its draft, the way the text is written: the same paste survives
   * a switch of conversations and a restart. Skipped while the box is borrowed for an edit, whose
   * pictures belong to a stored message rather than to a draft.
   */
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

  /**
   * Adds what a paste produced and answers how many did not fit and how many were already there. An
   * image pasted twice is the same picture: the clipboard gives it a fresh file name every time, so
   * the bytes are what is compared.
   */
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

  /**
   * Empties the box. `discardStored` is what a sent message does — the pictures are in the message
   * now — while switching conversations leaves them on disk for the one being left.
   */
  const clearAttachments = (discardStored = false) => {
    composerImages.value = []

    if (discardStored) {
      persistAttachments()
    }
  }

  /** What the IPC takes: the preview key is a renderer-side concern and would only travel as noise. */
  const payloadImages = (images: readonly ChatImage[]): ChatImage[] =>
    images.map((image) => ({
      mimeType: image.mimeType,
      data: image.data,
      ...(image.name ? { name: image.name } : {}),
    }))

  /**
   * Borrows the box for one stored prompt. Its images come with it, so resending can drop one; their
   * bytes may still be in the database, which is what `ensureImage` reads them back from.
   */
  const beginEdit = async (message: ChatMessageRef) => {
    draftBeforeEdit = {
      text: composerText.value,
      html: composerHtml.value,
      images: composerImages.value,
    }
    composerEdit.value = { messageId: message.id }
    composerText.value = message.content
    // A stored message is plain text: its chips would have to be re-derived, which the composer does
    composerHtml.value = ''

    editImagesReady = Promise.all(
      imagePartsOf(message).map(async (part) => ({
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

  /** Cancels and puts the draft back, queued for its debounced save. */
  const cancelEdit = () => {
    const draftBefore = draftBeforeEdit

    composerEdit.value = undefined
    draftBeforeEdit = undefined

    composerImages.value = draftBefore?.images ?? []
    setComposer(draftBefore?.text ?? '', draftBefore?.html ?? '')
    persistAttachments()
  }

  /** Leaves edit mode without touching the box: opening another conversation sets it itself. */
  const dropEdit = () => {
    composerEdit.value = undefined
    draftBeforeEdit = undefined
  }

  // --- events -------------------------------------------------------------------------------------

  const handleEvent = (event: ChatSessionEvent) => {
    const current = state.value

    if (event.type === 'state') {
      if (!current || current.session.id !== event.state.session.id) {
        return
      }

      lastEventAt = Date.now()
      state.value = event.state

      // The run of the conversation on screen just ended: the view that rendered the reply is the one
      // report that cannot be stale, so it clears the mark the main process may have missed. Judged off
      // the focused id, not the cache: a reply that lands while the user is on another page stays unread.
      if (
        focusedId.value === event.state.session.id &&
        current.streaming &&
        !event.state.streaming
      ) {
        void api?.chat.markRead(event.state.session.id).catch(() => undefined)
      }

      return
    }

    if (!current || current.session.id !== event.sessionId) {
      return
    }

    lastEventAt = Date.now()

    if (event.type === 'part') {
      state.value = withPart(current, event.part)

      return
    }

    // A delta carries one chunk, so it is appended rather than replacing the accumulated text. The
    // next state event re-sends the authoritative run, so a chunk that arrives out of order is
    // corrected instead of corrupting the bubble.
    if (event.type === 'delta') {
      state.value = {
        ...current,
        parts: current.parts.map((part) =>
          part.id === event.partId && (part.type === 'text' || part.type === 'thinking')
            ? { ...part, text: part.text + event.delta }
            : part,
        ),
        partial: current.parts.some((part) => part.id === event.partId && part.type === 'text')
          ? current.partial + event.delta
          : current.partial,
      }
    }
  }

  // --- focus --------------------------------------------------------------------------------------

  /** Reports which conversation is on screen; a reply that finishes while it is open counts as read. */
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

    const generation = (openGeneration += 1)
    const draftContainer = draftContainerOf(id)

    // A draft is drawn from its id alone, without a loading mask: the row that holds its text only
    // refines what is already on screen a moment later
    if (draftContainer) {
      state.value = draftState(id, draftContainer, rememberedChatModel())
      draft.value = true
      composerText.value = ''
      composerHtml.value = ''
    } else {
      loading.value = true
    }

    error.value = ''
    clearRequestError()

    try {
      const [next, stored, images] = await Promise.all([
        // A known draft cannot be a stored conversation, so it needs no read of its own
        draftContainer ? Promise.resolve(null) : api.chat.get(id),
        api.chat.draft(id),
        api.chat.draftImages(id).catch(() => []),
      ])

      if (generation !== openGeneration) {
        return
      }

      focus(id)

      if (next) {
        state.value = next
        draft.value = false
        // Being on screen is the read receipt; the dot clears now rather than on the next open
        void api.chat.markRead(id).catch(() => undefined)
      } else if (stored?.model || draftContainer) {
        // A draft has no stored session: its state comes from the row that holds its text, or from
        // its own id when the box has never been used
        state.value = draftState(
          id,
          draftContainer ?? stored?.containerId ?? defaultChatContainerId,
          stored?.model ?? rememberedChatModel(),
          stored?.createdAt,
          stored?.updatedAt,
        )
        draft.value = true
      } else {
        state.value = null
        draft.value = false
        fail(new AppError('chat.notFound'))
      }

      composerText.value = stored?.text ?? ''
      composerHtml.value = stored?.html ?? ''
      composerImages.value = images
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

  /**
   * Adopts the conversation already in memory for a route that names it, and invalidates an open
   * still in flight: the newest route wins even when it needs no load, or a slow earlier reply would
   * land on it.
   */
  const adopt = (id: string) => {
    openGeneration += 1
    loading.value = false
    error.value = ''
    clearRequestError()
    focus(id)
  }

  /** Re-reads the conversation already on screen without a loading state; the store may have moved. */
  const revalidate = async (id: string) => {
    if (!api) {
      return
    }

    // An unset result is a failed call, which leaves the cached copy as the best there is
    const next = await api.chat.get(id).catch(() => undefined)
    const current = state.value

    // A run in flight is ahead of the store: its partial text is not written yet. A draft has nothing
    // stored to compare against — its text lives in the box
    if (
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

    if (next.session.updatedAt !== current.session.updatedAt) {
      state.value = next
    }
  }

  /**
   * Another window turned this draft into a stored conversation. The page keeps its id, so it only has
   * to stop calling itself a draft and read what that window wrote.
   */
  const handleSessionsChanged = (summaries: readonly ChatSessionSummary[]) => {
    const current = state.value

    if (!draft.value || !current) {
      return
    }

    if (!summaries.some((entry) => entry.id === current.session.id && !entry.draft)) {
      return
    }

    draft.value = false
    void revalidate(current.session.id)
  }

  // --- sending ------------------------------------------------------------------------------------

  /** Resolves once the open conversation's run is over (or there was none). */
  const streamingSettled = () =>
    new Promise<void>((resolve) => {
      if (!streaming.value) {
        resolve()

        return
      }

      const stop = watch(streaming, (value) => {
        if (!value) {
          stop()
          resolve()
        }
      })
    })

  /**
   * Returns the id of the conversation the message went to, or null when nothing was sent.
   * `fromQueue` marks a text that was never in the box, so the box keeps the draft being typed.
   */
  const send = async (
    value: string,
    html = '',
    fromQueue = false,
    queued: readonly ChatImage[] = [],
  ): Promise<string | null> => {
    // An edit reads the prompt's images back before it starts; sending first would drop them
    if (composerEdit.value) {
      await editImagesReady
    }

    const current = state.value
    const model = current?.session.model
    // The box's images travel with it even when there is nothing to say about them
    const images = fromQueue ? queued : payloadImages(composerImages.value)

    // A run cannot start without a model, so a draft needs one picked before its first message
    if (!api || !current || !model || (!value.trim() && !images.length)) {
      return null
    }

    // While a reply streams the send button acts by the chosen mode: hold the text until the run ends,
    // or stop the run right away and send as the next message
    if (current.streaming) {
      if (appSettings.value.sendMode === 'interject') {
        await abort()
        await streamingSettled()

        return send(value, html, fromQueue, images)
      }

      queue.value = [...queue.value, { id: crypto.randomUUID(), text: value.trim(), images }]
      setComposer('')

      if (!fromQueue) {
        clearAttachments(true)
      }

      return null
    }

    error.value = ''

    // The box is borrowed by an edit: sending replaces that message instead of appending one, and a
    // failure keeps both the box and the edit alive
    if (composerEdit.value) {
      try {
        const snapshot = await api.chat.editResend(
          current.session.id,
          composerEdit.value.messageId,
          value,
          images,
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

    if (!fromQueue) {
      // The box is cleared as soon as the message is on its way, and the stored copy has to go with
      // it: a queued save would write the sent text back, and the next open would show it again.
      composerText.value = ''
      composerHtml.value = ''
      clearAttachments(true)
      takePendingSave()
      void api.chat
        .saveDraftText(current.session.id, '', '', current.session.containerId)
        .catch(() => undefined)
    }
    state.value = {
      ...current,
      streaming: true,
      partial: '',
      parts: [],
      // A new message clears the previous run's failure and the question it may have been blocked on
      error: undefined,
      questionnaire: undefined,
    }

    try {
      const snapshot = wasDraft
        ? await api.chat.start(
            current.session.id,
            current.session.containerId,
            plain(model),
            current.session.effort,
            current.session.mode,
            value,
            images,
          )
        : await api.chat.send(current.session.id, value, images)

      draft.value = false
      // The draft is a stored conversation now: the next empty page needs an id of its own
      forgetDraft(current.session.containerId)

      const latest = state.value

      // The reply describes the state the run started from, so its `partial` is empty, and it can land
      // after the first delta. A run in flight only grows, which makes the longer of the two the newer
      // one; overwriting with the reply would drop the opening of the reply.
      const ahead =
        latest?.session.id === snapshot.session.id &&
        (latest.parts.length > snapshot.parts.length ||
          latest.partial.length > snapshot.partial.length)

      state.value =
        ahead && latest ? { ...snapshot, partial: latest.partial, parts: latest.parts } : snapshot

      return snapshot.session.id
    } catch (cause) {
      fail(cause)
      state.value = current
      draft.value = wasDraft
      // The text left the box and the store before the call; a failed send must not lose it. The
      // markup wins when there is any: it is the box the user actually wrote, chips included.
      setComposer(html ? mentionHtmlToText(html) : value, html)

      if (!fromQueue) {
        addAttachments(images)
      }

      return null
    }
  }

  // --- actions on the open conversation -----------------------------------------------------------

  const abort = async () => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      if (await api.chat.abort(current.session.id)) {
        return
      }

      // Nothing was left to stop, so what is on screen belongs to a run that is already over: its end
      // never reached this page. Reading the stored state back is the recovery — without it the view
      // keeps streaming a reply the main process has finished, and every further click repeats this.
      await resync()
    } catch (cause) {
      fail(cause)
    }
  }

  /**
   * Both actions cut the conversation back and start a run, so the returned state already describes
   * the shorter history with a reply in flight; assigning it is all the view needs.
   */
  const regenerate = async () => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      state.value = await api.chat.regenerate(current.session.id)
      error.value = ''
    } catch (cause) {
      fail(cause)
    }
  }

  /** What a rollback would cut and restore, for the confirmation dialog. */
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
   * goes back into the composer only when the messages are cut.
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
  const refreshContext = async () => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      await api.chat.refreshContext(current.session.id)
      error.value = ''
    } catch (cause) {
      fail(cause)
    }
  }

  /**
   * Hands the answers to the `askUser` call the run is blocked on. The main process pushes the state
   * that reopens the form, so the caller only needs to clear it when the question is already gone.
   */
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

  /** Lets a run that reached its tool budget go on, or stops it. */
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
   * Replaces the oldest part of the conversation with a summary. The stored messages stay, so the
   * history on screen does not change: only the estimate in the context gauge and what the next
   * request sends do. Resolves to `null` for a conversation that cannot be compacted right now.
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

  /** The mode is written straight away; the run reads it at its next request. */
  const setMode = async (mode: ChatAgentMode) => {
    const current = state.value

    if (!api || !current || current.streaming) {
      return
    }

    error.value = ''

    try {
      if (draft.value) {
        state.value = { ...current, session: { ...current.session, mode } }
      } else {
        state.value = await api.chat.setMode(current.session.id, mode)
      }

      // Also recorded from a draft, so the next new conversation opens in the same mode
      void setSetting('chatMode', mode)
    } catch (cause) {
      fail(cause)
    }
  }

  /** The level is local until the conversation exists: the message that starts it writes it down. */
  const setEffort = async (level: ChatThinkingLevel) => {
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

      // Remembered per model, so switching away and back brings this level back
      if (current.session.model) {
        rememberChatEffort(current.session.model, level)
      }
    } catch (cause) {
      fail(cause)
    }
  }

  const setModel = async (model: ChatModelRef) => {
    const current = state.value

    if (!api || !current || current.streaming) {
      return
    }

    error.value = ''

    try {
      const nextEffort = rememberedChatEffort(model)

      if (draft.value) {
        // Nothing about a draft is stored: the model is written by the message that starts it
        state.value = { ...current, session: { ...current.session, model, effort: nextEffort } }
      } else {
        state.value = await api.chat.setModel(current.session.id, plain(model))

        // Moving to a model moves to that model's level too; the session has one effort field, not one
        // per model, so it has to be written here rather than read at send time
        if (current.session.effort !== nextEffort) {
          state.value = await api.chat.setEffort(current.session.id, nextEffort)
        }
      }

      // Also recorded from a draft, so the next new conversation starts with the same pick
      void setSetting('chatModel', modelValueOf(model))
    } catch (cause) {
      fail(cause)
    }
  }

  /**
   * Copies the open conversation — whole, or up to a message when `untilSeq` is given. Returns the new
   * conversation's id, so a fork can navigate to it.
   */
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

  /** Takes a queued message back into the box, replacing what is there. */
  const editQueued = (id: string) => {
    const item = queue.value.find((entry) => entry.id === id)

    if (!item) {
      return
    }

    queue.value = queue.value.filter((entry) => entry.id !== id)
    dropEdit()
    setComposer(item.text)
    addAttachments(item.images)
  }

  /** Sends a queued message without waiting for the run to end; the rest stay queued. */
  const sendQueuedNow = async (id: string) => {
    const item = queue.value.find((entry) => entry.id === id)

    if (!item) {
      return
    }

    if (!streaming.value) {
      // Only a failed send leaves a queue with no run to cut, and it has to be drained by hand
      queue.value = queue.value.filter((entry) => entry.id !== id)
      await send(item.text, '', true, item.images)

      return
    }

    // It becomes the head so the run's end picks it first; `send` would queue it again
    queue.value = [item, ...queue.value.filter((entry) => entry.id !== id)]

    await abort()
  }

  // --- lifecycle ----------------------------------------------------------------------------------

  // Cross-page readers (the header's new-chat link, the settings roots) need the workspace of the
  // conversation last opened, which no view owns once the page is gone.
  const stopRemember = watch(
    state,
    (value) => {
      if (value) {
        rememberLastChat(value.session.id, value.session.containerId)
      }
    },
    { flush: 'sync' },
  )

  // `immediate` because a page can be opened onto a run that is already in flight, which no change
  // would ever report
  const stopWatchdog = watch(
    streaming,
    (value) => {
      if (value) {
        armWatchdog()
      } else {
        disarmWatchdog()
      }
    },
    { immediate: true },
  )

  // One message per run — the next one waits for its own end, which keeps the transcript in the
  // user's sending order.
  const stopQueue = watch(
    streaming,
    async (value, was) => {
      if (!was || value || !queue.value.length) {
        return
      }

      while (queue.value.length && !streaming.value) {
        const [next] = queue.value

        queue.value = queue.value.slice(1)

        // A failed send puts the text back into the box, which is where a queued message belongs
        if (!(await send(next.text, '', true, next.images))) {
          break
        }
      }
    },
    { flush: 'post' },
  )

  const release = () => {
    instances.delete(session)
    stopRemember()
    stopWatchdog()
    disarmWatchdog()
    stopQueue()
    document.removeEventListener('visibilitychange', onVisible)

    // Queued texts never left the box for the store, and the page that would have sent them is gone;
    // putting them back into the draft keeps them for the next open.
    if (queue.value.length) {
      setComposer(
        [...queue.value.map((item) => item.text), composerText.value].filter(Boolean).join('\n'),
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
    error: readonly(error),
    queue: readonly(queue),
    streaming,
    compacting,
    partial,
    parts,
    todos,
    effort,
    effortLevels,
    effortLabels,
    questionnaire,
    pause,
    approval,
    composer: computed({ get: () => composerText.value, set: setComposer }),
    composerHtml: readonly(composerHtml),
    replyId,
    attachments: readonly(composerImages),
    addAttachments,
    removeAttachment,
    clearAttachments,
    editing,
    open,
    adopt,
    revalidate,
    send,
    regenerate,
    rollback,
    previewRollback,
    refreshContext,
    answerQuestion,
    answerLimit,
    answerApproval,
    abort,
    compact,
    setEffort,
    setMode,
    setModel,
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

/** The list changed, so a page showing a draft may find that it is a conversation now. */
export const dispatchSessionsChanged = (summaries: readonly ChatSessionSummary[]) => {
  for (const session of instances) {
    session.handleSessionsChanged(summaries)
  }
}
