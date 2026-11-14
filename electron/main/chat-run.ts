import type {
  ChatEvent,
  ChatImage,
  ChatMessage,
  ChatMessageOp,
  ChatPart,
  ChatRunState,
  ChatSession,
  ChatSessionMeta,
  ChatSessionState,
  ChatSessionSummary,
  ChatUsage,
  ChatWaitingKind,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { FixedTokens } from './chat-compaction.js'
import type { ToolHost, Toolset } from './tools/types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { AssistantMessage, Context, Message, ToolCall } from '@earendil-works/pi-ai'
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { randomUUID } from 'node:crypto'
import { contextBudgetOf } from '../../shared/chat/chat-budget.js'
import {
  finishRun,
  listChatContainers,
  listChatSessions,
  readChatSession,
  readSessionSystemPrompt,
  readSessionPromptStamp,
  replyMessageIdOf,
  readSessionPruneBefore,
  readSessionToolNames,
  saveReplyParts,
  setMessageContext,
  updateSessionPruneBefore,
  updateSessionSystemPrompt,
  updateSessionTodos,
  updateSessionToolNames,
} from '../../shared/chat/chat-store.js'
import {
  chatImageBytesOf,
  clampThinkingLevel,
  maxChatImagesTotalBytes,
  maxChatOutputImages,
  partRefOf,
} from '../../shared/chat/chat.js'
import { sourcesOf } from '../../shared/chat/tool-sources.js'
import { namedRootsOrHome } from '../../shared/chat/workspace-roots.js'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  createModelRuntime,
  providerHeaderOverride,
  type ProviderKeyResolver,
} from '../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings, readSettingsOr } from '../../shared/settings/settings.js'
import { readAdvisorTurns } from '../../shared/tools/advisor-context.js'
import { runAdvisor } from './advisor.js'
import { broadcastToWindows } from './broadcast.js'
import { askApproval, approvalPauseOf, reviewToolCall } from './chat-approval.js'
import {
  compactContext,
  contextMessages,
  estimateContextTokensFromAnchor,
  withContext,
  type CompactionResult,
} from './chat-compaction.js'
import { createDeltaBuffer } from './chat-delta.js'
import { chatFailureOf } from './chat-failure.js'
import { askLimitContinue, limitPauseOf } from './chat-limits.js'
import { outputImagesOf } from './chat-output-images.js'
import {
  withNewPart,
  withOpenToolsClosed,
  withPart,
  withTextDelta,
  withThinkingDelta,
  withThinkingDuration,
  withThinkingEnd,
  withThinkingStart,
  withToolCall,
  withToolOutput,
} from './chat-parts.js'
import { keepToolTurns, pruneBoundaryOf, toolResultText } from './chat-prune.js'
import { askUser, questionnaireOf } from './chat-questions.js'
import { suggestReplies } from './chat-suggestions.js'
import {
  deniedOutput,
  cappedToolImages,
  runLimited,
  toolConcurrency,
  toolImagesOf,
  toolOutputOf,
  type PlannedCall,
} from './chat-tools.js'
import {
  estimateToolsTokens,
  usageOf,
  withContextBreakdown,
  withEarlierTotals,
  type PromptSizes,
} from './chat-usage.js'
import { captureBefore, checkpointWindow, commitTurn, openTurn } from './checkpoints.js'
import { contextMessageOf } from './context-message.js'
import { credentialStore } from './credentials.js'
import { defaultWorkspacePath } from './default-workspace.js'
import { instructionFiles } from './instructions.js'
import { logError, logWarn } from './log.js'
import { whenMcpReady } from './mcp/manager.js'
import { textOf } from './message-text.js'
import { pauseKindOf } from './pause-registry.js'
import { lastNetworkFailure, providerFetch } from './provider-fetch.js'
import { estimateSkillsTokens, skillsHint } from './skills.js'
import { runExplore, configuredModelOf } from './subagent.js'
import {
  buildSystemPrompt,
  isPromptCurrent,
  promptStampOf,
  readCustomPrompt,
  readPromptBlocks,
} from './system-prompt.js'
import { askUserName } from './tools/ask-user.js'
import { declaredTools, forgetLoadedTools, resolveTools, toolLimits } from './tools/index.js'
import { createPathResolver } from './tools/paths.js'

/**
 * In-memory run state: claims, streamed parts, revisions and which window is watching. The store
 * keeps the durable half; the IPC surface stays in chat-sessions.ts.
 */

/** The turn a continue sends; it asks for the next words without becoming a stored message. */
const continueInstruction =
  'Continue from exactly where the previous reply stopped. Do not repeat anything already written; begin with the next word or sentence.'

/** One turn in flight. */
export type ChatRun = {
  controller: AbortController
  parts: ChatPart[]
  /** The reply row a reloading window reads pictures from. */
  replyId?: string
  /** Sends the buffered chunk before anything that carries the full parts. */
  flushDeltas?: () => void
  /** A summary paid by this run; the claim is still the run's. */
  compacting?: boolean
  /** This run appends to the last reply instead of writing a new one. */
  continuing?: boolean
  /** What the reply cost before this run appended to it, so its totals stay the reply's own. */
  resumeUsage?: ChatUsage
}

/** One slot per conversation: a run and a compaction cannot overlap. */
type Claim = { kind: 'run'; run: ChatRun } | { kind: 'compaction'; controller: AbortController }

const claims = new Map<string, Claim>()
const runErrors = new Map<string, string>()
const suggesting = new Map<string, AbortController>()
const revisions = new Map<string, number>()
/** Conversation on screen per window, or parked here while minimized. */
const viewing = new Map<number, string>()
const suspended = new Map<number, string>()

export const setActiveSession = (windowId: number, sessionId: string | null) => {
  suspended.delete(windowId)

  if (sessionId) {
    viewing.set(windowId, sessionId)
  } else {
    viewing.delete(windowId)
  }
}

/** Stops counting a window as a viewer; the reply that lands meanwhile stays unread. */
export const suspendActiveSession = (windowId: number) => {
  const sessionId = viewing.get(windowId)

  if (sessionId) {
    viewing.delete(windowId)
    suspended.set(windowId, sessionId)
  }
}

/** Puts the page back only when the renderer has not reported a newer one already. */
export const resumeActiveSession = (windowId: number) => {
  const sessionId = suspended.get(windowId)

  if (sessionId) {
    suspended.delete(windowId)

    if (!viewing.has(windowId)) {
      viewing.set(windowId, sessionId)
    }
  }
}

const isBeingViewed = (sessionId: string) => [...viewing.values()].includes(sessionId)

const runOf = (id: string) => {
  const claim = claims.get(id)

  return claim?.kind === 'run' ? claim.run : undefined
}

/** Anything that changes the conversation waits for the one slot: sending and compacting exclude each other. */
export const isBusy = (id: string) => claims.has(id)

/** Aborts the run or the manual compaction in flight; `false` means the conversation is idle. */
export const abortRun = (id: string) => {
  const claim = claims.get(id)

  if (!claim) {
    return false
  }

  if (claim.kind === 'run') {
    // An automatic compaction runs under the run's controller, so this aborts it too
    claim.run.controller.abort()
  } else {
    claim.controller.abort()
  }

  return true
}

/** Claims the slot before any await, so a stop clicked while the model resolves has a run to abort. */
export const claimRun = (id: string): ChatRun => {
  if (claims.has(id)) {
    throw new AppError('chat.busy')
  }

  const run: ChatRun = { controller: new AbortController(), parts: [] }

  claims.set(id, { kind: 'run', run })

  return run
}

/** The same slot, held by a summary request instead of a turn. */
export const claimCompaction = (id: string): AbortController => {
  if (claims.has(id)) {
    throw new AppError('chat.busy')
  }

  const controller = new AbortController()

  claims.set(id, { kind: 'compaction', controller })

  return controller
}

/** `run` makes a holder that already lost the slot unable to release the one that replaced it. */
export const releaseRun = (id: string, run?: ChatRun) => {
  const claim = claims.get(id)

  if (!claim || (run && (claim.kind !== 'run' || claim.run !== run))) {
    return
  }

  claims.delete(id)
}

const releaseCompaction = (id: string, controller: AbortController) => {
  const claim = claims.get(id)

  if (claim?.kind === 'compaction' && claim.controller === controller) {
    claims.delete(id)
  }
}

/** Stops a deleted conversation before it can broadcast a session the sidebar no longer has. */
export const dropRun = (id: string) => {
  const claim = claims.get(id)

  if (claim?.kind === 'run') {
    claim.run.controller.abort()
  } else {
    claim?.controller.abort()
  }

  claims.delete(id)
  revisions.delete(id)
  suggesting.get(id)?.abort()
  suggesting.delete(id)
  runErrors.delete(id)
  forgetLoadedTools(id)
}

const broadcast = (event: ChatEvent) => broadcastToWindows(ipcChannels.chat.event, event)

/** What the conversation's run is parked on, if anything; the pause itself stays in the window. */
const waitingKindOf = (sessionId: string): ChatWaitingKind | null => pauseKindOf(sessionId) ?? null

// A run is a lease held in memory, so the list the sidebar reads has to be assembled here rather
// than in the store: a run left behind in another container must still show as busy.
export const listSummaries = (): ChatSessionSummary[] =>
  listChatSessions().map((session) => ({
    ...session,
    running: runOf(session.id) !== undefined,
    waiting: waitingKindOf(session.id),
  }))

export const broadcastSessions = () => {
  try {
    broadcast({ type: 'sessions', sessions: listSummaries() })
  } catch (error) {
    logError('chat', 'failed to list sessions', error)
  }
}

export const broadcastContainers = () => {
  try {
    broadcast({ type: 'containers', containers: listChatContainers() })
  } catch (error) {
    logError('chat', 'failed to list containers', error)
  }
}

/** Drops an image's bytes: the renderer asks for them by part id when it first draws the picture. */
const messageRefOf = (message: ChatMessage): ChatMessage => ({
  ...message,
  ...(message.parts ? { parts: message.parts.map(partRefOf) } : {}),
})

const bumpRevision = (id: string) => {
  const revision = (revisions.get(id) ?? 0) + 1

  revisions.set(id, revision)

  return revision
}

const revisionOf = (id: string) => revisions.get(id) ?? 0

/** Everything about the conversation except its transcript. */
const metaOf = (session: ChatSession): ChatSessionMeta => {
  const { messages: _messages, ...meta } = session

  return meta
}

/** The run's slice: what a `run` event carries, and the half of a snapshot that never reaches disk. */
const runStateOf = (sessionId: string): ChatRunState => {
  const run = runOf(sessionId)
  const claim = claims.get(sessionId)

  return {
    streaming: Boolean(run),
    compacting: run?.compacting === true || claim?.kind === 'compaction',
    replyId: run?.replyId,
    parts: (run?.parts ?? []).map(partRefOf),
    error: runErrors.get(sessionId),
    questionnaire: questionnaireOf(sessionId),
    pause: limitPauseOf(sessionId),
    approval: approvalPauseOf(sessionId),
  }
}

/** Any event carrying the full parts must go out after the chunk those parts already contain. */
const flushRunDeltas = (id: string) => {
  runOf(id)?.flushDeltas?.()
}

export const stateOf = (session: ChatSession): ChatSessionState => {
  flushRunDeltas(session.id)

  return {
    session: { ...metaOf(session), messages: session.messages.map(messageRefOf) },
    revision: revisionOf(session.id),
    ...runStateOf(session.id),
  }
}

/** The durable half changed; the transcript is not part of this event. */
export const emitSession = (session: ChatSession) => {
  flushRunDeltas(session.id)

  broadcast({
    type: 'session',
    sessionId: session.id,
    revision: bumpRevision(session.id),
    session: metaOf(session),
  })
}

/** The run moved: a pause opened or closed, its parts started, its flag flipped. */
export const emitRun = (session: ChatSession) => {
  flushRunDeltas(session.id)

  broadcast({
    type: 'run',
    sessionId: session.id,
    revision: bumpRevision(session.id),
    run: runStateOf(session.id),
  })
}

const emitMessages = (sessionId: string, ops: ChatMessageOp[]) => {
  flushRunDeltas(sessionId)

  broadcast({ type: 'messages', sessionId, revision: bumpRevision(sessionId), ops })
}

/** The transcript was cut or replaced whole; the renderer starts its copy from this list. */
export const emitMessagesReset = (session: ChatSession) => {
  emitMessages(session.id, [{ op: 'reset', messages: session.messages.map(messageRefOf) }])
}

export const emitState = (session: ChatSession) => {
  emitSession(session)
  emitRun(session)
}

/**
 * The forced write of each in-flight reply, so a quit can keep the text written since the last
 * snapshot. Empty at rest: a run registers in `executeRun` and is removed when it settles.
 */
const partFlushers = new Map<string, () => void>()

/** Writes every reply still streaming. Called once on quit, before the database closes. */
export const flushRuns = () => {
  for (const flush of partFlushers.values()) {
    try {
      flush()
    } catch (error) {
      logError('chat', 'failed to flush a reply before quitting', error)
    }
  }
}

// The one place a run ends: drop the claim, record the outcome, tell the renderer.
const settle = (session: ChatSession, run: ChatRun, error: string | undefined) => {
  partFlushers.delete(session.id)

  if (error) {
    runErrors.set(session.id, error)
  } else {
    runErrors.delete(session.id)
  }

  // Before the claim goes: a chunk still buffered would otherwise be sent after the events below
  flushRunDeltas(session.id)
  releaseRun(session.id, run)

  const reply = run.replyId
    ? session.messages.find((message) => message.id === run.replyId)
    : undefined

  if (reply) {
    // `append` on a row the renderer already holds replaces it by id
    emitMessages(session.id, [{ op: 'append', message: messageRefOf(reply) }])
  } else if (run.replyId) {
    // The run produced nothing, so the provisional row it opened was deleted
    emitMessages(session.id, [{ op: 'remove', id: run.replyId }])
  }

  emitState(session)
  broadcastSessions()
}

/** Resolves when the run is stopped, so a wait that does not watch the signal can still end. */
const whenAborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()

      return
    }

    signal.addEventListener('abort', () => resolve(), { once: true })
  })

// Both the openai and the anthropic SDKs reduce every network failure to this one fixed sentence,
// whatever actually happened to the socket
const connectionErrorMessage = 'Connection error.'

/**
 * The sentence alone is useless on screen. The reason itself dies inside the SDK, except where the
 * request was made — the fetch wrapper kept it under the run's own abort signal, the one object
 * every request of this run shares.
 */
const failureDetailOf = (message: string | undefined, signal: AbortSignal): string | undefined => {
  if (message !== connectionErrorMessage) {
    return message
  }

  const failure = lastNetworkFailure(signal)

  return failure ? `${message} (${failure.detail} — ${failure.url})` : message
}

// A crash costs at most one flush window of the reply. Writing on every token would commit thousands
// of times per answer; writing less often would lose more than a sentence.

/**
 * The folders a run works in, the primary one first, so a run reaches the workspace it is filed
 * under: a `.code-workspace` contributes every folder it lists, not just the first. The built-in
 * container has no path of its own and works in the configured default folder, else downloads.
 */
const workspaceOf = (session: ChatSession): NamedRoot[] =>
  namedRootsOrHome(
    listChatContainers().find((entry) => entry.id === session.containerId)?.roots ?? [],
    defaultWorkspacePath(),
  )

/**
 * The provider's entry for the model a conversation uses, with a runtime that resolves its key from
 * the credential store. Sending and compacting both need the pair, and a model the provider no
 * longer lists fails the same way in both.
 */
const openModel = (session: ChatSession, providers: ModelProvider[], provider: ModelProvider) => {
  const resolveKey: ProviderKeyResolver = async (entry) =>
    entry.credentialId ? await credentialStore.get(entry.credentialId) : undefined
  const models = createModelRuntime(providers, resolveKey)
  const model = models.getModel(provider.id, session.model.modelId)

  if (!model) {
    throw new AppError('chat.modelMissing', undefined, {
      detail: `no such model: ${session.model.providerId}/${session.model.modelId}`,
    })
  }

  return { models, model }
}

/** Everything the prompt is composed from, read fresh: a conversation frozen before this ran keeps its own. */
const composePrompt = (
  roots: readonly NamedRoot[],
  toolset: Toolset,
  customPrompt = readCustomPrompt(),
  blocks = readPromptBlocks(),
) =>
  buildSystemPrompt({
    blocks,
    roots,
    instructions: instructionFiles(roots),
    skills: skillsHint(roots),
    toolset,
    customPrompt,
  })

/**
 * The prompt a conversation keeps: built on its first run and stored with it, then replayed byte for
 * byte on every later turn. Providers cache a request prefix, so a prompt rebuilt per turn — because
 * an instruction file or the custom block was edited, say — throws that cache away and re-bills the
 * whole conversation. An edit therefore reaches the next new conversation, not one that is already
 * open; `chat:refreshContext` is how a user asks for it in the open one, once, deliberately.
 *
 * The single exception is a prompt stored by an older build. Rebuilding it costs one cache miss that
 * the restart which installed that build has already paid for.
 */
const promptFor = (session: ChatSession, roots: readonly NamedRoot[], toolset: Toolset) => {
  // Read once and reused: the stamp catches an edited packaged block without bumping a version number
  const blocks = readPromptBlocks()
  const frozen = readSessionSystemPrompt(session.id)

  if (frozen !== null && isPromptCurrent(readSessionPromptStamp(session.id), blocks)) {
    return frozen
  }

  const prompt = composePrompt(roots, toolset, undefined, blocks)

  try {
    // The stale path lands here too: the row is overwritten, so the next turn reads the new text
    // instead of composing it again
    updateSessionSystemPrompt(session.id, prompt, promptStampOf(blocks))
  } catch (error) {
    // The run can go ahead with it either way; the next turn simply builds the same text again
    logError('chat', 'failed to store the system prompt', error)
  }

  return prompt
}

const storeToolNames = (sessionId: string, names: readonly string[]) => {
  try {
    updateSessionToolNames(sessionId, names)
  } catch (error) {
    // A list that could not be stored costs the cache, never the answer the user is waiting for
    logError('chat', 'failed to store the tool list', error)
  }
}

const executeRun = async (
  session: ChatSession,
  runId: string,
  run: ChatRun,
  providers: ModelProvider[],
  provider: ModelProvider,
) => {
  const id = session.id
  const controller = run.controller
  // What this turn is about to change on disk, so `/rewind` can put it back
  const turn = openTurn(id)
  let final: AssistantMessage | undefined
  // The span of that same request's output, so it divides its `usage` without mixing requests
  let decodeMs: number | undefined
  // Totals of every request the reply makes; `final` carries only the last one
  const totals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  let requests = 0
  let fixedPromptTokens: PromptSizes | undefined
  let detail: string | undefined
  let limitStop: string | undefined
  let text = ''
  let opened: ReturnType<typeof openModel> | undefined
  // Shared with the state the renderer reads, so both describe the same run. Folds replace the list,
  // which is why every one of them writes back through `setParts`.
  let parts = run.parts

  const setParts = (next: ChatPart[]) => {
    parts = next
    run.parts = next
  }

  const deltas = createDeltaBuffer((partId, delta) =>
    broadcast({ type: 'delta', sessionId: id, partId, delta, revision: bumpRevision(id) }),
  )
  const flushDelta = deltas.flush

  run.flushDeltas = flushDelta

  // The reply row is the only place streamed text survives a crash; one write a second is the
  // recovery window, and `force` is for a compaction that replays the row immediately.
  const partsSnapshotIntervalMs = 1000
  let lastPartsSnapshot = 0

  const snapshotParts = (force = false) => {
    const now = Date.now()

    if (!force && now - lastPartsSnapshot < partsSnapshotIntervalMs) {
      return
    }

    lastPartsSnapshot = now

    try {
      saveReplyParts(runId, parts)
    } catch (error) {
      // The run finishes with a full write either way; a failed snapshot only weakens recovery
      logError('chat', 'failed to snapshot the reply', error)
    }
  }

  partFlushers.set(id, () => snapshotParts(true))

  // The renderer replaces a part by id, so a part that grows or gets its result is sent again whole
  const emit = (part: ChatPart) => {
    flushDelta()
    broadcast({ type: 'part', sessionId: id, part: { ...part }, revision: bumpRevision(id) })
    snapshotParts()
  }

  const appendText = (delta: string) => {
    text += delta

    const folded = withTextDelta(parts, delta)

    setParts(folded.parts)

    if (folded.added) {
      // The first chunk arrives with the part that carries it, so it is not sent twice
      emit(folded.added)

      return
    }

    if (!folded.grown) {
      return
    }

    snapshotParts()
    // Only the new chunk crosses IPC: sending the accumulated text would be quadratic in bytes
    deltas.push(folded.grown.id, delta)
  }

  const appendThinking = (delta: string) => {
    const folded = withThinkingDelta(parts, delta)

    setParts(folded.parts)

    if (folded.grown) {
      deltas.push(folded.grown.id, delta)
    }
  }

  // A generated picture exists only in the raw chunk: pi's normalized stream has no block for it
  const outputImages: ChatImage[] = []
  const seenOutputImages = new Set<string>()
  let outputImageBytes = 0
  let appendedOutputImages = 0
  let droppedOutputImages = 0
  let warnedRemoteImage = false

  // A Set of full payloads would keep a second copy of every multi-megabyte picture
  const imageKeyOf = (data: string) => `${data.length}:${data.slice(0, 32)}:${data.slice(-32)}`

  // Once per run, not once per process: a stream repeats the same chunk shape for every picture
  const warnRemoteImage = () => {
    if (warnedRemoteImage) {
      return
    }

    warnedRemoteImage = true
    logWarn(
      'chat',
      'a provider returned a remote image URL; only inline base64 pictures are stored',
    )
  }

  const collectOutputImages = (chunk: unknown) => {
    for (const image of outputImagesOf(chunk, warnRemoteImage)) {
      const key = imageKeyOf(image.data)
      const bytes = chatImageBytesOf(image.data)

      if (seenOutputImages.has(key)) {
        continue
      }

      if (
        outputImages.length >= maxChatOutputImages ||
        outputImageBytes + bytes > maxChatImagesTotalBytes
      ) {
        droppedOutputImages += 1
        seenOutputImages.add(key)
        continue
      }

      seenOutputImages.add(key)
      outputImageBytes += bytes
      outputImages.push(image)
    }
  }

  // A generated picture is a part of its own: it is not words, and the transcript cannot replay it
  const appendOutputImages = () => {
    for (const image of outputImages.slice(appendedOutputImages)) {
      const folded = withPart(parts, {
        id: randomUUID(),
        type: 'output-image',
        data: image.data,
        mimeType: image.mimeType,
      })

      setParts(folded.parts)

      if (folded.added) {
        emit(folded.added)
      }
    }

    appendedOutputImages = outputImages.length
  }

  // An overflow replays the same prompt, so its pictures arrive again with the new stream
  const dropPendingOutputImages = () => {
    for (const image of outputImages.splice(appendedOutputImages)) {
      seenOutputImages.delete(imageKeyOf(image.data))
      outputImageBytes -= chatImageBytesOf(image.data)
    }
  }

  try {
    // A stored level may no longer exist on the model; the request uses the curated list.
    const declaredLevels =
      provider.models.find((entry) => entry.id === session.model.modelId)?.thinkingLevels ?? []
    const effort = clampThinkingLevel(session.effort, declaredLevels)
    const runtime = openModel(session, providers, provider)
    const { models, model } = runtime

    opened = runtime

    const roots = workspaceOf(session)
    const cwd = roots[0].path
    /** A pause reaches the open window as a run event and the sidebar as a list push. */
    const notifyPause = () => {
      emitRun(session)
      broadcastSessions()
    }
    const host: ToolHost = {
      cwd,
      resolvePath: createPathResolver(roots),
      roots,
      notify: () => emitState(session),
      ask: (questions) => askUser(session.id, questions, controller.signal, notifyPause),
      explore: (prompt) =>
        runExplore({
          prompt,
          roots,
          host,
          models,
          model: configuredModelOf({
            providers,
            models,
            fallback: model,
            stored: readSettings()[settingsKeys.tools.subagentModel],
          }),
          signal: controller.signal,
        }),
      // Read when the tool runs, not when the host is built: the run keeps appending to this list
      advise: (question) => {
        const settings = readSettings()

        return runAdvisor({
          question,
          transcript: messages,
          turns: readAdvisorTurns(settings[settingsKeys.tools.advisorTurns]),
          roots,
          models,
          model: configuredModelOf({
            providers,
            models,
            fallback: model,
            stored: settings[settingsKeys.tools.advisorModel],
          }),
          signal: controller.signal,
        })
      },
      setTodos: (todos) => {
        // The run's own object is what `emitState` renders, and the write is what survives a restart
        session.todos = todos

        try {
          updateSessionTodos(session.id, todos)
        } catch (writeError) {
          // A list the user can still see beats a failed tool call: the write only matters later
          logError('chat', 'failed to store the plan', writeError)
        }

        emitSession(session)
      },
    }
    // Executable calls, which grows when the model loads a tool mid-turn
    const byName = new Map<string, AgentTool<any>>()
    // Declarations still owed to the model. They are appended after a batch's tool results, so no
    // provider ever sees a system message wedged between a call and its result.
    const declared: AgentTool<any>[] = []
    // The declarations this conversation started with; null until this run decides and stores them
    let toolNames = readSessionToolNames(session.id)

    // This run freezes the tool list, so give starting servers a bounded chance to appear first
    if (!toolNames && !controller.signal.aborted) {
      await Promise.race([whenMcpReady(), whenAborted(controller.signal)])
    }

    // Resolved once; only an explicit load changes it during the turn
    const toolset = resolveTools(host, {
      sessionId: session.id,
      ...(toolNames ? { frozen: toolNames } : {}),
      onLoaded: (loaded) => {
        for (const tool of loaded) {
          byName.set(tool.name, tool)
        }

        // Not added to `tools`: the declaration reaches the model through the transcript instead
        declared.push(...loaded)
      },
    })
    const { tools, disabled } = toolset

    // Only the first run stores the list; later runs replay it so the cached prefix stays valid
    if (!toolNames && !controller.signal.aborted) {
      toolNames = toolset.names
      storeToolNames(session.id, toolNames)
    }

    // A tool loaded on an earlier turn is executable again, even though it is not declared here
    for (const [name, tool] of toolset.available) {
      byName.set(name, tool)
    }

    const prompt = promptFor(session, roots, toolset)
    const fixed: FixedTokens = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(tools),
    }
    fixedPromptTokens = { ...fixed, skills: estimateSkillsTokens(roots) }

    const budget = contextBudgetOf(model.contextWindow, model.maxTokens)

    const promptMessage = [...session.messages].reverse().find((message) => message.role === 'user')

    // A regenerate reuses the prompt row; its previous context part must not be replayed as well. A
    // continue leaves it alone: that prompt was already stored with the reminder it was sent with.
    if (promptMessage && !run.continuing) {
      promptMessage.parts = promptMessage.parts?.filter((part) => part.type !== 'context')
    }

    const contextText = contextMessageOf(new Date(), {
      name: model.name,
      id: model.id,
      provider: provider.name,
    })

    // A continue has no new prompt row: this turn rides on the existing reply and is never stored. The
    // reminder goes here rather than on the original prompt, whose bytes the cache already holds.
    const continueTurn: Message | undefined = run.continuing
      ? {
          role: 'user',
          content: withContext(continueInstruction, contextText),
          timestamp: Date.now(),
        }
      : undefined
    const withContinueTurn = (context: Message[]) =>
      continueTurn ? [...context, continueTurn] : context

    // The stored boundary, not one worked out from the history: recomputing it per turn would move
    // the rewrite and end the provider's cached prefix every time.
    let pruneBeforeSeq = readSessionPruneBefore(id)

    /** The bytes this conversation's next request carries, boundary and continue turn included. */
    const replayOf = (live: ChatSession) =>
      withContinueTurn(contextMessages(live, provider, Number.POSITIVE_INFINITY, pruneBeforeSeq))

    let messages = replayOf(session)

    if (!run.continuing && promptMessage) {
      // Stored on the prompt, so a replay rebuilds the same bytes instead of re-announcing it
      setMessageContext(session.id, promptMessage.id, contextText)

      // The reminder rides on this turn's prompt: a system message would move every byte after it
      const livePrompt = messages[messages.length - 1]

      if (livePrompt?.role === 'user') {
        livePrompt.content = withContext(livePrompt.content, contextText)
      }
    }

    let estimate = estimateContextTokensFromAnchor(messages, fixed)

    /** Compaction changes which messages the next request sends, so the run engine owns it. */
    const compact = async (estimateBefore: number) => {
      // The run still holds the slot; this flag is what the window reads
      run.compacting = true
      emitState(session)

      try {
        const result = await compactContext({
          session,
          provider,
          models,
          model,
          systemPrompt: prompt,
          tools,
          fixed,
          budget,
          signal: controller.signal,
          estimateBefore,
          automatic: true,
        })

        if (result.status === 'compacted') {
          session.compaction = result.compaction

          // The reply row already holds this run's rounds; nothing has to be spliced in
          const live = readChatSession(session.id, { unfinished: true })

          if (live) {
            messages = replayOf(live)
          }

          estimate = estimateContextTokensFromAnchor(messages, fixed)
        }

        return result
      } finally {
        run.compacting = false
        emitState(session)
      }
    }

    /** Whatever the estimate was at the last attempt: a compaction is not retried until it is earned. */
    let lastCompactAt = 0

    /**
     * Keeps the next request inside the window. The summary replaces the prefix wholesale, so it is
     * tried first; pruning is the fallback. Pruning costs nothing but bytes, so it is not held back
     * by the summary's cooldown: only the model call is.
     */
    const makeRoom = async () => {
      if (controller.signal.aborted || budget.inputBudget <= 0 || estimate < budget.trigger) {
        return
      }

      // A summary costs a model call, so it repeats only after the history grew back by minReduction
      if (estimate - lastCompactAt >= budget.minReduction) {
        lastCompactAt = estimate

        // The replay below reads this row, so what the run has written has to be in it
        snapshotParts(true)

        const result = await compact(estimate)

        if (result.status === 'compacted') {
          // `compact` replaced the replay with the summary; there is nothing left to prune
          return
        }
      }

      // The boundary moves only when the turn it protects has aged out of the kept window. Moving it
      // further, or working it out afresh each turn, would rewrite the middle of the prompt and
      // invalidate everything a provider had cached after that point.
      const boundary = pruneBoundaryOf(session.messages, keepToolTurns)

      if (boundary <= pruneBeforeSeq) {
        return
      }

      pruneBeforeSeq = boundary
      updateSessionPruneBefore(id, boundary)

      // The boundary changes the replay, and this run's own rounds live in the reply row by now
      snapshotParts(true)

      const live = readChatSession(id, { unfinished: true })

      if (live) {
        messages = replayOf(live)
      }

      estimate = estimateContextTokensFromAnchor(messages, fixed)
    }

    if (!controller.signal.aborted) {
      await makeRoom()
    }

    const options = {
      signal: controller.signal,
      // Lets session-aware providers reuse the prompt
      sessionId: session.id,
      // The fetch wrapper is the only place the network-level failure is still on hand
      fetch: providerFetch,
      onProviderStreamEvent: collectOutputImages,
      ...(effort === 'off' ? {} : { reasoning: effort }),
      ...providerHeaderOverride(provider.headers),
    }

    // Replay keeps a thinking block only when the protocol accepts it and its signature was stored;
    // dropping the rest here keeps the live request byte-identical to the next turn's replay
    const keepThinking = (block: AssistantMessage['content'][number]) =>
      provider.protocol !== 'openai-completions' &&
      block.type === 'thinking' &&
      Boolean(block.thinkingSignature)

    const forModel = (message: AssistantMessage): AssistantMessage =>
      message.content.some((block) => block.type === 'thinking' && !keepThinking(block))
        ? {
            ...message,
            content: message.content.filter(
              (block) => block.type !== 'thinking' || keepThinking(block),
            ),
          }
        : message

    // Read here rather than with the prompt: these are run guards, not part of what the model sees
    const limits = toolLimits()
    let maxRounds = limits.maxRounds
    let maxCalls = limits.maxCalls
    let callsUsed = 0
    let extensions = 0
    let overflowRetried = false
    let round = 0

    /**
     * Pauses the run on a spent budget. False means the run ends: the user stopped it, or every
     * extension is gone. A long task is not a loop, and only the user can tell the two apart, so
     * both limits ask instead of stopping.
     */
    const askBudget = async (reason: 'rounds' | 'calls', used: number, limit: number) => {
      if (extensions >= limits.maxExtensions) {
        limitStop = new AppError('chat.toolLimit').message

        return false
      }

      const decision = await askLimitContinue({
        sessionId: id,
        reason,
        used,
        limit,
        extensionsLeft: limits.maxExtensions - extensions,
        signal: controller.signal,
        notify: notifyPause,
      })

      if (decision === 'stop') {
        controller.abort()

        return false
      }

      extensions += 1
      maxRounds += limits.maxRounds
      maxCalls += limits.maxCalls

      return true
    }

    while (true) {
      // A stop that arrived during a pause, a tool or the summary has nothing left to ask
      if (controller.signal.aborted) {
        break
      }

      if (round > 0 && (round >= maxRounds || callsUsed >= maxCalls)) {
        const overCalls = callsUsed >= maxCalls
        const canGo = await askBudget(
          overCalls ? 'calls' : 'rounds',
          overCalls ? callsUsed : round,
          overCalls ? maxCalls : maxRounds,
        )

        if (!canGo) {
          break
        }
      }

      // The estimate is anchored on the last usage the provider reported, which is a round behind by
      // now: measure what this run has actually appended, and make room before asking again
      if (round > 0) {
        estimate = estimateContextTokensFromAnchor(messages, fixed)

        await makeRoom()
      }

      // `makeRoom` can wait on a summary; a stop during it must not be followed by a request
      if (controller.signal.aborted) {
        break
      }

      const context: Context = {
        systemPrompt: prompt,
        messages,
        tools,
      }
      const stream = models.streamSimple(model, context, options)
      const calls: ToolCall[] = []
      let current: AssistantMessage | undefined
      // Whether the reply's tail is a thinking block that has not been closed yet
      let thinkingOpen = false
      let thinkingStartedAt = 0
      let thinkingLastDeltaAt = 0
      // First token out to last token in; the wait before the first one is not charged to it
      let decodeStartedAt = 0
      let decodeEndedAt = 0

      const decodeSpan = () =>
        decodeStartedAt && decodeEndedAt > decodeStartedAt
          ? Math.round(decodeEndedAt - decodeStartedAt)
          : undefined

      // Some adapters emit `thinking_end` only at the end; the first non-thinking event closes it.
      const closeThinking = () => {
        if (!thinkingOpen) {
          return
        }

        const folded = withThinkingDuration(
          parts,
          Math.round((thinkingLastDeltaAt || performance.now()) - thinkingStartedAt),
        )

        setParts(folded.parts)
        thinkingOpen = false

        if (folded.grown) {
          emit(folded.grown)
        }
      }

      for await (const event of stream) {
        // Every delta is text the model wrote; the clock spans the tokens, not the request
        if (event.type.endsWith('_delta')) {
          const at = performance.now()
          decodeStartedAt ||= at
          decodeEndedAt = at
        } else {
          // Everything that is not a delta carries text of its own, so the buffer goes out first
          flushDelta()
        }

        if (event.type === 'text_delta') {
          closeThinking()
          appendText(event.delta)
          continue
        }

        if (event.type === 'thinking_start') {
          const folded = withThinkingStart(parts)

          setParts(folded.parts)
          thinkingOpen = true
          thinkingStartedAt = performance.now()
          thinkingLastDeltaAt = 0

          if (folded.added) {
            emit(folded.added)
          }

          continue
        }

        if (event.type === 'thinking_delta') {
          if (thinkingOpen) {
            thinkingLastDeltaAt = performance.now()
            appendThinking(event.delta)
          }

          continue
        }

        if (event.type === 'thinking_end') {
          if (thinkingOpen) {
            const blocks = event.partial.content
            const block =
              blocks[event.contentIndex]?.type === 'thinking'
                ? blocks[event.contentIndex]
                : [...blocks].reverse().find((entry) => entry.type === 'thinking')
            const folded = withThinkingEnd(parts, {
              text: event.content,
              durationMs: Math.round(
                (thinkingLastDeltaAt || performance.now()) - thinkingStartedAt,
              ),
              ...(block?.type === 'thinking' && block.thinkingSignature
                ? { signature: block.thinkingSignature }
                : {}),
              ...(block?.type === 'thinking' && block.redacted ? { redacted: true } : {}),
            })

            setParts(folded.parts)

            if (folded.grown) {
              emit(folded.grown)
            }
          }

          thinkingOpen = false
          continue
        }

        if (event.type === 'toolcall_end') {
          closeThinking()

          const folded = withToolCall(parts, event.toolCall)

          setParts(folded.parts)
          calls.push(event.toolCall)

          if (folded.added) {
            emit(folded.added)
          }

          continue
        }

        if (event.type === 'done') {
          current = event.message
          continue
        }

        if (event.type === 'error') {
          current = event.error
        }
      }

      if (!current) {
        current = await stream.result()
      }

      // Counted before the retry check: a failed request was still billed for its prompt. One that
      // reported no prompt never reached the model, so it paid no fixed part either.
      if (current.usage.input + current.usage.cacheRead + current.usage.cacheWrite > 0) {
        requests += 1
      }

      totals.input += current.usage.input
      totals.cacheRead += current.usage.cacheRead
      totals.cacheWrite += current.usage.cacheWrite
      totals.output += current.usage.output

      // The turn is over as far as the model is concerned unless it asked for tools
      if (current.stopReason !== 'toolUse' || !calls.length || controller.signal.aborted) {
        // An overflow the local estimate missed: one summary and one retry. Tools already run keep
        // their results, so nothing executes twice.
        if (
          !overflowRetried &&
          !controller.signal.aborted &&
          (isContextOverflow(current, model.contextWindow) ||
            isRecoverableLength(current, model.maxTokens)) &&
          (await compact(estimate)).status === 'compacted'
        ) {
          overflowRetried = true
          dropPendingOutputImages()
          continue
        }

        appendOutputImages()
        final = current
        decodeMs = decodeSpan()
        break
      }

      appendOutputImages()
      final = current
      decodeMs = decodeSpan()
      messages.push(forModel(current))

      // A batch goes in whole or not at all: half a batch is not a valid transcript
      if (callsUsed + calls.length > maxCalls) {
        const canGo = await askBudget('calls', callsUsed, maxCalls)

        if (!canGo) {
          break
        }
      }

      callsUsed += calls.length

      /** One call cleared but not run: denials and approvals resolve here, in call order. */
      const planCall = async (call: ToolCall): Promise<PlannedCall> => {
        // A frozen conversation keeps a disabled tool declared; refusing it here is what applies it
        const tool = disabled.has(call.name) ? undefined : byName.get(call.name)

        if (!tool) {
          return {
            call,
            output: disabled.has(call.name)
              ? `The user disabled the "${call.name}" tool, so it cannot be used in this conversation.`
              : `Unknown tool: ${call.name}`,
            isError: true,
          }
        }

        try {
          // Read per call, so a mode change or a rule stored by the previous call applies at once
          const review = reviewToolCall({
            tool: call.name,
            args: call.arguments,
            roots,
            resolvePath: host.resolvePath,
          })

          if (review.action === 'deny') {
            return { call, tool, output: deniedOutput(call.name), isError: true }
          }

          if (review.action === 'ask') {
            const decision = await askApproval({
              sessionId: id,
              pause: {
                partId: call.id,
                tool: call.name,
                command: review.command,
                reason: review.reason,
                rememberable: review.scope !== null,
              },
              scope: review.scope,
              signal: controller.signal,
              notify: notifyPause,
            })

            if (decision === 'rejected') {
              return { call, tool, output: deniedOutput(call.name), isError: true }
            }
          }

          return { call, tool }
        } catch (error) {
          return { call, tool, output: messageOf(error), isError: true }
        }
      }

      const runCall = async (entry: PlannedCall) => {
        if (!entry.tool || entry.output !== undefined) {
          return
        }

        // A call queued behind the batch when the stop arrived is answered, not started
        if (controller.signal.aborted) {
          entry.output = '[aborted before the tool was started]'
          entry.isError = true

          return
        }

        // Only the call itself is timed; an approval wait is not the command's time
        const startedAt = performance.now()

        try {
          // Before the call, never after: the earlier content is what a rollback restores
          captureBefore(turn, entry.call.name, entry.call.arguments, host.resolvePath)

          const result = await entry.tool.execute(
            entry.call.id,
            entry.call.arguments,
            controller.signal,
          )

          entry.output = toolOutputOf(result)
          entry.images = cappedToolImages(toolImagesOf(result))
          entry.isError = result.isError === true
        } catch (error) {
          // A throwing tool still gets its time recorded, and its message is what the model reads
          entry.output = messageOf(error)
          entry.isError = true
        } finally {
          entry.durationMs = Math.round(performance.now() - startedAt)
        }
      }

      const planned: PlannedCall[] = []

      for (const call of calls) {
        planned.push(await planCall(call))
      }

      // A tool that asks the user runs after the batch: the session has one pause slot
      const ready = planned.filter((entry) => entry.tool && entry.output === undefined)
      const asks = (entry: PlannedCall) => entry.call.name === askUserName

      await runLimited(
        ready.filter((entry) => !asks(entry)),
        toolConcurrency,
        runCall,
      )

      for (const entry of ready.filter(asks)) {
        await runCall(entry)
      }

      // Results are recorded in call order, whatever order they finished in: a transcript only reads
      // back if every call is followed by its own result
      for (const entry of planned) {
        const output = entry.output ?? ''
        const images = (entry.images ?? []).map((image) => ({ id: randomUUID(), ...image }))
        const sources = entry.isError ? undefined : sourcesOf(entry.call.name, output)
        const folded = withToolOutput(parts, entry.call.id, {
          output,
          ...(entry.isError ? { isError: true } : {}),
          ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
          ...(sources ? { sources } : {}),
          ...(images.length ? { images } : {}),
        })

        setParts(folded.parts)

        if (folded.grown) {
          emit(folded.grown)
        }

        messages.push({
          role: 'toolResult',
          toolCallId: entry.call.id,
          toolName: entry.call.name,
          // The picture goes in as a block, which is the only shape a provider reads it from
          content: [
            { type: 'text', text: toolResultText(entry.call.name, output) },
            ...images.map((image) => ({
              type: 'image' as const,
              data: image.data,
              mimeType: image.mimeType,
            })),
          ],
          isError: entry.isError === true,
          timestamp: Date.now(),
          durationMs: entry.durationMs,
        })
      }

      // A load widened what is callable. The declaration is replayed as a part, not by widening
      // `tools`, so the cached prefix stays the same.
      if (declared.length) {
        const declarations = declared.splice(0).map((tool) => toToolDeclaration(tool))

        messages.push({
          role: 'system',
          content: '',
          toolsAdded: declarations,
          timestamp: Date.now(),
        })
        const folded = withNewPart(parts, (partId) => ({
          id: partId,
          type: 'tools',
          declarations,
        }))

        setParts(folded.parts)
      }

      round += 1
    }
  } catch (error) {
    // A failed request still keeps the pictures it returned before it failed
    appendOutputImages()
    detail = messageOf(error)
    logError('chat', 'the run threw', error)
  }

  // The last tokens may still be buffered; the state below carries the whole reply
  flushDelta()

  // Close tools that never returned, so the card stops spinning and the replay has a result
  const closed = withOpenToolsClosed(parts)

  setParts(closed.parts)

  for (const part of closed.closed) {
    emit(part)
  }

  const wasAborted = controller.signal.aborted || final?.stopReason === 'aborted'
  let error: string | undefined

  // A stopped run reports no error: the outcome records the stop
  if (!wasAborted) {
    if (final?.stopReason === 'error') {
      const reported = failureDetailOf(final.errorMessage ?? detail, controller.signal)
      logError('chat', 'the provider reported a failed request', reported)
      error = chatFailureOf(reported, provider.name)
    } else if (limitStop) {
      error = limitStop
    } else if (!final) {
      logError('chat', 'the run ended without a result', detail)
      error = chatFailureOf(detail, provider.name)
    }
  }

  // Adapters that emit no deltas still put their text in the final message. A continued reply already
  // has a text part, so its output is appended to that part rather than dropped as a duplicate; one
  // that ends in a tool block gets a part of its own instead.
  const content = text || (final ? textOf(final) : '')

  if (content && !text) {
    const folded = withTextDelta(parts, content)

    setParts(folded.parts)

    if (folded.grown) {
      emit(folded.grown)
    }
  }

  // A picture the run had to drop leaves a line behind: the reply would otherwise look complete
  if (droppedOutputImages) {
    logWarn('chat', `dropped ${droppedOutputImages} picture(s) over the per-reply budget`)

    const folded = withNewPart(parts, (partId) => ({
      id: partId,
      type: 'notice',
      code: 'imageOmitted',
      count: droppedOutputImages,
    }))

    setParts(folded.parts)
  }

  const usage = withEarlierTotals(
    withContextBreakdown(
      final ? { ...usageOf(final), totals: { ...totals } } : undefined,
      fixedPromptTokens,
      requests,
    ),
    run.resumeUsage,
  )
  const durationMs = final?.durationMs

  const outcome = wasAborted ? 'aborted' : error ? 'error' : 'done'

  try {
    // One transaction: the reply, the closed lease and the read mark land together
    finishRun({
      runId,
      parts,
      outcome,
      // Focus is not part of the test: a covered window is still showing the reply
      read: isBeingViewed(id),
      ...(error ? { error } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof durationMs === 'number' ? { durationMs } : {}),
      ...(typeof decodeMs === 'number' ? { decodeMs } : {}),
    })
    // The reply row carries the reason, so the state does not repeat it as a banner over the page
    error = undefined
  } catch (writeError) {
    // The run itself may have been fine: what failed is the write, and the answer exists only in
    // memory once this returns. Saying "request failed" would blame the provider for a full disk.
    logError('chat', 'failed to store the finished reply', writeError)
    error = new AppError('chat.replyNotSaved', undefined, {
      detail: redactSecrets(messageOf(writeError)),
    }).message
  }

  // Outside the transaction: a failed checkpoint must not fail the turn
  try {
    commitTurn(turn, checkpointWindow)
  } catch (checkpointError) {
    logError('chat', 'failed to store the checkpoint', checkpointError)
  }

  // The renderer renders what is stored, so the state is re-read rather than patched together
  settle(readChatSession(id) ?? session, run, error)

  // Chips are proposed after the reply is on screen, outside its transcript and tool budget
  if (outcome === 'done' && !error && content && opened) {
    const settings = readSettingsOr()
    const runtime = opened

    if (settings[settingsKeys.chat.followUpSuggestions] === true) {
      const answer = content
      const prompt =
        [...session.messages].reverse().find((message) => message.role === 'user')?.content ?? ''
      // Same rule as the sub-agent: a stored model wins while it resolves, else the conversation's
      const model = configuredModelOf({
        providers,
        models: runtime.models,
        fallback: runtime.model,
        stored: settings[settingsKeys.chat.suggestionModel],
      })
      const controller = new AbortController()

      suggesting.get(id)?.abort()
      suggesting.set(id, controller)

      void suggestReplies({
        prompt,
        answer,
        models: runtime.models,
        model,
        provider: providers.find((entry) => entry.id === model.provider) ?? provider,
        signal: controller.signal,
      }).then((items) => {
        if (suggesting.get(id) === controller) {
          suggesting.delete(id)
        }

        // The next turn took over, or the user stopped this reply before the proposal landed
        if (controller.signal.aborted || !items.length) {
          return
        }

        try {
          saveReplyParts(runId, [...parts, { id: 'suggestions', type: 'suggestions', items }])
        } catch (writeError) {
          logError('chat', 'failed to store the suggested replies', writeError)

          return
        }

        // A run that started meanwhile hides the chips anyway; its own end will carry them
        if (isBusy(id)) {
          return
        }

        const latest = readChatSession(id)

        if (latest) {
          const reply = run.replyId
            ? latest.messages.find((message) => message.id === run.replyId)
            : undefined

          if (reply) {
            // The chips are a part of the reply that just changed, so only that row travels
            emitMessages(id, [{ op: 'replace', message: messageRefOf(reply) }])
          }

          emitState(latest)
        }
      })
    }
  }
}

/**
 * Common tail of every turn: the prompt and the lease are already committed, and the run is already
 * claimed, so this only marks it in flight and lets the stream run.
 */
export const beginTurn = (
  session: ChatSession,
  runId: string,
  run: ChatRun,
  providers: ModelProvider[],
  provider: ModelProvider,
  /** `append` for a new prompt; `reset` when a cut left rows the renderer still holds. */
  transcript: 'append' | 'reset' = 'reset',
): ChatSessionState => {
  const replyId = replyMessageIdOf(runId)

  if (replyId) {
    run.replyId = replyId
  }

  runErrors.delete(session.id)
  // The user moved on; a proposal for the previous reply is no longer wanted
  suggesting.get(session.id)?.abort()

  if (transcript === 'reset') {
    emitMessagesReset(session)
  } else {
    const prompt = session.messages.at(-1)

    if (prompt?.role === 'user') {
      emitMessages(session.id, [{ op: 'append', message: messageRefOf(prompt) }])
    }
  }

  emitState(session)
  broadcastSessions()

  void executeRun(session, runId, run, providers, provider).catch((error) => {
    logError('chat', 'the run crashed outside its own guard', error)
    settle(session, run, chatFailureOf(messageOf(error), provider.name))
  })

  return stateOf(session)
}

/** Manual compaction: the automatic path, on a conversation the user asked to shrink. */
export const compactChatSession = async (
  session: ChatSession,
  providers: ModelProvider[],
  provider: ModelProvider,
): Promise<CompactionResult> => {
  const id = session.id
  const controller = claimCompaction(id)

  emitState(session)

  try {
    const { models, model } = openModel(session, providers, provider)

    // Declarations only: a summary request must never execute a tool
    const roots = workspaceOf(session)
    const toolset = declaredTools(roots, session.id, readSessionToolNames(session.id) ?? undefined)
    // Not stored: the following run builds the same text, and this one sends no prompt
    const prompt = readSessionSystemPrompt(session.id) ?? composePrompt(roots, toolset)
    const fixed: FixedTokens = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(toolset.tools),
    }

    return await compactContext({
      session,
      provider,
      models,
      model,
      systemPrompt: prompt,
      tools: toolset.tools,
      fixed,
      budget: contextBudgetOf(model.contextWindow, model.maxTokens),
      signal: controller.signal,
      // The same bytes the run sends, boundary included: the estimate has to describe them
      estimateBefore: estimateContextTokensFromAnchor(
        contextMessages(
          session,
          provider,
          Number.POSITIVE_INFINITY,
          readSessionPruneBefore(session.id),
        ),
        fixed,
      ),
      automatic: false,
    })
  } finally {
    releaseCompaction(id, controller)
    // Read back rather than patched: the point may have moved, or the write may have failed
    emitState(readChatSession(id) ?? session)
  }
}
