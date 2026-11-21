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
  defaultChatContainerId,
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

// Every live instance, so the one app-wide subscription can hand each event to the page it belongs to
const instances = new Set<ReturnType<typeof createChatSession>>()

const DRAFT_SAVE_DELAY = 400

/** How long a running conversation may go without an event before the page reads the run back. */
const STALL_MS = 20_000

/** Replaces a part by id, or appends it when it is new. */
const withPart = (state: ChatSessionState, part: ChatPart): ChatSessionState => ({
  ...state,
  parts: state.parts.some((entry) => entry.id === part.id)
    ? state.parts.map((entry) => (entry.id === part.id ? part : entry))
    : [...state.parts, part],
})

/** Drops a remembered model whose provider is gone; one that lost its key still comes back. */
const rememberedChatModel = (): ChatModelRef | null => {
  const remembered = parseModelValue(appSettings.value.chatModel)

  return remembered && availableModels.value.some((model) => sameModel(model, remembered))
    ? remembered
    : null
}

/** A model keeps its own last level, clamped to what it currently offers. */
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
  createdAt = new Date().toISOString(),
  updatedAt = createdAt,
): ChatSessionState => ({
  session: {
    id,
    containerId,
    title: '',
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
  /** A stop was sent and its end has not reached this page yet. */
  const stopping = ref(false)
  /** Where that stop lands; a graceful one can still be moved to land at once. */
  const stopMode = ref<ChatAbortMode>('now')
  // A failure of the call itself (transport, IPC) rather than of the run; the run reports its own
  // error inside `state`.
  const error = ref('')
  const queue = ref<readonly ChatQueueItem[]>([])
  const composerText = ref('')
  /** The box's mention HTML: the box itself, chips included. The text is what it converts to. */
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
  let pendingSave: { id: string; html: string; containerId: string } | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let stopTimer: ReturnType<typeof setTimeout> | undefined

  const chat = computed(() => state.value)
  const streaming = computed(() => state.value?.streaming ?? false)
  const compacting = computed(() => state.value?.compacting ?? false)
  const parts = computed<readonly ChatPart[]>(() => state.value?.parts ?? [])
  /** The reply row the run is writing: the streaming bubble reads its pictures back by this id. */
  const replyId = computed(() => state.value?.replyId)
  const todos = computed(() => state.value?.session.todos ?? [])
  const effort = computed<ChatEffortLevel>(() => state.value?.session.effort ?? defaultChatEffort)
  const questionnaire = computed(() => state.value?.questionnaire)
  const pause = computed(() => state.value?.pause)
  const approval = computed(() => state.value?.approval)
  const editing = computed(() => Boolean(composerEdit.value))
  /** The stops the open conversation's model declares; empty is a model with no effort slider. */
  const effortLevels = computed(() => modelEffortLevelsOf(state.value?.session.model))
  const effortLabels = computed(() => modelEffortLabelsOf(state.value?.session.model))
  /** A pending stop is waiting for the thought being written, so the next click has to force it. */
  const waitingForThought = computed(() => stopping.value && stopMode.value === 'afterThinking')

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

    const generation = openGeneration
    const next = await api.chat.get(current.session.id).catch(() => undefined)

    // The page may have moved on while the read was in flight, and a reply that landed meanwhile is
    // newer than a state assembled before it. The id alone cannot tell A read twice apart from A
    // read once: reopening the same conversation bumps the generation.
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
    void api.chat.saveDraft(save.id, save.html, save.containerId).catch(() => undefined)
  }

  /**
   * Writes the box directly: a failed send puts what was there back, bypassing the two-way binding.
   * The markup is what is stored, so a plain value is escaped into one.
   */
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
    // A stored message is plain text: the box needs the escaped markup it renders, not a chip form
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

  /** Applies a message patch; an id the list already holds is replaced rather than duplicated. */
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

      // The run of the conversation on screen just ended: the view that rendered the reply is the one
      // report that cannot be stale, so it clears the mark the main process may have missed. Judged off
      // the focused id, not the cache: a reply that lands while the user is on another page stays unread.
      if (current.streaming && !event.run.streaming && focusedId.value === current.session.id) {
        void api?.chat.markRead(current.session.id).catch(() => undefined)
      }

      return
    }

    if (event.type === 'part') {
      state.value = { ...withPart(current, event.part), revision: event.revision }

      return
    }

    // A delta carries one chunk, so it is appended rather than replacing the accumulated text. The
    // next run event re-sends the authoritative parts, so a chunk that arrives out of order is
    // corrected instead of corrupting the bubble.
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
        // Being on screen is the read receipt; the dot clears now rather than on the next open
        void api.chat.markRead(id).catch(() => undefined)
      } else if (draftContainer) {
        // A New chat has no stored session; its id is the state, the row only refines timestamps
        state.value = draftState(
          id,
          draftContainer ?? stored?.containerId ?? defaultChatContainerId,
          rememberedChatModel(),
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

  /** Re-reads the conversation already on screen without a loading state. */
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

  /**
   * Another window turned this draft into a stored conversation. The page keeps its id, so it only has
   * to stop calling itself a draft and read what that window wrote.
   */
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

  /**
   * Resolves once the run truly ends, over as many windows as it takes: a stop that lets a thought
   * finish waits on the model, which can outlast the first window.
   */
  const runSettled = async () => {
    let settled = !streaming.value

    while (!settled) {
      settled = await streamingSettled()
    }
  }

  /** The box leaves with the message it sent: its text, its pictures and the stored draft. */
  const handOverBox = (current: ChatSessionState) => {
    composerText.value = ''
    composerHtml.value = ''
    clearAttachments(true)
    takePendingSave()
    void api?.chat
      .saveDraft(current.session.id, '', current.session.containerId)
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

    const current = state.value
    const model = current?.session.model
    // The box's images travel with it even when there is nothing to say about them. A queued item
    // comes out of a ref, and its arrays are Proxies the IPC clone cannot copy. A chip is not the
    // box: it sends its own text and leaves both the draft and the pictures where they are.
    const images = fromSuggestion
      ? []
      : payloadImages(fromQueue || handedOver ? queued : composerImages.value)
    // The model reads `value`, which is already expanded; what the reader wrote survives beside it so
    // the bubble can keep showing `/name args` instead of the template it stood for.
    const shown = (display || (html ? mentionHtmlToText(html) : '')).trim()

    // A run cannot start without a model, so a draft needs one picked before its first message
    if (!api || !current || !model || (!value.trim() && !images.length)) {
      return null
    }

    // While streaming, the send mode decides between queuing the text and stopping the run first.
    // A message typed while an interject already waits for its thought joins the queue instead of
    // racing that stop into a second one.
    if (current.streaming) {
      if (appSettings.value.sendMode === 'interject' && !waitingForThought.value) {
        // The box hands the message over before the wait: a stop that lets a thought finish can take
        // a while, and a box still holding the text would let a second click send it twice.
        if (!fromQueue && !fromSuggestion && !handedOver) {
          handOverBox(current)
        }

        // The stop waits for the thought being written, so the run ends right after it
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

    // The box is borrowed by an edit: sending replaces that message instead of appending one, and a
    // failure keeps both the box and the edit alive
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
      // The box is cleared as soon as the message is on its way, and the stored copy has to go with
      // it: a queued save would write the sent text back, and the next open would show it again.
      handOverBox(current)
    }
    state.value = {
      ...current,
      streaming: true,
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
            value,
            images,
            shown || undefined,
          )
        : await api.chat.send(current.session.id, value, images, shown || undefined)

      draft.value = false
      // The draft is a stored conversation now: the next empty page needs an id of its own
      forgetDraft(current.session.containerId)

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
      // The text left the box before the call; a failed send must not lose it. The markup wins when
      // there is any: it is the box the user actually wrote, chips included. A chip never took the
      // box, and a queued item goes back to the queue, so neither has anything to put back here.
      if (!fromSuggestion && (!fromQueue || handedOver)) {
        setComposer(html ? mentionHtmlToText(html) : value, html)
        addAttachments(images)
      }

      return null
    }
  }

  // --- actions on the open conversation -----------------------------------------------------------

  /**
   * Stops the run. `now` cuts the request at once; `afterThinking` lets the thought being written
   * finish first, because a block cut mid-thought cannot be replayed. A click while a graceful stop
   * is pending forces it to land at once. Answers whether a run took the stop.
   */
  const abort = async (mode: ChatAbortMode = 'now'): Promise<boolean> => {
    const current = state.value

    if (!api || !current) {
      return false
    }

    // A graceful stop already pending needs no second request; the plain stop below still forces it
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
      // The answer is whether a run accepted the stop, not whether it has finished: the end of the
      // run reaches this page as the next state event, which `runSettled` waits on.
      if (await api.chat.abort(current.session.id, mode)) {
        return true
      }

      // What is on screen belongs to a run that is already over, whose end never reached this page.
      // Reading the stored state back is the recovery — without it the view keeps streaming a reply
      // the main process has finished, and every further click repeats this.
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

  /** Appends to the last reply; the main process keeps its row and seeds the run with its parts. */
  const continueReply = async () => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      state.value = await api.chat.continueReply(current.session.id)
      error.value = ''
    } catch (cause) {
      fail(cause)
    }
  }

  /** Moves a reply between its archived versions; the message keeps its place in the conversation. */
  const switchVariant = async (messageId: string, direction: -1 | 1) => {
    const current = state.value

    if (!api || !current) {
      return
    }

    try {
      state.value = await api.chat.switchVariant(current.session.id, messageId, direction)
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

      // Remembered per model, so switching away and back brings this level back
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
    setComposer(item.display ?? item.text)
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

    // The same courtesy as an interjected message: the thought being written is not cut in half
    await abort('afterThinking')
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

    // Queued texts never left the box for the store, and the page that would have sent them is gone;
    // putting them back into the draft keeps them for the next open.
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
