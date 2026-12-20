import type { Agent, AgentRow } from '../../shared/agents/profile.js'
import type {
  ChatAbortMode,
  ChatEvent,
  ChatFileChange,
  ChatHistory,
  ChatMessage,
  ChatMessageOp,
  ChatNestedCall,
  ChatPart,
  ChatRetryNotice,
  ChatRunState,
  ChatSession,
  ChatSessionMeta,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ChatUsage,
  ChatUsageRequest,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { HookEvent, HookNotice } from '../../shared/hooks/types.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { ProviderFailure } from '../../shared/providers/provider-failure.js'
import type { FixedTokens } from './chat-compaction.js'
import type { ToolHost, Toolset } from './tools/types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type {
  Api,
  AssistantMessage,
  Context,
  Message,
  Model,
  Models,
  ToolCall,
} from '@earendil-works/pi-ai'
import { contentText, isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { contextBudgetOf } from '../../shared/chat/chat-budget.js'
import {
  finishRun,
  listChatContainers,
  listChatSessions,
  readChatSession,
  renameChatSession,
  autoTitleChatSession,
  readSessionAgentTools,
  readSessionSystemPrompt,
  readSessionPromptStamp,
  readSessionTitleAuto,
  replyMessageIdOf,
  readSessionPruneBefore,
  readReplyTranscript,
  readSessionToolNames,
  savePromptTranscript,
  saveReplyParts,
  saveReplyTranscript,
  updateSessionAgentTools,
  updateSessionPruneBefore,
  updateSessionSystemPrompt,
  updateSessionTodos,
  updateSessionToolNames,
} from '../../shared/chat/chat-store.js'
import { titleFromPrompt } from '../../shared/chat/chat-title.js'
import {
  clampEffortLevel,
  historyEntryOf,
  isChatThinkingLevel,
  pageOfMessages,
  partRefOf,
  promptTokensOf,
} from '../../shared/chat/chat.js'
import { sourcesOf } from '../../shared/chat/tool-sources.js'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { emptyOutcome } from '../../shared/hooks/types.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  createModelRuntime,
  modelRetryOptions,
  preferredThinkingRequest,
  providerHeaderOverride,
  type ProviderKeyResolver,
} from '../../shared/providers/model-runtime.js'
import { providerFailureText } from '../../shared/providers/provider-failure.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readAdvisorTurns } from '../../shared/tools/advisor-context.js'
import { runAdvisor } from './advisor.js'
import { agentFor } from './agents.js'
import { withBackgroundReminder } from './background/reminder.js'
import { broadcastToWindows } from './broadcast.js'
import {
  askApproval,
  approvalPauseOf,
  reviewToolCall,
  saveHookPermissions,
} from './chat-approval.js'
import {
  compactContext,
  contextMessages,
  estimateContextTokensFromAnchor,
  modelReadsImages,
  type CompactionInput,
  type CompactionResult,
} from './chat-compaction.js'
import { createDeltaBuffer } from './chat-delta.js'
import { createCallGate } from './chat-gate.js'
import { instanceId } from './chat-instance.js'
import { askLimitContinue, limitPauseOf } from './chat-limits.js'
import { createNestedCalls } from './chat-nested.js'
import { createOutputImageCollector } from './chat-output-images.js'
import {
  type Folded,
  withNewPart,
  withNestedCall,
  withOpenToolsClosed,
  withPart,
  withTextDelta,
  withThinkingDelta,
  withThinkingDuration,
  withThinkingEnd,
  withToolCall,
  withToolOutput,
} from './chat-parts.js'
import { capToolOutput, keepToolTurns, pruneBoundaryOf, toolResultText } from './chat-prune.js'
import { askUser, questionnaireOf } from './chat-questions.js'
import { queuedPromptsOf } from './chat-queue.js'
import { suggestReplies } from './chat-suggestions.js'
import { isThinTitlePrompt, cleanTitle, suggestChatTitle } from './chat-title.js'
import { createLimiter, runLimited, toolConcurrency, type PlannedCall } from './chat-tools.js'
import {
  appendedTranscript,
  encodeTranscript,
  leadingReplyOf,
  loadedToolsOf,
  promptMessageOf,
  withContext,
  type TranscriptEntry,
} from './chat-transcript.js'
import { estimateToolsTokens, replyUsageOf, type PromptSizes } from './chat-usage.js'
import { captureBefore, checkpointWindow, commitTurn, openTurn } from './checkpoints.js'
import { credentialStore } from './credentials.js'
import { workspaceRootsOf } from './default-workspace.js'
import { dispatch, type DispatchContext } from './hooks/dispatch.js'
import { emitHookEvent } from './hooks/emit.js'
import { readHookEnv } from './hooks/env-file.js'
import { registerFrontmatterHooks } from './hooks/frontmatter.js'
import { takeHookReminders } from './hooks/reminders.js'
import { hasSessionStarted, markSessionStarted } from './hooks/session-hooks.js'
import { drawPicture } from './image-draw.js'
import { instructionFiles } from './instructions.js'
import { logError, logInfo, logWarn } from './log.js'
import { whenMcpReady } from './mcp/manager.js'
import { pauseKindOf } from './pause-registry.js'
import { lastProviderFailure, providerFetch, watchProviderAttempts } from './provider-fetch.js'
import { currentSettings } from './settings-store.js'
import { estimateSkillsTokens, skillsHint } from './skills.js'
import { runExplore, runWorker, configuredModelOf } from './subagent.js'
import {
  buildSystemPrompt,
  isPromptCurrent,
  promptStampOf,
  readCustomPrompt,
  readPromptBlocks,
  type PromptModel,
} from './system-prompt.js'
import { askUserName } from './tools/ask-user.js'
import { agentToolSnapshot, declaredTools, resolveTools, toolLimits } from './tools/index.js'
import { createPathResolver } from './tools/paths.js'
import { hostEnvironmentOf } from './workspace/environment.js'
import { workspacePathOptions } from './workspace/registry.js'

/**
 * In-memory run state: claims, streamed parts and revisions. The store keeps the durable half.
 */

/** The turn a continue sends; it asks for the next words without becoming a stored message. */
const continueInstruction =
  'Continue from exactly where the previous reply stopped. Do not repeat anything already written; begin with the next word or sentence.'

const isResultFor = (message: Message, callId: string) =>
  message.role === 'toolResult' && message.toolCallId === callId

/** Below this, a prompt is too short for caching to matter and too noisy to report a miss on. */
const cacheMissMinPromptTokens = 4096

/** A stored side-job thinking level; empty or stale values keep the job's own default. */
const sideEffortOf = (raw: unknown): ChatThinkingLevel | undefined =>
  isChatThinkingLevel(raw) ? raw : undefined

export type ChatRun = {
  controller: AbortController
  parts: ChatPart[]
  /** The reply row a reloading window reads pictures from. */
  replyId?: string
  flushDeltas?: () => void
  /** A summary paid by this run; the claim is still the run's. */
  compacting?: boolean
  continuing?: boolean
  /** What the reply cost before this run appended to it, so its totals stay the reply's own. */
  resumeUsage?: ChatUsage
  /** The endpoint's time for that earlier half, so the reply's rate keeps one denominator. */
  resumeResponseMs?: number
  /** The reply's duration before this run appended to it, so the total keeps growing. */
  resumeDurationMs?: number
  /** Epoch ms the turn began; the renderer's live clock counts from it. */
  startedAt?: number
  /** Monotonic start taken with `startedAt`, so both clocks describe one instant. */
  startedPerf?: number
  /** Set when the last request ended, before the checkpoint has finished writing. */
  durationMs?: number
  /** Context contributed by hooks; appended to the per-turn message, never to the cached prompt. */
  hookContext: string[]
  /** A stop asked for while a thought was open: it lands when that thought closes. */
  stopAfterThinking?: boolean
  thinkingOpen?: boolean
}

/** One slot per conversation: a run and a compaction cannot overlap. */
type Claim = { kind: 'run'; run: ChatRun } | { kind: 'compaction'; controller: AbortController }

const claims = new Map<string, Claim>()
const runErrors = new Map<string, string>()
const runRetries = new Map<string, ChatRetryNotice>()
const suggesting = new Map<string, AbortController>()
const titling = new Map<string, AbortController>()
const titleTried = new Set<string>()
const revisions = new Map<string, number>()

const lastHookCwd = new Map<string, string>()

const hookCtx = (
  sessionId: string,
  runId: string,
  signal: AbortSignal,
  roots: readonly NamedRoot[],
  cwd: string,
  effort?: string,
) => ({
  signal,
  sessionId,
  runId,
  cwd,
  roots: roots.map((root) => root.path),
  rootConnectionId: roots[0]?.connectionId,
  ...(effort ? { effort } : {}),
  onNotice: (notice: HookNotice) => broadcastToWindows(ipcChannels.hooks.notice, notice),
})

type CompactionRun =
  | { kind: 'blocked'; blocked: string; additionalContext: string[] }
  | { kind: 'done'; additionalContext: string[]; result: CompactionResult }

/**
 * PreCompact → compactContext → PostCompact, shared by the automatic and manual paths. A block is
 * returned rather than thrown: each caller decides whether that becomes a failed result or an error.
 */
const runCompaction = async (input: {
  trigger: 'auto' | 'manual'
  before: DispatchContext
  after: DispatchContext
  request: () => CompactionInput | Promise<CompactionInput>
}): Promise<CompactionRun> => {
  const pre = await dispatch(
    'PreCompact',
    { hook_event_name: 'PreCompact', trigger: input.trigger, custom_instructions: '' },
    input.before,
  )

  if (pre.blockReason) {
    return { kind: 'blocked', blocked: pre.blockReason, additionalContext: pre.additionalContext }
  }

  const result = await compactContext(await input.request())

  if (result.status === 'compacted') {
    emitHookEvent(
      'PostCompact',
      { hook_event_name: 'PostCompact', trigger: input.trigger },
      input.after,
    )
  }

  return { kind: 'done', additionalContext: pre.additionalContext, result }
}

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

export const activeSessionOf = (windowId: number) =>
  viewing.get(windowId) ?? suspended.get(windowId) ?? null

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

export const isBusy = (id: string) => claims.has(id)

/** Aborts the run or the manual compaction in flight; `false` means the conversation is idle. */
export const abortRun = (id: string, mode: ChatAbortMode = 'now') => {
  const claim = claims.get(id)

  if (!claim) {
    return false
  }

  if (claim.kind === 'run') {
    // A thought is already billed when it streams, and a block cut before `thinking_end` has no
    // signature, so the transcript can never carry it back. This stop waits for the block instead.
    if (mode === 'afterThinking' && claim.run.thinkingOpen) {
      claim.run.stopAfterThinking = true

      return true
    }

    claim.run.stopAfterThinking = false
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

  const run: ChatRun = { controller: new AbortController(), parts: [], hookContext: [] }

  claims.set(id, { kind: 'run', run })

  return run
}

const claimCompaction = (id: string): AbortController => {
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

const isClaimedBy = (id: string, run: ChatRun) => {
  const claim = claims.get(id)

  return claim?.kind === 'run' && claim.run === run
}

export const dropRun = (id: string) => {
  const claim = claims.get(id)

  if (claim?.kind === 'run') {
    claim.run.controller.abort()
  } else {
    claim?.controller.abort()
  }

  claims.delete(id)
  partFlushers.delete(id)
  revisions.delete(id)
  suggesting.get(id)?.abort()
  suggesting.delete(id)
  titling.get(id)?.abort()
  titling.delete(id)
  titleTried.delete(id)
  runErrors.delete(id)
  runRetries.delete(id)
}

const broadcast = (event: ChatEvent) => broadcastToWindows(ipcChannels.chat.event, event)

// `running` and `waiting` are live claims and pauses of this process, which exist before the run's
// lease row does; the store only holds what has landed in the database.
export const listSummaries = (): ChatSessionSummary[] =>
  listChatSessions().map((session) => ({
    ...session,
    running: runOf(session.id) !== undefined,
    waiting: pauseKindOf(session.id) ?? null,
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

const metaOf = (session: ChatSession): ChatSessionMeta => {
  const { messages: _messages, ...meta } = session

  return meta
}

const runStateOf = (sessionId: string): ChatRunState => {
  const run = runOf(sessionId)
  const claim = claims.get(sessionId)

  return {
    streaming: Boolean(run),
    compacting: run?.compacting === true || claim?.kind === 'compaction',
    queue: queuedPromptsOf(sessionId),
    replyId: run?.replyId,
    // Explicit, so a settled run drops the previous turn's clock instead of the renderer merging it
    // into the next one.
    startedAt: run?.startedAt,
    resumeDurationMs: run?.resumeDurationMs,
    durationMs: run?.durationMs,
    parts: (run?.parts ?? []).map(partRefOf),
    error: runErrors.get(sessionId),
    retrying: runRetries.get(sessionId),
    questionnaire: questionnaireOf(sessionId),
    pause: limitPauseOf(sessionId),
    approval: approvalPauseOf(sessionId),
  }
}

/** Any event carrying the full parts must go out after the chunk those parts already contain. */
const flushRunDeltas = (id: string) => {
  runOf(id)?.flushDeltas?.()
}

const historyOf = (session: ChatSession, hasEarlier: boolean): ChatHistory => ({
  hasEarlier,
  entries: session.messages.map(historyEntryOf),
})

const stateWith = (
  session: ChatSession,
  messages: ChatSession['messages'],
  history: ChatHistory,
): ChatSessionState => {
  flushRunDeltas(session.id)

  // Stored parts already hold image refs; only the live run's parts still carry bytes.
  return {
    session: { ...session, messages, history },
    revision: revisionOf(session.id),
    ...runStateOf(session.id),
  }
}

export const stateOf = (session: ChatSession): ChatSessionState => {
  const page = pageOfMessages(session.messages)

  return stateWith(session, page.messages, historyOf(session, page.hasEarlier))
}

/** The store already split the window and history; no message is parsed twice here. */
export const stateOfWindow = (session: ChatSession, history: ChatHistory): ChatSessionState =>
  stateWith(session, session.messages, history)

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

const emitRun = (session: ChatSession) => {
  flushRunDeltas(session.id)

  broadcast({
    type: 'run',
    sessionId: session.id,
    revision: bumpRevision(session.id),
    run: runStateOf(session.id),
  })
}

/** The queue is part of the run's transient state, so a queue change re-sends only that half. */
export const emitQueue = (id: string) => {
  const session = readChatSession(id)

  if (session) {
    emitRun(session)
  }
}

/** Set by chat-sessions; the queue and how a prompt starts belong to it. */
let drainQueueAfterRun: ((id: string) => void) | undefined

export const setQueueDrain = (drain: (id: string) => void) => {
  drainQueueAfterRun = drain
}

/** A queued prompt that could not start reads like a failed run; the next turn clears it. */
export const setRunError = (id: string, error: unknown) => {
  runErrors.set(id, messageOf(error))
}

export const emitMessages = (sessionId: string, ops: ChatMessageOp[]) => {
  flushRunDeltas(sessionId)

  broadcast({ type: 'messages', sessionId, revision: bumpRevision(sessionId), ops })
}

/** The transcript was cut or replaced whole; the renderer starts its copy from this list. */
export const emitMessagesReset = (session: ChatSession) => {
  const page = pageOfMessages(session.messages)

  emitMessages(session.id, [
    {
      op: 'reset',
      messages: page.messages.map(messageRefOf),
      history: historyOf(session, page.hasEarlier),
    },
  ])
}

export const emitState = (session: ChatSession) => {
  emitSession(session)
  emitRun(session)
}

/**
 * The forced write of each in-flight reply, so a quit keeps the text written since the last snapshot.
 * Empty at rest.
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

/** A run settles once: a failure after the fact must not re-emit its end or start the queue twice. */
const settledRuns = new WeakSet<ChatRun>()

const settle = (session: ChatSession, run: ChatRun, error: string | undefined) => {
  if (settledRuns.has(run)) {
    return
  }

  settledRuns.add(run)
  partFlushers.delete(session.id)
  // A settled run is not retrying: the count belongs to the request that just ended
  runRetries.delete(session.id)

  // If dropRun already removed this claim (session deleted), stay silent and leak no map entries.
  const active = isClaimedBy(session.id, run)

  flushRunDeltas(session.id)
  releaseRun(session.id, run)

  if (!active) {
    return
  }

  if (error) {
    runErrors.set(session.id, error)
  } else {
    runErrors.delete(session.id)
  }

  const reply = run.replyId
    ? session.messages.find((message) => message.id === run.replyId)
    : undefined

  if (reply) {
    emitMessages(session.id, [{ op: 'append', message: messageRefOf(reply) }])
  } else if (run.replyId) {
    emitMessages(session.id, [{ op: 'remove', id: run.replyId }])
  }

  emitState(session)
  broadcastSessions()
  drainQueueAfterRun?.(session.id)
}

/**
 * A continued turn answers the same prompt, so its summary replaces the earlier half: first status,
 * whole counts.
 */
const mergeChanges = (
  earlier: readonly ChatFileChange[],
  later: readonly ChatFileChange[],
): ChatFileChange[] => {
  const merged = new Map(earlier.map((file) => [file.path, { ...file }]))

  for (const file of later) {
    const before = merged.get(file.path)

    if (!before) {
      merged.set(file.path, { ...file })

      continue
    }

    merged.set(file.path, {
      path: file.path,
      status: before.status === 'created' ? before.status : file.status,
      ...(before.added === undefined || file.added === undefined
        ? {}
        : {
            added: before.added + file.added,
            removed: (before.removed ?? 0) + (file.removed ?? 0),
          }),
    })
  }

  return [...merged.values()]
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

/**
 * On screen: the reason dies inside the SDK, except where the request was made — the fetch wrapper
 * kept the status, the body's own sentence and the address under the run's own abort signal.
 */
const failureOf = (message: string | undefined, signal: AbortSignal): ProviderFailure => {
  const captured = lastProviderFailure(signal)
  const text = message?.trim()

  return {
    ...(captured?.url ? { url: captured.url } : {}),
    ...(captured?.status !== undefined ? { status: captured.status } : {}),
    ...(captured?.statusText ? { statusText: captured.statusText } : {}),
    ...(captured?.detail ? { detail: captured.detail } : {}),
    ...(text ? { message: text } : {}),
  }
}

// A crash costs at most one flush window of the reply. Writing on every token would commit thousands
// of times per answer; writing less often would lose more than a sentence.

/** Null for the built-in behaviour and for a file deleted since, which keeps a plain prompt as it was. */
const agentOf = (session: ChatSession, roots: readonly NamedRoot[]): Promise<AgentRow | null> =>
  agentFor(roots, session.agentId)

/** Its runtime resolves the key from the credential store; sending and compacting both need the pair. */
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

const promptModelOf = (model: Model<Api>, provider: ModelProvider): PromptModel => ({
  name: model.name,
  id: model.id,
  provider: provider.name,
})

/** Everything the prompt is composed from, read fresh: a conversation frozen before this ran keeps its own. */
const composePrompt = async (
  roots: readonly NamedRoot[],
  toolset: Toolset,
  agent: Agent | null,
  model: PromptModel,
  sessionId?: string,
  blocks = readPromptBlocks(),
) =>
  buildSystemPrompt({
    blocks,
    roots,
    instructions: await instructionFiles(roots, agent, sessionId),
    skills: await skillsHint(roots, agent),
    toolset,
    model,
    customPrompt: readCustomPrompt(),
    agent: agent
      ? {
          name: agent.name,
          prompt: agent.prompt,
          instructionScope: agent.profile.instructionScope,
        }
      : null,
  })

/**
 * The prompt a conversation keeps: built on its first run and stored with it, then replayed byte for
 * byte. Providers cache a request prefix, so rebuilding per turn — because an instruction file was
 * edited, say — throws that cache away and re-bills the whole conversation. An edit reaches the next
 * new conversation; `chat:refreshContext` is how a user asks for it in the open one.
 */
const promptFor = async (
  session: ChatSession,
  roots: readonly NamedRoot[],
  toolset: Toolset,
  agent: Agent | null,
  model: PromptModel,
): Promise<string> => {
  // Read once and reused: the stamp catches an edited packaged block without bumping a version number
  const blocks = readPromptBlocks()
  const frozen = readSessionSystemPrompt(session.id)

  if (frozen !== null) {
    // The agent was deleted after this conversation started: a rebuild would silently drop the
    // instructions the chat was started with.
    if (session.agentId && agent === null) {
      return frozen
    }

    if (isPromptCurrent(readSessionPromptStamp(session.id), blocks)) {
      return frozen
    }
  }

  const prompt = await composePrompt(roots, toolset, agent, model, session.id, blocks)

  try {
    // The stale path lands here too: the row is overwritten, so the next turn reads the new text
    updateSessionSystemPrompt(session.id, prompt, promptStampOf(blocks))
  } catch (error) {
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

const firstPromptOf = (session: ChatSession) =>
  session.messages.find((message) => message.role === 'user')?.content ?? ''

const titleRequestOf = (
  providers: ModelProvider[],
  models: Models,
  model: Model<Api>,
  provider: ModelProvider,
  stored: unknown,
) => {
  const titleModel = configuredModelOf({ providers, models, fallback: model, stored })
  // Headers belong to the provider that actually answers, which may be the title model's own
  const titleProvider = providers.find((entry) => entry.id === titleModel.provider) ?? provider

  return { titleModel, titleProvider }
}

const refreshSession = (id: string) => {
  const latest = readChatSession(id)

  if (latest) {
    emitSession(latest)
    broadcastSessions()
  }
}

/**
 * The first prompt already named the chat locally; ask the model once for a better one. A rename or a
 * hook title clears `titleAuto`, so the write only lands while the title is still ours.
 */
const maybeTitle = (
  session: ChatSession,
  providers: ModelProvider[],
  models: Models,
  model: Model<Api>,
  provider: ModelProvider,
  options: { delayMs?: number; reply?: string } = {},
) => {
  const prompt = firstPromptOf(session)
  const settings = currentSettings()

  if (
    !session.titleAuto ||
    (!prompt.trim() && !options.reply) ||
    titling.has(session.id) ||
    titleTried.has(session.id) ||
    // The schema default is on; only an explicit off is stored
    settings[settingsKeys.tools.autoTitles] === false ||
    readSessionTitleAuto(session.id) !== true
  ) {
    return
  }

  const { titleModel, titleProvider } = titleRequestOf(
    providers,
    models,
    model,
    provider,
    settings[settingsKeys.tools.titleModel],
  )
  const controller = new AbortController()

  titling.set(session.id, controller)
  titleTried.add(session.id)

  const delay = options.delayMs ?? 0

  void (async () => {
    if (delay > 0) {
      try {
        await sleep(delay, undefined, { signal: controller.signal })
      } catch {
        return
      }

      // A rename or an off switch during the delay leaves nothing to title
      if (
        controller.signal.aborted ||
        readSessionTitleAuto(session.id) !== true ||
        currentSettings()[settingsKeys.tools.autoTitles] === false
      ) {
        return
      }
    }

    return suggestChatTitle({
      prompt,
      ...(options.reply ? { reply: options.reply } : {}),
      models,
      model: titleModel,
      provider: titleProvider,
      signal: controller.signal,
    })
  })()
    .then((title) => {
      if (titling.get(session.id) === controller) {
        titling.delete(session.id)
      }

      if (controller.signal.aborted || !title) {
        return
      }

      if (!autoTitleChatSession(session.id, title)) {
        return
      }

      refreshSession(session.id)
    })
    .catch((error) => {
      logError('chat', 'failed to store the generated title', error)
    })
}

/** Manual retitle: replaces the title even after a rename, and any automatic request still in flight. */
export const regenerateChatTitle = async (
  session: ChatSession,
  providers: ModelProvider[],
  provider: ModelProvider,
): Promise<void> => {
  const prompt = firstPromptOf(session)
  const reply = session.messages.find((message) => message.role === 'assistant')?.content ?? ''

  if (!prompt.trim() && !reply.trim()) {
    throw new AppError('chat.titleFailed')
  }

  titling.get(session.id)?.abort()
  titling.delete(session.id)
  titleTried.add(session.id)

  // The header keeps a readable name while the model works; the response replaces it
  const provisional = cleanTitle(titleFromPrompt(prompt)) || cleanTitle(titleFromPrompt(reply))

  if (provisional) {
    const renamed = renameChatSession(session.id, provisional)
    emitSession(renamed)
    broadcastSessions()
  }

  const controller = new AbortController()

  titling.set(session.id, controller)

  try {
    const { models, model } = openModel(session, providers, provider)
    const { titleModel, titleProvider } = titleRequestOf(
      providers,
      models,
      model,
      provider,
      currentSettings()[settingsKeys.tools.titleModel],
    )
    // Only a prompt too short to name its task needs the first reply in the input
    const titleReply = isThinTitlePrompt(prompt) ? reply : ''
    const title = await suggestChatTitle({
      prompt,
      ...(titleReply ? { reply: titleReply } : {}),
      models,
      model: titleModel,
      provider: titleProvider,
      signal: controller.signal,
    })

    // A newer retitle replaced this one; its own result is the one to keep
    if (controller.signal.aborted) {
      return
    }

    if (!title) {
      throw new AppError('chat.titleFailed')
    }

    renameChatSession(session.id, title)
    refreshSession(session.id)
  } finally {
    if (titling.get(session.id) === controller) {
      titling.delete(session.id)
    }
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
  // Last request whose provider reported a prompt; an aborted follow-up arrives with zero usage
  let measuredFinal: AssistantMessage | undefined
  // The endpoint's time for every request, summed over this turn and over an earlier half it continues
  let responseMs = run.resumeResponseMs ?? 0
  /** Seeded in `beginTurn` with the window's epoch clock; monotonic, since system time can move. */
  const turnStartedAt = run.startedPerf ?? performance.now()
  // Everything the turn took, tools and pauses between requests included
  let durationMs = 0
  // The wait before the run's first request said anything, whatever block it began with
  let ttftMs: number | undefined
  // Totals of every request this turn made; `final` carries only the last one
  const totals: {
    input: number
    cacheRead: number
    cacheWrite: number
    output: number
    imageOutput?: number
    requests: ChatUsageRequest[]
  } = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: [] }
  let requests = 0
  let stopBlocks = 0
  let deferredStopReason: string | undefined
  let fixedPromptTokens: PromptSizes | undefined
  let detail: string | undefined
  let limitStop: string | undefined
  let text = ''
  let opened: ReturnType<typeof openModel> | undefined
  // Shared with the state the renderer reads, so both describe the same run. Folds replace the list,
  // which is why every one of them writes back through `setParts`.
  let parts = run.parts
  /**
   * The conversation read back from its rows, plus what the run sent since. Declared here because
   * `record` appends to it.
   */
  let messages: Message[] = []

  const roots = workspaceRootsOf(session.containerId)
  const cwd = roots[0].path

  const setParts = (next: ChatPart[]) => {
    parts = next
    run.parts = next
  }

  const deltas = createDeltaBuffer((partId, delta) => {
    if (!isClaimedBy(id, run)) {
      return
    }

    broadcast({ type: 'delta', sessionId: id, partId, delta, revision: bumpRevision(id) })
  })
  const flushDelta = deltas.flush

  run.flushDeltas = flushDelta

  const partsSnapshotIntervalMs = 1000
  let lastPartsSnapshot = 0

  const snapshotParts = (force = false) => {
    if (!isClaimedBy(id, run)) {
      return
    }

    const now = Date.now()

    if (!force && now - lastPartsSnapshot < partsSnapshotIntervalMs) {
      return
    }

    lastPartsSnapshot = now

    try {
      saveReplyParts(runId, parts)
    } catch (error) {
      logError('chat', 'failed to snapshot the reply', error)
    }
  }

  partFlushers.set(id, () => snapshotParts(true))

  const hasImagePayload = (part: ChatPart) =>
    part.type === 'image' ||
    part.type === 'output-image' ||
    (part.type === 'tool' && Boolean(part.images?.length))

  const emit = (part: ChatPart) => {
    if (!isClaimedBy(id, run)) {
      return
    }

    flushDelta()

    // Persist image bytes before broadcasting the stripped ref so renderer image fetches hit SQLite.
    if (hasImagePayload(part)) {
      snapshotParts(true)
    }

    broadcast({
      type: 'part',
      sessionId: id,
      part: partRefOf(part),
      revision: bumpRevision(id),
    })

    if (!hasImagePayload(part)) {
      snapshotParts()
    }
  }

  /** Applies one fold and sends whichever part it changed, so a call site cannot forget the second half. */
  const commit = (folded: Folded) => {
    setParts(folded.parts)

    const changed = folded.grown ?? folded.added

    if (changed) {
      emit(changed)
    }

    return folded
  }

  const emitHookNotice = (notice: HookNotice) => {
    commit(
      withNewPart(parts, (partId) => ({
        id: partId,
        type: 'notice',
        code: 'hookMessage',
        message: notice.message,
        ...(notice.translation ? { translation: notice.translation } : {}),
      })),
    )
  }

  /**
   * A script's calls arrive in bursts: forty paths in one tick would each send the whole parent part.
   * Collecting to the end of the tick keeps that to one IPC message, without a timer that could fire
   * after the run settled.
   */
  const pendingNestedShows = new Map<string, ChatNestedCall[]>()
  let nestedShowsQueued = false

  const flushNestedShows = () => {
    nestedShowsQueued = false

    for (const [parentId, calls] of pendingNestedShows) {
      let next = parts
      let grown: ChatPart | undefined

      for (const call of calls) {
        const folded = withNestedCall(next, parentId, call)

        next = folded.parts
        grown = folded.grown ?? grown
      }

      setParts(next)

      // The last state of the parent carries every call it received in this burst
      if (grown) {
        emit(grown)
      }
    }

    pendingNestedShows.clear()
  }

  const showNestedCall = (parentId: string, call: ChatNestedCall) => {
    pendingNestedShows.set(parentId, [...(pendingNestedShows.get(parentId) ?? []), call])

    if (!nestedShowsQueued) {
      nestedShowsQueued = true
      queueMicrotask(flushNestedShows)
    }
  }

  const stopFromHook = (reason: string, event: HookEvent) => {
    if (controller.signal.aborted) {
      return
    }

    // A PreToolUse hook may stop the run, but it must not cancel the tool call itself.
    if (event === 'PreToolUse') {
      deferredStopReason ??= reason
      return
    }

    emitHookNotice({ kind: 'system', message: reason })
    controller.abort()
  }

  const runHookCtx = (signal: AbortSignal, hookRoots: readonly NamedRoot[], cwd: string) => ({
    ...hookCtx(id, runId, signal, hookRoots, cwd, session.effort),
    onNotice: emitHookNotice,
    onStop: stopFromHook,
  })

  /**
   * The messages this reply has sent, in order. They reach the row before the next request needs them,
   * so a later turn sends those bytes back instead of rebuilding them from the parts.
   */
  const sent: TranscriptEntry[] = []
  // A continue appends to the reply it continues: the rounds already on the row stay above this run's
  const earlierTranscript = readReplyTranscript(runId)

  const record = (message: Message, images?: readonly string[]) => {
    messages.push(message)
    sent.push(images?.length ? { message, images } : { message })
  }

  /** What the row now says it sent; written at every round boundary, and once more when the answer ends. */
  const storeSent = () => {
    try {
      saveReplyTranscript(runId, appendedTranscript(earlierTranscript, sent))
    } catch (error) {
      // A transcript that failed to land costs the next turn its cache, never this answer
      logError('chat', 'failed to store the transcript', error)
    }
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

    if (!folded.added && !folded.grown) {
      return false
    }

    setParts(folded.parts)

    if (folded.added) {
      emit(folded.added)

      return true
    }

    snapshotParts()
    deltas.push(folded.grown!.id, delta)

    return true
  }

  // A generated picture exists only in the raw chunk: pi's normalized stream has no block for it
  const outputImages = createOutputImageCollector({
    signal: controller.signal,
    fetch: providerFetch,
    onUnreadable: () => logWarn('chat', 'a provider named a picture link that could not be read'),
  })

  // A generated picture is a part of its own: it is not words, and the transcript cannot replay it
  const appendOutputImages = () =>
    outputImages.append((image) => {
      commit(
        withPart(parts, {
          id: randomUUID(),
          type: 'output-image',
          data: image.data,
          mimeType: image.mimeType,
        }),
      )
    })

  // An overflow replays the same prompt, so its pictures arrive again with the new stream
  const dropPendingOutputImages = outputImages.dropPending

  /** A thinking block goes back to the provider only when it carries a signature. */
  const keepThinking = (block: AssistantMessage['content'][number]) =>
    block.type === 'thinking' && Boolean(block.thinkingSignature)

  const forModel = (message: AssistantMessage): AssistantMessage =>
    message.content.some((block) => block.type === 'thinking' && !keepThinking(block))
      ? {
          ...message,
          content: message.content.filter(
            (block) => block.type !== 'thinking' || keepThinking(block),
          ),
        }
      : message

  try {
    // A stored level may no longer exist on the model; the request uses the curated list.
    const modelDefinition = provider.models.find((entry) => entry.id === session.model.modelId)
    const declaredLevels = modelDefinition?.thinkingLevels ?? []
    // `default` names the endpoint's preset, so it resolves to whatever that endpoint said it does:
    // a level the model declared, or `default` again when the listing named none.
    const effort = clampEffortLevel(
      session.effort === 'default'
        ? (modelDefinition?.defaultThinkingLevel ?? 'default')
        : session.effort,
      declaredLevels,
    )
    const runtime = openModel(session, providers, provider)
    const { models, model } = runtime

    const { model: requestModel, reasoning } = preferredThinkingRequest(model, effort)

    opened = runtime

    // A prompt that already names a task is titled now; a greeting waits for the reply to say what
    // the chat is actually about. The delay lets the answer's own request reach the provider first.
    if (!isThinTitlePrompt(firstPromptOf(session))) {
      maybeTitle(session, providers, models, model, provider, { delayMs: 1000 })
    }

    // Resolved before the tool host: the explore sub-agent and the advisor read the agent's own
    // instructions too, so a conversation does not change its rules when it delegates.
    const agent = await agentOf(session, roots)
    const profile = agent?.profile ?? null
    // Once per session per process: what it injects is read back from the transcript, so a per-turn
    // dispatch would only stack the same text again
    const resumed = session.messages.some((message) => message.role === 'assistant')
    const sessionStart = hasSessionStarted(id)
      ? emptyOutcome()
      : await dispatch(
          'SessionStart',
          { source: resumed ? 'resume' : 'startup', model: model.id },
          runHookCtx(controller.signal, roots, cwd),
        )

    markSessionStarted(id)

    if (sessionStart.additionalContext.length) {
      run.hookContext.push(sessionStart.additionalContext.join('\n\n'))
    }

    await registerFrontmatterHooks(id, roots)

    const previousCwd = lastHookCwd.get(id)

    if (previousCwd && previousCwd !== cwd) {
      emitHookEvent(
        'CwdChanged',
        { hook_event_name: 'CwdChanged', cwd, previous_cwd: previousCwd },
        hookCtx(id, runId, controller.signal, roots, cwd, session.effort),
      )
    }

    lastHookCwd.set(id, cwd)

    const notifyPause = () => {
      emitRun(session)
      broadcastSessions()
    }
    const addSideUsage = (sideRequests: readonly ChatUsageRequest[]) => {
      for (const request of sideRequests) {
        totals.input += request.input
        totals.cacheRead += request.cacheRead
        totals.cacheWrite += request.cacheWrite
        totals.output += request.output

        if (request.imageOutput !== undefined) {
          totals.imageOutput = (totals.imageOutput ?? 0) + request.imageOutput
        }

        totals.requests.push(request)
      }
    }

    const host: ToolHost = {
      cwd,
      sessionId: id,
      env: () => readHookEnv(id),
      resolvePath: createPathResolver(roots, workspacePathOptions()),
      roots,
      notify: () => emitState(session),
      ask: (questions) => askUser(session.id, questions, controller.signal, notifyPause),
      explore: async (prompt, signal) => {
        const settings = currentSettings()
        const subagentEffort = sideEffortOf(settings[settingsKeys.tools.subagentEffort])
        const result = await runExplore({
          prompt,
          roots,
          host,
          agent,
          models,
          limits: toolLimits(),
          model: configuredModelOf({
            providers,
            models,
            fallback: model,
            stored: settings[settingsKeys.tools.subagentModel],
          }),
          ...(subagentEffort ? { effort: subagentEffort } : {}),
          signal: signal ?? controller.signal,
          sessionId: id,
        })

        addSideUsage(result.requests)

        return { text: result.text, steps: result.steps }
      },
      work: async (prompt, signal, parentId) => {
        const settings = currentSettings()
        const subagentEffort = sideEffortOf(settings[settingsKeys.tools.subagentEffort])
        const result = await runWorker({
          prompt,
          roots,
          host,
          agent,
          models,
          limits: toolLimits(),
          model: configuredModelOf({
            providers,
            models,
            fallback: model,
            stored: settings[settingsKeys.tools.subagentModel],
          }),
          ...(subagentEffort ? { effort: subagentEffort } : {}),
          signal: signal ?? controller.signal,
          sessionId: id,
          parentId,
          callTool: (input) =>
            host.callTool?.(input) ??
            Promise.resolve({ output: 'Nested calls are unavailable.', isError: true }),
        })

        addSideUsage(result.requests)

        return { text: result.text, steps: result.steps, files: result.files }
      },
      // Read when the tool runs, not when the host is built: the run keeps appending to this list
      advise: (question, signal) => {
        const settings = currentSettings()
        const advisorModel = configuredModelOf({
          providers,
          models,
          fallback: model,
          stored: settings[settingsKeys.tools.advisorModel],
        })
        const advisorEffort = sideEffortOf(settings[settingsKeys.tools.advisorEffort])

        return runAdvisor({
          question,
          transcript: messages,
          turns: readAdvisorTurns(settings[settingsKeys.tools.advisorTurns]),
          roots,
          agent,
          models,
          model: advisorModel,
          ...(advisorEffort ? { effort: advisorEffort } : {}),
          // Without a configured level only the chat's own model inherits the session's effort;
          // a separate advisor model uses its own saved default or the endpoint preset.
          ...(advisorModel === model ? { sessionEffort: effort } : {}),
          sessionId: id,
          signal: signal ?? controller.signal,
        })
      },
      generateImage: async (prompt, options) => {
        const result = await drawPicture(prompt, {
          ...(options.images?.length ? { images: options.images } : {}),
          ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
          ...(options.size ? { size: options.size } : {}),
          signal: options.signal ?? controller.signal,
          models,
        })

        // Billed to this reply, but priced at the drawing model's own rates: the request named it
        if (result.request) {
          addSideUsage([result.request])
        }

        return result
      },
      // Read when the tool runs: `byName` grows with a `tool_search`, and `disabled` is that run's list.
      callable: () =>
        [...byName.values()]
          .filter((tool) => !disabled.has(tool.name))
          .map(({ name, description, parameters, outputSchema }) => ({
            name,
            description,
            parameters,
            outputSchema,
          })),
      callTool: (input) => nested.call(input),
      setTodos: async (todos) => {
        const before = session.todos ?? []
        const ctx = hookCtx(id, runId, controller.signal, roots, host.cwd, session.effort)
        const accepted: typeof todos = []

        for (const item of todos) {
          const previous = before.find((entry) => entry.label === item.label)
          // `task_content` is the hook payload's own field name, fixed by the hook contract.
          const taskInput = (event: 'TaskCreated' | 'TaskCompleted') => ({
            hook_event_name: event,
            task: item,
            task_content: item.label,
            task_status: item.status,
          })

          if (!previous) {
            const created = await dispatch('TaskCreated', taskInput('TaskCreated'), ctx)

            if (created.blockReason) {
              ctx.onNotice?.({
                kind: 'system',
                message: `Task creation blocked: ${created.blockReason}`,
                translation: {
                  key: 'chat.hookNotice.taskCreatedBlocked',
                  params: { reason: created.blockReason },
                },
              })
              continue
            }
          }

          const next = { ...item }

          if (next.status === 'completed' && previous?.status !== 'completed') {
            const completed = await dispatch('TaskCompleted', taskInput('TaskCompleted'), ctx)

            if (completed.blockReason) {
              ctx.onNotice?.({
                kind: 'system',
                message: `Task completion blocked: ${completed.blockReason}`,
                translation: {
                  key: 'chat.hookNotice.taskCompletedBlocked',
                  params: { reason: completed.blockReason },
                },
              })
              next.status = previous?.status ?? 'pending'
            }
          }

          accepted.push(next)
        }

        // The run's own object is what `emitState` renders, and the write is what survives a restart
        session.todos = accepted

        try {
          updateSessionTodos(session.id, accepted)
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
    // What an agent conversation froze on its first turn; null on a plain conversation.
    let agentTools = readSessionAgentTools(session.id)

    // Let starting servers appear before the list freezes; a later one must not pass the agent's list.
    if (!toolNames && !controller.signal.aborted) {
      await Promise.race([whenMcpReady(), whenAborted(controller.signal)])
    }

    if (!agentTools && profile) {
      agentTools = agentToolSnapshot(profile)
    }

    const promptMessage = [...session.messages].reverse().find((message) => message.role === 'user')
    const images = modelReadsImages(provider, model.id)
    const reminders = takeHookReminders(id)

    if (reminders.length) {
      run.hookContext.push(...reminders)
    }

    // The date and model live in the frozen system prompt: they are the same for this conversation's
    // whole life, and a message would be cut by compaction.
    const contextText = run.hookContext.join('\n\n')

    // The prompt's turn is written before anything is read: whatever this run sends, the row says it
    // sent. A regenerate reuses the row and may run on another model, so it is written again rather
    // than patched. A continue leaves it alone: rewriting bytes the provider cached costs the prefix.
    if (promptMessage && !run.continuing) {
      const leading = leadingReplyOf(session, promptMessage)

      try {
        savePromptTranscript(
          promptMessage.id,
          encodeTranscript([
            promptMessageOf(promptMessage, {
              images,
              context: contextText,
              ...(leading ? { leading } : {}),
            }),
          ]),
        )
      } catch (error) {
        // The run reads the row: a prompt that could not store its turn sends no words at all, so this
        // is the one write whose failure has to be visible
        logError('chat', 'failed to store the prompt transcript', error)
      }
    }

    // The stored boundary, not one worked out from the history: recomputing it per turn would end the
    // provider's cached prefix every time.
    let pruneBeforeSeq = readSessionPruneBefore(id)

    /** The bytes this conversation's next request carries, boundary included. */
    const replayOf = (live: ChatSession) =>
      contextMessages(live, provider, Number.POSITIVE_INFINITY, pruneBeforeSeq)

    messages = replayOf(session)

    // Resolved once; only an explicit load changes it during the turn. Loads from earlier turns come
    // from the replayed transcript, so a rollback that drops one makes it searchable again.
    const toolset = resolveTools(host, {
      ...(toolNames ? { frozen: toolNames } : {}),
      ...(agentTools ? { modes: agentTools.modes, allow: agentTools.allow } : {}),
      loaded: loadedToolsOf(messages),
      onLoaded: (loaded) => {
        for (const tool of loaded) {
          byName.set(tool.name, tool)
        }

        // Not added to `tools`: the declaration reaches the model through the transcript instead
        declared.push(...loaded)
      },
    })
    const { tools, disabled } = toolset

    /**
     * The one gate of this run: the batch and a script's calls share it, which keeps the conversation
     * on a single pause.
     */
    const gate = createCallGate({
      sessionId: id,
      roots,
      cwd: host.cwd,
      resolvePath: host.resolvePath,
      lookup: (name) => byName.get(name),
      isDisabled: (name) => disabled.has(name),
      hookCtx: (signal) => runHookCtx(signal, roots, host.cwd),
      notifyPause,
      dispatch,
      review: reviewToolCall,
      askApproval,
      savePermissions: saveHookPermissions,
      captureBefore: (tool, args) => captureBefore(turn, tool, args, host.resolvePath),
    })

    // Only the first run stores the list; later runs replay it so the cached prefix stays valid
    if (!toolNames && !controller.signal.aborted) {
      toolNames = toolset.names
      storeToolNames(session.id, toolNames)

      // The modes and allowlist freeze beside the names, so a later edit cannot change a cached prefix.
      if (agentTools && profile) {
        try {
          updateSessionAgentTools(session.id, agentTools)
        } catch (error) {
          // A snapshot that could not be stored costs one turn's frozen set, never the answer
          logError('chat', 'failed to store the agent tool set', error)
        }
      }
    }

    // A tool loaded on an earlier turn is executable again, even though it is not declared here
    for (const [name, tool] of toolset.available) {
      byName.set(name, tool)
    }

    const prompt = await promptFor(session, roots, toolset, agent, promptModelOf(model, provider))
    const fixed: FixedTokens = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(tools),
    }
    fixedPromptTokens = { ...fixed, skills: await estimateSkillsTokens(roots, agent) }

    const budget = contextBudgetOf(model.contextWindow, model.maxTokens)

    // A continue has no prompt row of its own: the turn it sends rides on the reply it continues, so it
    // is recorded there and read back like every other message
    if (run.continuing && !controller.signal.aborted) {
      record({
        role: 'user',
        content: withContext(continueInstruction, contextText),
        timestamp: Date.now(),
      })
      storeSent()
    }

    let estimate = estimateContextTokensFromAnchor(messages, fixed)

    /** A fresh compaction rewrites the prefix on purpose, so the request after it is expected cold. */
    let compactionFresh = false
    /** One line per reply is enough: a prefix that moved stays moved for the rounds after it. */
    let cacheMissReported = false

    /** Compaction changes which messages the next request sends, so the run engine owns it. */
    const compact = async (estimateBefore: number) => {
      // The run still holds the slot; this flag is what the window reads
      run.compacting = true
      emitState(session)

      try {
        const outcome = await runCompaction({
          trigger: 'auto',
          before: runHookCtx(controller.signal, roots, host.cwd),
          after: runHookCtx(controller.signal, roots, cwd),
          request: () => ({
            session,
            provider,
            models,
            model,
            systemPrompt: prompt,
            tools,
            fixed,
            budget,
            signal: controller.signal,
            pruneBefore: pruneBeforeSeq,
            estimateBefore,
            automatic: true,
          }),
        })

        if (outcome.kind === 'blocked') {
          return { status: 'failed', reason: 'aborted', detail: outcome.blocked }
        }

        if (outcome.additionalContext.length) {
          run.hookContext.push(outcome.additionalContext.join('\n\n'))
        }

        const result = outcome.result

        if (result.status === 'compacted') {
          session.compaction = result.compaction
          compactionFresh = true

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
     * Keeps the next request inside the window. The summary replaces the prefix wholesale, so it goes
     * first; pruning only costs bytes, so only the summary's cooldown holds anything back.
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

      // The boundary moves only when the turn it protects ages out of the kept window. Working it out
      // afresh each turn would rewrite the middle of the prompt and end everything cached after it.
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
      ...modelRetryOptions,
      onProviderStreamEvent: outputImages.collect,
      ...(reasoning ? { reasoning } : {}),
      ...providerHeaderOverride(provider.headers),
    }

    // A retry is silence: the SDK sends the request again without telling anyone, so the empty reply
    // would look like a model taking its time. The wrapper counts the tries; this puts the count where
    // the reply is.
    watchProviderAttempts(controller.signal, (retrying) => {
      if (retrying) {
        runRetries.set(session.id, retrying)
      } else {
        runRetries.delete(session.id)
      }

      emitRun(session)
    })

    // Read here rather than with the prompt: these are run guards, not part of what the model sees
    const limits = toolLimits()
    let limited = limits.limitsEnabled
    let maxRounds = limits.maxRounds
    let maxCalls = limits.maxCalls
    let callsUsed = 0
    let rounds = 0
    let extensions = 0
    let overflowRetried = false

    /**
     * A script's calls draw on the same budget. They cannot open the budget pause — that needs a second
     * pause while the script runs — so a call over the limit fails and the model is told to wrap up.
     */
    const nested = createNestedCalls({
      gate,
      runSignal: controller.signal,
      budget: {
        take: () => {
          if (limited && callsUsed >= maxCalls) {
            return false
          }

          callsUsed += 1

          return true
        },
        limit: () => maxCalls,
      },
      show: showNestedCall,
      limiter: createLimiter(toolConcurrency),
    })

    /**
     * Pauses the run on a spent budget. False means the run ends: the user stopped it, or every
     * extension is gone. Only the user can tell a long task from a loop, so both limits ask.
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

      if (decision === 'unlimited') {
        limited = false

        return true
      }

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

      // `text` spans the whole reply, but a Stop hook asks about the turn that just ended
      const roundStartAt = text.length

      if (limited && rounds > 0 && (rounds >= maxRounds || callsUsed >= maxCalls)) {
        const overCalls = callsUsed >= maxCalls
        const canGo = await askBudget(
          overCalls ? 'calls' : 'rounds',
          overCalls ? callsUsed : rounds,
          overCalls ? maxCalls : maxRounds,
        )

        if (!canGo) {
          break
        }
      }

      // The estimate is anchored on the last usage the provider reported, a round behind by now:
      // measure what this run appended, and make room before asking again
      if (rounds > 0) {
        estimate = estimateContextTokensFromAnchor(messages, fixed)

        await makeRoom()
      }

      // `makeRoom` can wait on a summary; a stop during it must not be followed by a request
      if (controller.signal.aborted) {
        break
      }

      const context: Context = {
        systemPrompt: prompt,
        messages: withBackgroundReminder(messages, id),
        tools,
      }
      const requestedAt = performance.now()
      const stream = models.streamSimple(requestModel, context, options)
      const calls: ToolCall[] = []
      let current: AssistantMessage | undefined
      let thinkingOpen = false
      let thinkingStartedAt = 0
      let thinkingLastDeltaAt = 0
      let roundFirstDeltaAt: number | undefined
      let roundLastDeltaAt: number | undefined
      let roundDeltaCount = 0
      let roundStreamedThinking = false

      // Some adapters emit `thinking_end` only at the end; the first non-thinking event closes it.
      const closeThinking = () => {
        if (!thinkingOpen) {
          return
        }

        const folded = withThinkingDuration(
          parts,
          Math.round((thinkingLastDeltaAt || performance.now()) - thinkingStartedAt),
        )

        thinkingOpen = false
        run.thinkingOpen = false
        commit(folded)
        stopAfterThinking()
      }

      /** The block is complete and signed by now, so the reply keeps it and only what follows is cut. */
      const stopAfterThinking = () => {
        if (!run.stopAfterThinking) {
          return
        }

        run.stopAfterThinking = false
        controller.abort()
      }

      for await (const event of stream) {
        // The model starts writing with one of these; only the run's first request answers how long
        // the user waited for the model to speak.
        if (
          ttftMs === undefined &&
          (event.type === 'text_start' ||
            event.type === 'thinking_start' ||
            event.type === 'toolcall_start')
        ) {
          ttftMs = Math.round(performance.now() - requestedAt)
        }

        if (
          (event.type === 'text_delta' ||
            event.type === 'thinking_delta' ||
            event.type === 'toolcall_delta') &&
          event.delta.length > 0
        ) {
          const now = performance.now()

          if (roundFirstDeltaAt === undefined) {
            roundFirstDeltaAt = now
          }

          roundLastDeltaAt = now
          roundDeltaCount += 1

          if (event.type === 'thinking_delta') {
            roundStreamedThinking = true
          }
        }

        // Everything that is not a delta carries text of its own, so the buffer goes out first
        if (!event.type.endsWith('_delta')) {
          flushDelta()
        }

        if (event.type === 'text_delta') {
          closeThinking()
          appendText(event.delta)
          continue
        }

        if (event.type === 'thinking_start') {
          thinkingOpen = true
          run.thinkingOpen = true
          thinkingStartedAt = performance.now()
          thinkingLastDeltaAt = 0

          continue
        }

        if (event.type === 'thinking_delta') {
          if (thinkingOpen && appendThinking(event.delta)) {
            thinkingLastDeltaAt = performance.now()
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
            commit(
              withThinkingEnd(parts, {
                text: event.content,
                durationMs: Math.round(
                  (thinkingLastDeltaAt || performance.now()) - thinkingStartedAt,
                ),
                ...(block?.type === 'thinking' && block.redacted ? { redacted: true } : {}),
              }),
            )
          }

          thinkingOpen = false
          run.thinkingOpen = false
          stopAfterThinking()
          continue
        }

        if (event.type === 'toolcall_end') {
          closeThinking()

          commit(
            withToolCall(
              parts,
              event.toolCall,
              event.toolCall.name === 'bash' ? hostEnvironmentOf(host) : undefined,
            ),
          )
          calls.push(event.toolCall)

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

      // A request that ended without closing its thought has no boundary left to wait for
      run.thinkingOpen = false
      stopAfterThinking()

      if (!current) {
        current = await stream.result()
      }

      // Counted before the retry check: a failed request was still billed for its prompt, while one
      // that reported no prompt never reached the model.
      const textOutput = Math.max(0, current.usage.output - (current.usage.imageOutput ?? 0))
      const unstreamedReasoning = roundStreamedThinking ? 0 : (current.usage.reasoning ?? 0)
      const decodeTokens = Math.max(0, textOutput - unstreamedReasoning)
      const decodeMs =
        roundFirstDeltaAt !== undefined && roundLastDeltaAt !== undefined
          ? Math.round(roundLastDeltaAt - roundFirstDeltaAt)
          : 0
      const hasDecode = roundDeltaCount >= 2 && decodeMs >= 10 && decodeTokens > 0

      if (promptTokensOf(current.usage) > 0) {
        measuredFinal = current
        requests += 1
        totals.requests.push({
          input: current.usage.input,
          cacheRead: current.usage.cacheRead,
          cacheWrite: current.usage.cacheWrite,
          output: current.usage.output,
          ...(current.usage.imageOutput !== undefined
            ? { imageOutput: current.usage.imageOutput }
            : {}),
          ...(hasDecode ? { decodeMs, decodeTokens } : {}),
          totalTokens: current.usage.totalTokens,
        })
      }

      totals.input += current.usage.input
      totals.cacheRead += current.usage.cacheRead
      totals.cacheWrite += current.usage.cacheWrite
      totals.output += current.usage.output

      // Rounds of one reply sit seconds apart: either the prefix was cached or something moved it,
      // which is the cheapest visible sign that a frozen prompt stopped being frozen.
      if (compactionFresh) {
        compactionFresh = false
      } else if (
        !cacheMissReported &&
        requests > 1 &&
        current.usage.cacheRead === 0 &&
        promptTokensOf(current.usage) >= cacheMissMinPromptTokens
      ) {
        cacheMissReported = true
        logWarn('chat', 'the prefix was not cached between rounds', {
          sessionId: id,
          provider: provider.id,
          model: model.id,
          prompt: promptTokensOf(current.usage),
          cacheWrite: current.usage.cacheWrite,
          requests,
        })
      }

      if (current.usage.imageOutput !== undefined) {
        totals.imageOutput = (totals.imageOutput ?? 0) + current.usage.imageOutput
      }
      // Counted here, not where the reply ends: a failed request that still wrote output keeps its
      // time, while a zero-output failure does not dilute the turn's fallback rate.
      if (current.usage.output > 0) {
        responseMs += Math.round(performance.now() - requestedAt)
      }

      // The turn is over as far as the model is concerned unless it asked for tools
      if (current.stopReason !== 'toolUse' || !calls.length || controller.signal.aborted) {
        // An overflow the local estimate missed: one summary and one retry; tools already run keep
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

        if (!controller.signal.aborted && stopBlocks < 3) {
          const stop = await dispatch(
            'Stop',
            {
              stop_hook_active: stopBlocks > 0,
              last_assistant_message: text.slice(roundStartAt),
            },
            runHookCtx(controller.signal, roots, host.cwd),
          )
          const feedback = [stop.blockReason, ...stop.additionalContext]
            .filter(Boolean)
            .join('\n\n')

          if (feedback && !stop.stop) {
            stopBlocks += 1
            record(forModel(current))
            record({
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `<system-reminder>${feedback.replace(/</g, '&lt;')}</system-reminder>`,
                },
              ],
              timestamp: Date.now(),
            })
            storeSent()
            continue
          }
        }

        await appendOutputImages()
        final = current
        break
      }

      await appendOutputImages()
      final = current
      record(forModel(current))

      // A batch goes in whole or not at all: half a batch is not a valid transcript
      if (limited && callsUsed + calls.length > maxCalls) {
        const canGo = await askBudget('calls', callsUsed, maxCalls)

        if (!canGo) {
          break
        }
      }

      callsUsed += calls.length

      const planned: PlannedCall[] = []

      for (const call of calls) {
        planned.push(await gate.clear(call, { signal: controller.signal }))
      }

      // A tool that asks the user runs after the batch: the session has one pause slot
      const ready = planned.filter((entry) => entry.tool && entry.output === undefined)
      const asks = (entry: PlannedCall) => entry.call.name === askUserName

      await runLimited(
        ready.filter((entry) => !asks(entry)),
        toolConcurrency,
        (entry) => gate.run(entry, { signal: controller.signal }),
      )

      for (const entry of ready.filter(asks)) {
        await gate.run(entry, { signal: controller.signal })
      }

      // Results are recorded in call order, whatever order they finished in: a transcript only reads
      // back if every call is followed by its result. A script's last transition may still be queued.
      flushNestedShows()

      for (const entry of planned) {
        const hookText = [entry.hookContext, nested.takeHookContext(entry.call.id)]
          .filter(Boolean)
          .join('\n\n')
        const toolOutput = capToolOutput(entry.output ?? '')
        const output = hookText
          ? `${toolOutput}\n\n<system-reminder>${hookText.replace(/</g, '&lt;')}</system-reminder>`
          : toolOutput
        const images = (entry.images ?? []).map((image) => ({ id: randomUUID(), ...image }))
        const sources = entry.isError ? undefined : sourcesOf(entry.call.name, output)

        commit(
          withToolOutput(parts, entry.call.id, {
            output,
            ...(entry.isError ? { isError: true } : {}),
            ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
            ...(sources ? { sources } : {}),
            ...(images.length ? { images } : {}),
          }),
        )

        record(
          {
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
          },
          // Every block of this result names the part that owns its bytes, in this order
          images.map((image) => image.id),
        )
      }

      if (deferredStopReason) {
        const reason = deferredStopReason
        deferredStopReason = undefined
        stopFromHook(reason, 'PostToolBatch')
      }

      const batch = await dispatch(
        'PostToolBatch',
        {
          tool_name: planned[0]?.call.name ?? '',
          tool_results: planned.map((entry) => ({
            tool_use_id: entry.call.id,
            tool_name: entry.call.name,
            output: entry.output ?? '',
            isError: entry.isError === true,
          })),
        },
        runHookCtx(controller.signal, roots, host.cwd),
      )

      if (batch.additionalContext.length) {
        run.hookContext.push(batch.additionalContext.join('\n\n'))
      }

      if (batch.blockReason) {
        stopFromHook(batch.blockReason, 'PostToolBatch')
      }

      // A load widened what is callable. The declaration is replayed as a part, not by widening
      // `tools`, so the cached prefix stays the same.
      if (declared.length) {
        const declarations = declared.splice(0).map((tool) => toToolDeclaration(tool))

        record({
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

      // The round is closed: what it sent is on the row before the request that needs it is built
      rounds += 1
      storeSent()
    }
  } catch (error) {
    // A failed request still keeps the pictures it returned before it failed
    await appendOutputImages()
    detail = messageOf(error)
    logError('chat', 'the run threw', error)
  }

  // The last request has ended; everything before it (tools, earlier requests, pauses) is the turn.
  // A continued reply keeps the time it already showed, so its clock and its total agree.
  durationMs =
    (run.resumeDurationMs ?? 0) + Math.max(0, Math.round(performance.now() - turnStartedAt))

  // The last tokens may still be buffered; the state below carries the whole reply
  flushDelta()

  // A script cut off by the stop may still have a call queued for the end of the tick
  flushNestedShows()

  const closed = withOpenToolsClosed(parts)

  setParts(closed.parts)

  for (const part of closed.closed) {
    emit(part)
  }

  // The model is done; the file checkpoint and the row write still run below, but the window stops
  // its clock here and holds the number the footer will show.
  run.durationMs = durationMs
  emitRun(session)

  // The answer itself was never put back on a request — the loop ends before it would be — but the row
  // has to carry it: the next turn reads the whole reply back from the row.
  if (final) {
    sent.push({ message: forModel(final) })
  }

  // A call the run never answered is stored with the placeholder its card shows: a request must never
  // end on a tool call that nothing follows.
  for (const part of closed.closed) {
    if (part.type !== 'tool' || sent.some((entry) => isResultFor(entry.message, part.id))) {
      continue
    }

    sent.push({
      message: {
        role: 'toolResult',
        toolCallId: part.id,
        toolName: part.name,
        content: [{ type: 'text', text: toolResultText(part.name, part.output ?? '') }],
        isError: part.isError === true,
        timestamp: Date.now(),
      },
    })
  }

  const wasAborted = controller.signal.aborted || final?.stopReason === 'aborted'
  let error: string | undefined

  // A stopped run reports no error: the outcome records the stop
  if (!wasAborted) {
    // The sentence does not say which provider or model produced it, and the log outlives the window
    const from = { provider: provider.id, model: session.model.modelId }

    if (final?.stopReason === 'error') {
      const failure = failureOf(final.errorMessage ?? detail, controller.signal)
      logError('chat', 'the provider reported a failed request', { ...from, detail: failure })
      error = providerFailureText(failure)
    } else if (limitStop) {
      error = limitStop
    } else if (!final) {
      const failure = failureOf(detail, controller.signal)
      logError('chat', 'the run ended without a result', { ...from, detail: failure })
      error = providerFailureText(failure)
    }
  }

  // Adapters that emit no deltas still put their text in the final message. A continued reply already
  // has a text part, so its output is appended there; one ending in a tool block gets its own part.
  const content = text || (final ? contentText(final.content) : '')

  if (content && !text) {
    commit(withTextDelta(parts, content))
  }

  // A picture the run had to drop leaves a line behind: the reply would otherwise look complete
  if (outputImages.dropped) {
    logWarn('chat', `dropped ${outputImages.dropped} picture(s) over the per-reply budget`)

    const folded = withNewPart(parts, (partId) => ({
      id: partId,
      type: 'notice',
      code: 'imageOmitted',
      count: outputImages.dropped,
    }))

    setParts(folded.parts)
  }

  for (const part of parts) {
    if (part.type !== 'text') {
      continue
    }

    try {
      await dispatch(
        'MessageDisplay',
        { hook_event_name: 'MessageDisplay', message: part.text, part_id: part.id },
        hookCtx(id, runId, controller.signal, roots, cwd, session.effort),
      )
    } catch (hookError) {
      logError('hooks', 'MessageDisplay hook dispatch failed', hookError)
    }
  }

  const usage = replyUsageOf({
    measured: measuredFinal,
    totals,
    fixed: fixedPromptTokens,
    requests,
    earlier: run.resumeUsage,
  })

  let outcome: 'aborted' | 'error' | 'done' = 'done'

  if (wasAborted) {
    outcome = 'aborted'
  } else if (error) {
    outcome = 'error'
  }

  if (outcome === 'error') {
    emitHookEvent(
      'StopFailure',
      { hook_event_name: 'StopFailure', error_type: 'request_error', message: error ?? '' },
      hookCtx(id, runId, controller.signal, roots, cwd, session.effort),
    )
  }

  try {
    // One transaction: the reply, the closed lease and the read mark land together
    finishRun({
      runId,
      owner: instanceId(),
      parts,
      transcript: appendedTranscript(earlierTranscript, sent),
      outcome,
      // Focus is not part of the test: a covered window is still showing the reply
      read: isBeingViewed(id),
      ...(error ? { error } : {}),
      ...(usage ? { usage } : {}),
      durationMs,
      ...(responseMs > 0 ? { responseMs } : {}),
      ...(typeof ttftMs === 'number' ? { ttftMs } : {}),
    })
    // The reply row carries the reason, so the state does not repeat it as a banner over the page
    error = undefined
  } catch (writeError) {
    // The run itself may have been fine: what failed is the write, and saying "request failed" would
    // blame the provider for a full disk.
    logError('chat', 'failed to store the finished reply', writeError)
    error = new AppError('chat.replyNotSaved', undefined, {
      detail: redactSecrets(messageOf(writeError)),
    }).message
  }

  // Outside the transaction: a failed checkpoint must not fail the turn
  let changed: ChatFileChange[] = []

  try {
    changed = await commitTurn(turn, checkpointWindow)
  } catch (checkpointError) {
    logError('chat', 'failed to store the checkpoint', checkpointError)
  }

  // The next reader should not reconstruct this from the tool calls. Stored like the follow-ups: a
  // part of the reply, written after it ended.
  if (changed.length > 0) {
    const earlier = parts.find((part) => part.type === 'changes')
    const files = mergeChanges(earlier?.type === 'changes' ? earlier.files : [], changed)

    setParts([
      ...parts.filter((part) => part.type !== 'changes'),
      {
        id: 'changes',
        type: 'changes',
        // A continued turn answers the same prompt, so it keeps the snapshot the first half used
        seq: earlier?.type === 'changes' ? earlier.seq : (turn?.seq ?? 0),
        files,
      },
    ])

    try {
      saveReplyParts(runId, parts)
    } catch (writeError) {
      logError('chat', 'failed to store the files this turn changed', writeError)
    }
  }

  // The renderer renders what is stored, so the state is re-read rather than patched together
  settle(readChatSession(id) ?? session, run, error)

  // Chips are proposed after the reply is on screen, outside its transcript and tool budget
  if (outcome === 'done' && !error && content && opened) {
    const settings = currentSettings()
    const runtime = opened

    if (isThinTitlePrompt(firstPromptOf(session))) {
      maybeTitle(session, providers, runtime.models, runtime.model, provider, { reply: content })
    }

    if (settings[settingsKeys.tools.followUpSuggestions] === true) {
      const answer = content
      const prompt =
        [...session.messages].reverse().find((message) => message.role === 'user')?.content ?? ''
      // Same rule as the sub-agent: a stored model wins while it resolves, else the conversation's
      const model = configuredModelOf({
        providers,
        models: runtime.models,
        fallback: runtime.model,
        stored: settings[settingsKeys.tools.suggestionModel],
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
        sessionId: id,
        signal: controller.signal,
      }).then((items) => {
        if (suggesting.get(id) === controller) {
          suggesting.delete(id)
        }

        if (controller.signal.aborted || !items.length || isBusy(id)) {
          return
        }

        const latestBefore = readChatSession(id)
        const currentReply = run.replyId
          ? latestBefore?.messages.find((message) => message.id === run.replyId)
          : undefined

        if (!latestBefore || !currentReply) {
          return
        }

        const baseParts = (currentReply.parts ?? parts).filter(
          (part) => part.type !== 'suggestions',
        )

        try {
          saveReplyParts(runId, [...baseParts, { id: 'suggestions', type: 'suggestions', items }])
        } catch (writeError) {
          logError('chat', 'failed to store the suggested replies', writeError)

          return
        }

        const latest = readChatSession(id)

        if (latest) {
          const reply = run.replyId
            ? latest.messages.find((message) => message.id === run.replyId)
            : undefined

          if (reply) {
            emitMessages(id, [{ op: 'replace', message: messageRefOf(reply) }])
          }

          emitState(latest)
        }
      })
    }
  }
}

/**
 * Common tail of every turn: the prompt and the lease are committed and the run is claimed, so this
 * only marks it in flight and lets the stream run.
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
  run.startedAt = Date.now()
  run.startedPerf = performance.now()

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
    const message = providerFailureText(failureOf(messageOf(error), run.controller.signal))

    try {
      finishRun({
        runId,
        owner: instanceId(),
        parts: run.parts,
        transcript: null,
        outcome: 'error',
        read: isBeingViewed(session.id),
        error: message,
      })
    } catch (finishError) {
      logError('chat', 'failed to close crashed run lease', finishError)
    }

    settle(readChatSession(session.id) ?? session, run, message)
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
    const roots = workspaceRootsOf(session.containerId)
    const ctx = {
      signal: controller.signal,
      sessionId: id,
      runId: '',
      cwd: roots[0].path,
      roots: roots.map((root) => root.path),
      rootConnectionId: roots[0]?.connectionId,
    }
    const outcome = await runCompaction({
      trigger: 'manual',
      before: ctx,
      after: { ...ctx, onNotice: (notice) => logInfo('hooks', notice.message) },
      request: async () => {
        const toolset = declaredTools(
          roots,
          readSessionToolNames(session.id) ?? undefined,
          readSessionAgentTools(session.id) ?? undefined,
        )
        // Not stored: the following run builds the same text, and this one sends no prompt
        const prompt =
          readSessionSystemPrompt(session.id) ??
          (await composePrompt(
            roots,
            toolset,
            await agentOf(session, roots),
            promptModelOf(model, provider),
            session.id,
          ))
        const fixed: FixedTokens = {
          systemPrompt: estimateTextTokens(prompt),
          tools: estimateToolsTokens(toolset.tools),
        }
        const pruneBefore = readSessionPruneBefore(session.id)

        return {
          session,
          provider,
          models,
          model,
          systemPrompt: prompt,
          tools: toolset.tools,
          fixed,
          budget: contextBudgetOf(model.contextWindow, model.maxTokens),
          signal: controller.signal,
          pruneBefore,
          // The same bytes the run sends, boundary included: the estimate has to describe them
          estimateBefore: estimateContextTokensFromAnchor(
            contextMessages(session, provider, Number.POSITIVE_INFINITY, pruneBefore),
            fixed,
          ),
          automatic: false,
        }
      },
    })

    if (outcome.kind === 'blocked') {
      throw new AppError('hooks.compactBlocked', { reason: outcome.blocked })
    }

    return outcome.result
  } finally {
    releaseCompaction(id, controller)
    // Read back rather than patched: the point may have moved, or the write may have failed
    emitState(readChatSession(id) ?? session)
  }
}
