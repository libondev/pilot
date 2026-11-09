import type {
  ChatEvent,
  ChatMessage,
  ChatMessageRef,
  ChatPart,
  ChatSession,
  ChatSessionState,
  ChatSessionSummary,
  ChatWaitingKind,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { FixedTokens } from './chat-compaction.js'
import type { ToolHost, Toolset } from './tools/types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { AssistantMessage, Context, ToolCall } from '@earendil-works/pi-ai'
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { randomUUID } from 'node:crypto'
import { contextBudgetOf } from '../../shared/chat/chat-budget.js'
import {
  finishRun,
  listChatContainers,
  listChatSessions,
  markSessionRead,
  readChatSession,
  readSessionSystemPrompt,
  readSessionPromptStamp,
  replyMessageIdOf,
  readSessionToolNames,
  saveReplyParts,
  setMessageContext,
  updateSessionSystemPrompt,
  updateSessionTodos,
  updateSessionToolNames,
} from '../../shared/chat/chat-store.js'
import { clampThinkingLevel, partRefOf } from '../../shared/chat/chat.js'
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
import { askLimitContinue, limitPauseOf } from './chat-limits.js'
import { pruneToolResults, toolResultText } from './chat-prune.js'
import { suggestReplies } from './chat-suggestions.js'
import { askUser, questionnaireOf } from './chat-questions.js'
import {
  deniedOutput,
  cappedToolImages,
  runLimited,
  toolConcurrency,
  toolImagesOf,
  toolOutputOf,
  toolPatchOf,
  type PlannedCall,
} from './chat-tools.js'
import {
  estimateSkillsTokens,
  estimateToolsTokens,
  usageOf,
  withContextBreakdown,
  type PromptSizes,
} from './chat-usage.js'
import { captureBefore, checkpointWindow, commitTurn, openTurn } from './checkpoints.js'
import { credentialStore } from './credentials.js'
import { defaultWorkspacePath } from './default-workspace.js'
import { instructionFiles } from './instructions.js'
import { logError } from './log.js'
import { whenMcpReady } from './mcp/manager.js'
import { textOf } from './message-text.js'
import { contextMessageOf } from './context-message.js'
import { lastNetworkFailure, providerFetch } from './provider-fetch.js'
import { skillsHint } from './skills.js'
import { runExplore, subagentModelOf } from './subagent.js'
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
 * The in-memory complement of what the store persists: which runs are in flight, how far their
 * replies have streamed and which conversation a window is watching. The run engine lives here too —
 * it is the only writer of this state — while the IPC surface stays in chat-sessions.ts.
 */

/** One turn in flight: what the state reads while it runs, and the controller that stops it. */
export type ChatRun = {
  controller: AbortController
  parts: ChatPart[]
  // The reply row: what a window that reloads mid-run reads a picture back from
  replyId?: string
}

const runs = new Map<string, ChatRun>()
const runErrors = new Map<string, string>()
// Follow-up proposals in flight, one per conversation: the next turn cancels the previous proposal
const suggesting = new Map<string, AbortController>()
// Compaction is memory state, like `runs`: it never reaches the database status column. The
// controller is what a deleted conversation aborts.
const compacting = new Map<string, AbortController>()
// Which conversation each window is showing, keyed by webContents id. Only needed to tell a reply the
// user watched from one they did not; a window that closed drops its entry.
const viewing = new Map<number, string>()

export const setActiveSession = (windowId: number, sessionId: string | null) => {
  if (sessionId) {
    viewing.set(windowId, sessionId)
  } else {
    viewing.delete(windowId)
  }
}

const isBeingViewed = (sessionId: string) => [...viewing.values()].includes(sessionId)

/** Anything that changes the conversation waits for both: sending and compacting exclude each other. */
export const isBusy = (id: string) => runs.has(id) || compacting.has(id)

/** Aborts the run or the manual compaction in flight; `false` means the conversation is idle. */
export const abortRun = (id: string) => {
  const run = runs.get(id)
  // An automatic compaction holds its run's controller, so this is the same abort twice
  const summary = compacting.get(id)

  if (!run && !summary) {
    return false
  }

  run?.controller.abort()
  summary?.abort()

  return true
}

/**
 * Claims the conversation for a turn before anything asynchronous happens, so a stop clicked while
 * the model is being resolved has a run to abort. `releaseRun` gives the claim back when the send
 * fails; `beginTurn` takes it over once the lease is on disk.
 */
export const reserveRun = (id: string) => {
  const run: ChatRun = { controller: new AbortController(), parts: [] }

  runs.set(id, run)

  return run
}

/** Gives back a claim whose turn never started. */
export const releaseRun = (id: string) => {
  runs.delete(id)
}

/**
 * Detaches a deleted conversation: the stream is stopped first, so a run that keeps writing into a
 * session that no longer exists would broadcast a state the sidebar can no longer place.
 */
export const dropRun = (id: string) => {
  runs.get(id)?.controller.abort()
  runs.delete(id)
  compacting.get(id)?.abort()
  compacting.delete(id)
  suggesting.get(id)?.abort()
  suggesting.delete(id)
  runErrors.delete(id)
  forgetLoadedTools(id)
}

const broadcast = (event: ChatEvent) => broadcastToWindows(ipcChannels.chat.event, event)

/** What the conversation's run is parked on, if anything; the pause itself stays in the window. */
const waitingKindOf = (sessionId: string): ChatWaitingKind | null => {
  if (approvalPauseOf(sessionId)) {
    return 'approval'
  }

  if (questionnaireOf(sessionId)) {
    return 'question'
  }

  return limitPauseOf(sessionId) ? 'limit' : null
}

// A run is a lease held in memory, so the list the sidebar reads has to be assembled here rather
// than in the store: a run left behind in another container must still show as busy.
export const listSummaries = (): ChatSessionSummary[] =>
  listChatSessions().map((session) => ({
    ...session,
    running: runs.has(session.id),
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
const messageRefOf = (message: ChatMessage): ChatMessageRef => ({
  ...message,
  ...(message.parts ? { parts: message.parts.map(partRefOf) } : {}),
})

export const stateOf = (session: ChatSession): ChatSessionState => {
  const run = runs.get(session.id)

  return {
    session: { ...session, messages: session.messages.map(messageRefOf) },
    streaming: Boolean(run),
    compacting: compacting.has(session.id),
    replyId: run?.replyId,
    parts: (run?.parts ?? []).map(partRefOf),
    error: runErrors.get(session.id),
    questionnaire: questionnaireOf(session.id),
    pause: limitPauseOf(session.id),
    approval: approvalPauseOf(session.id),
  }
}

export const emitState = (session: ChatSession) => {
  broadcast({ type: 'state', state: stateOf(session) })
}

// One place that ends a run: the transient state is dropped, the outcome is recorded and the
// renderer is told about both.
const settle = (session: ChatSession, error: string | undefined) => {
  if (error) {
    runErrors.set(session.id, error)
  } else {
    runErrors.delete(session.id)
  }

  runs.delete(session.id)

  // A reply that lands in a conversation some window has open is already read. Focus is not part of
  // the test: DevTools or another window can hold it while the conversation is still in plain sight.
  // Writing it here rather than waiting for the renderer keeps the sidebar from flashing the dot.
  if (isBeingViewed(session.id)) {
    try {
      markSessionRead(session.id)
    } catch (writeError) {
      logError('chat', 'failed to clear the unread mark', writeError)
    }
  }

  emitState(session)
  broadcastSessions()
}

const runFailure = (detail?: string) =>
  new AppError('chat.runFailed', {
    message: redactSecrets(detail?.trim() || 'Unknown provider error'),
  }).message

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
  // Totals of every request the reply makes; `final` carries only the last one
  const totals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  let requests = 0
  // The fixed part of the prompt, estimated once where the tools and the prompt text are built
  let fixedPromptTokens: PromptSizes | undefined
  let detail: string | undefined
  // Set when a budget stopped the run: the reply itself is intact, so this is the error it reports
  let limitStop: string | undefined
  let text = ''
  let partSeq = 0
  // Kept for the suggestion request that runs after the reply is stored
  let opened: ReturnType<typeof openModel> | undefined
  // Shared with the state the renderer polls, so a state event always describes the same run
  const parts = run.parts

  const deltas = createDeltaBuffer((partId, delta) =>
    broadcast({ type: 'delta', sessionId: id, partId, delta }),
  )
  const flushDelta = deltas.flush

  // The whole run as parts, replaced whole: the text alone cannot describe a tool step or a
  // thinking block, and this row is what a request rebuilt mid-turn reads — and the only place the
  // streamed text is kept. A structural change writes at once; growing text at most once a second,
  // which is the crash-recovery window.
  const partsSnapshotIntervalMs = 1000
  let lastPartsSnapshot = 0

  const snapshotParts = (structural = false) => {
    const now = Date.now()

    if (!structural && now - lastPartsSnapshot < partsSnapshotIntervalMs) {
      return
    }

    lastPartsSnapshot = now

    try {
      saveReplyParts(runId, parts)
    } catch (error) {
      // A failed snapshot must not kill an answer the user is already reading: the full parts are
      // written when the run finishes, and losing the snapshot only weakens crash recovery.
      logError('chat', 'failed to snapshot the reply', error)
    }
  }

  // The renderer replaces a part by id, so a part that grows or gets its result is sent again whole
  const emit = (part: ChatPart) => {
    flushDelta()
    broadcast({ type: 'part', sessionId: id, part: { ...part } })
    snapshotParts(true)
  }

  const appendText = (delta: string) => {
    text += delta

    let last = parts.at(-1)

    if (last?.type !== 'text') {
      last = { id: `p${partSeq++}`, type: 'text', text: '' }
      parts.push(last)
      emit(last)
    }

    last.text += delta
    snapshotParts()
    // Only the new chunk crosses IPC: sending the accumulated text would be quadratic in bytes
    deltas.push(last.id, delta)
  }

  const appendThinking = (delta: string, part: ChatPart) => {
    if (part.type !== 'thinking') {
      return
    }

    part.text += delta
    deltas.push(part.id, delta)
  }

  try {
    // A session can carry a level its model no longer offers; the request follows the curated list,
    // so the wire value stays what the effort slider is showing. `off` is only in that list when
    // the model itself declares it, so the others clamp it to their lowest stop.
    const declaredLevels =
      provider.models.find((entry) => entry.id === session.model.modelId)?.thinkingLevels ?? []
    const effort = clampThinkingLevel(session.effort, declaredLevels)
    const runtime = openModel(session, providers, provider)
    const { models, model } = runtime

    opened = runtime

    const roots = workspaceOf(session)
    const cwd = roots[0].path
    /**
     * Every pause opens and closes through this pair. `emitState` is the window showing the form or
     * the card; the list push is the sidebar, which has to say a conversation needs an answer even
     * while the user is looking at another one.
     */
    const notifyPause = () => {
      emitState(session)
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
          model: subagentModelOf({
            providers,
            models,
            fallback: model,
            stored: readSettings()[settingsKeys.tools.subagentModel],
          }),
          signal: controller.signal,
        }),
      setTodos: (todos) => {
        // The run's own object is what `emitState` renders, and the write is what survives a restart
        session.todos = todos

        try {
          updateSessionTodos(session.id, todos)
        } catch (writeError) {
          // A list the user can still see beats a failed tool call: the write only matters later
          logError('chat', 'failed to store the plan', writeError)
        }

        emitState(session)
      },
    }
    // Executable calls, which grows when the model loads a tool mid-turn
    const byName = new Map<string, AgentTool<any>>()
    // Declarations still owed to the model. They are appended after a batch's tool results, so no
    // provider ever sees a system message wedged between a call and its result.
    const declared: AgentTool<any>[] = []
    // The declarations this conversation started with; null until this run decides and stores them
    let toolNames = readSessionToolNames(session.id)

    // This run is about to freeze the list, so a server that is still starting would be missing from
    // it for the rest of the conversation. Bounded, and only while nothing is frozen yet. A run the
    // user already stopped has no list to freeze, so it does not wait for one.
    if (!toolNames && !controller.signal.aborted) {
      await whenMcpReady()
    }

    // The tool set is resolved once, so only an explicit load changes it during the turn
    const toolset = resolveTools(host, {
      sessionId: session.id,
      ...(toolNames ? { frozen: toolNames } : {}),
      onLoaded: (loaded) => {
        for (const tool of loaded) {
          byName.set(tool.name, tool)
        }

        // The declared list is deliberately not widened: it is part of the cached request prefix, and
        // the declaration reaches the model through the transcript instead (see the `tools` part)
        declared.push(...loaded)
      },
    })
    const { tools, disabled } = toolset

    // Only the first run stores the list: a missing MCP server or a removed module must not rewrite
    // the declarations the cached prefix was built on. A new conversation is what applies a change.
    // A stopped run stores nothing: the list it could see is not the one the conversation would use.
    if (!toolNames && !controller.signal.aborted) {
      toolNames = toolset.names
      storeToolNames(session.id, toolNames)
    }

    // What the run may execute is wider than what it declares: a tool loaded in an earlier turn is
    // declared by the stored transcript, and refusing to run it would make that declaration a lie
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

    // A regenerate reuses the prompt row; its previous context part must not be replayed as well
    if (promptMessage) {
      promptMessage.parts = promptMessage.parts?.filter((part) => part.type !== 'context')
    }

    let messages = contextMessages(session, provider)
    const contextText = contextMessageOf(new Date(), {
      name: model.name,
      id: model.id,
      provider: provider.name,
    })

    // Stored on the prompt, so a replay rebuilds the same bytes instead of re-announcing it
    if (promptMessage) {
      setMessageContext(session.id, promptMessage.id, contextText)
    }

    // The transcript ends with this turn's own prompt, and the reminder belongs to it: as a system
    // message it would be folded into the leading prompt by adapters without mid-conversation
    // support, moving every byte after it and ending the provider's cache on each turn
    const livePrompt = messages[messages.length - 1]

    if (livePrompt?.role === 'user') {
      livePrompt.content = withContext(livePrompt.content, contextText)
    }

    let estimate = estimateContextTokensFromAnchor(messages, fixed)

    /**
     * Compaction belongs to the run engine because it changes which messages the request sends. A
     * successful one is applied to the in-memory session, so the next request replays from the new
     * point without re-reading the row — and, for the automatic case, without touching the raw
     * messages the window is showing.
     */
    const compact = async (estimateBefore: number) => {
      // The same in-memory flag a manual compaction holds, so the window shows the state either way
      compacting.set(id, controller)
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

          // The reply row is written as it streams, so the conversation read back here already holds
          // every round of this run — nothing has to be spliced in, and no tool result is lost
          const live = readChatSession(session.id, { unfinished: true })

          if (live) {
            messages = contextMessages(live, provider)
          }

          estimate = estimateContextTokensFromAnchor(messages, fixed)
        }

        return result
      } finally {
        compacting.delete(id)
        emitState(session)
      }
    }

    /** Whatever the estimate was at the last attempt: a compaction is not retried until it is earned. */
    let lastCompactAt = 0

    /**
     * Keeps the next request inside the window. Pruning comes first because it is free — a placeholder
     * costs nothing and the model can call the tool again — and a summary is only asked for when that
     * was not enough. Called before the first request and again before every round of a tool loop,
     * which is where a run used to walk into the window between turns.
     */
    const makeRoom = async () => {
      if (budget.inputBudget <= 0 || estimate < budget.trigger) {
        return
      }

      // Pruning rewrites history in memory, so a run that pruned compacts in the same breath:
      // otherwise the next turn rebuilds the original bytes and the prefix changes twice
      const beforePrune = estimate
      const pruned = pruneToolResults(messages)

      if (pruned.saved > 0) {
        messages = pruned.messages
        estimate = Math.max(0, estimate - pruned.saved)
      }

      // A summary costs a model call of its own, so it repeats only once the history has grown back
      // past what the previous one was meant to free
      if (
        (pruned.saved > 0 || estimate >= budget.trigger) &&
        beforePrune - lastCompactAt >= budget.minReduction
      ) {
        lastCompactAt = beforePrune

        // The reply row is rebuilt from after this, so what this run has written has to be in it
        snapshotParts(true)

        await compact(beforePrune)
      }
    }

    await makeRoom()

    // Without a level the adapters never ask for thinking, even on a model that supports it;
    // the session id lets providers that support session-aware caching reuse the prompt
    const options = {
      signal: controller.signal,
      sessionId: session.id,
      // A failing request leaves only its own sentence in the error the stream reports; the fetch
      // wrapper is where the network-level reason is still on hand to be logged
      fetch: providerFetch,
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

      const context: Context = {
        systemPrompt: prompt,
        messages,
        tools,
      }
      const stream = models.streamSimple(model, context, options)
      const calls: ToolCall[] = []
      let current: AssistantMessage | undefined
      let thinking: ChatPart | undefined
      let thinkingStartedAt = 0
      let thinkingLastDeltaAt = 0

      // OpenAI-compatible adapters only emit `thinking_end` when the whole response ends, so the
      // clock stops at the last thinking delta and the first non-thinking event closes it instead.
      const closeThinking = () => {
        if (!thinking || thinking.type !== 'thinking' || thinking.durationMs !== undefined) {
          return
        }

        thinking.durationMs = Math.round(
          (thinkingLastDeltaAt || performance.now()) - thinkingStartedAt,
        )
        emit(thinking)
      }

      for await (const event of stream) {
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
          thinking = { id: `p${partSeq++}`, type: 'thinking', text: '' }
          thinkingStartedAt = performance.now()
          thinkingLastDeltaAt = 0
          parts.push(thinking)
          emit(thinking)
          continue
        }

        if (event.type === 'thinking_delta') {
          if (thinking) {
            thinkingLastDeltaAt = performance.now()
            appendThinking(event.delta, thinking)
          }

          continue
        }

        if (event.type === 'thinking_end') {
          if (thinking && thinking.type === 'thinking') {
            thinking.text = event.content
            const blocks = event.partial.content
            const block =
              blocks[event.contentIndex]?.type === 'thinking'
                ? blocks[event.contentIndex]
                : [...blocks].reverse().find((entry) => entry.type === 'thinking')

            if (block?.type === 'thinking') {
              if (block.thinkingSignature) {
                thinking.signature = block.thinkingSignature
              }

              if (block.redacted) {
                thinking.redacted = true
              }
            }

            closeThinking()
            emit(thinking)
          }

          thinking = undefined
          continue
        }

        if (event.type === 'toolcall_end') {
          closeThinking()
          const part: ChatPart = {
            id: event.toolCall.id,
            type: 'tool',
            name: event.toolCall.name,
            input: JSON.stringify(event.toolCall.arguments, null, 2),
          }

          parts.push(part)
          calls.push(event.toolCall)
          emit(part)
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
        // The provider can know about an overflow the local estimate missed. Resending is safe as
        // long as the request itself failed: the tools that already ran keep their results in the
        // tail this run holds, so nothing is executed twice and nothing the user read is taken back.
        // One retry per run is enough — a second failure means the summary could not make room.
        if (
          !overflowRetried &&
          !controller.signal.aborted &&
          (isContextOverflow(current, model.contextWindow) ||
            isRecoverableLength(current, model.maxTokens)) &&
          (await compact(estimate)).status === 'compacted'
        ) {
          overflowRetried = true
          continue
        }

        final = current
        break
      }

      final = current
      messages.push(forModel(current))

      // A call without its result is not a valid transcript, so a batch goes in whole or not at all:
      // one batch may carry several parallel calls that a per-call budget would have to cut in half
      if (callsUsed + calls.length > maxCalls) {
        const canGo = await askBudget('calls', callsUsed, maxCalls)

        if (!canGo) {
          break
        }
      }

      callsUsed += calls.length

      /**
       * One call, cleared but not run: a refusal, a denial or an approval resolves here, in call
       * order. Approvals stay serial on purpose — one card is answered at a time, and an "always"
       * answer has to be in force for the calls that follow it in the same batch.
       */
      const planCall = async (call: ToolCall): Promise<PlannedCall> => {
        // A frozen conversation keeps a tool the user has turned off declared, so the prefix holds;
        // refusing it here is what makes the switch mean something before a new conversation
        const tool = disabled.has(call.name) ? undefined : byName.get(call.name)

        if (!tool) {
          // A name we do not have at all is not a typo to retry, so say which case it is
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

        // A call still queued behind the batch when the stop arrived is answered, not executed: the
        // signal reaches the tool, but starting a process after the user stopped is not the point
        if (controller.signal.aborted) {
          entry.output = '[aborted before the tool was started]'
          entry.isError = true

          return
        }

        // Only the call itself is timed: an approval waits for the user, and counting that wait
        // reports a command nobody let run as one that took minutes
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
          entry.patch = toolPatchOf(result)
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

      // A tool that stops to ask the user cannot share the batch: the session has one pause slot, so
      // two questionnaires at once would overwrite each other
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
        const part = parts.find((piece) => piece.type === 'tool' && piece.id === entry.call.id)
        const output = entry.output ?? ''
        const images = (entry.images ?? []).map((image) => ({ id: randomUUID(), ...image }))

        if (part?.type === 'tool') {
          part.output = output
          part.isError = entry.isError
          part.durationMs = entry.durationMs

          if (images.length) {
            part.images = images
          }

          if (entry.patch) {
            part.patch = entry.patch
          }

          emit(part)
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

      // A load made tools callable during this batch. The declaration is delivered to the model as a
      // system message and kept as a part, so every later run replays the same bytes instead of
      // rebuilding a wider `tools` list and losing the prefix the provider had cached.
      if (declared.length) {
        const declarations = declared.splice(0).map((tool) => toToolDeclaration(tool))

        messages.push({
          role: 'system',
          content: '',
          toolsAdded: declarations,
          timestamp: Date.now(),
        })
        parts.push({ id: `p${partSeq++}`, type: 'tools', declarations })
      }

      round += 1
    }
  } catch (error) {
    detail = messageOf(error)
    logError('chat', 'the run threw', error)
  }

  // The last tokens of a run may still be in the buffer: the state broadcast below carries the whole
  // reply, and a delta landing after it would append text the renderer already has
  flushDelta()

  // A tool that was still running when the run died never gets its result. Closing it here keeps the
  // card from spinning forever, and gives the replay a call with an outcome to pair with — an
  // unanswered call would be dropped from the transcript entirely.
  for (const part of parts) {
    if (part.type === 'tool' && part.output === undefined) {
      part.output = '[aborted before the tool returned a result]'
      part.isError = true
      emit(part)
    }
  }

  const wasAborted = controller.signal.aborted || final?.stopReason === 'aborted'
  let error: string | undefined

  // A stopped run reports no error: the outcome records the stop, and the store marks the reply as
  // stopped instead of failed
  if (!wasAborted) {
    if (final?.stopReason === 'error') {
      // This sentence is all the app ever gets from a failed request; the reason behind it only
      // exists in the entry the fetch wrapper logged when the request or its stream broke
      const reported = failureDetailOf(final.errorMessage ?? detail, controller.signal)
      logError('chat', 'the provider reported a failed request', reported)
      error = runFailure(reported)
    } else if (limitStop) {
      error = limitStop
    } else if (!final) {
      logError('chat', 'the run ended without a result', detail)
      error = runFailure(detail)
    }
  }

  // Adapters that emit no deltas still put their text in the final message
  const content = text || (final ? textOf(final) : '')

  if (content && !parts.some((part) => part.type === 'text')) {
    parts.push({ id: `p${partSeq++}`, type: 'text', text: content })
  }

  const usage = withContextBreakdown(
    final ? { ...usageOf(final), totals: { ...totals } } : undefined,
    fixedPromptTokens,
    requests,
  )
  const durationMs = final?.durationMs

  const outcome = wasAborted ? 'aborted' : error ? 'error' : 'done'

  try {
    // One transaction: the reply, the closed lease and the session timestamp either all land or none
    // do, so recovery can never see a stored reply that still looks like it is in flight.
    finishRun({
      runId,
      parts,
      outcome,
      ...(error ? { error } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof durationMs === 'number' ? { durationMs } : {}),
    })
    // The reply row carries the reason, so the state does not repeat it as a banner over the page
    error = undefined
  } catch (writeError) {
    error = runFailure(messageOf(writeError))
  }

  // After the reply is closed, and outside its transaction: a failed checkpoint must not fail the
  // turn, and the files it describes are already on disk either way
  try {
    commitTurn(turn, checkpointWindow)
  } catch (checkpointError) {
    logError('chat', 'failed to store the checkpoint', checkpointError)
  }

  // The renderer is about to render whatever is stored, so the state is re-read rather than patched
  // together from the objects this function happens to hold.
  settle(readChatSession(id) ?? session, error)

  // Chips for the next turn, proposed after the reply is already on screen: a second short request
  // keeps them out of the transcript and out of the run's tool budget.
  if (outcome === 'done' && !error && content && opened) {
    const settings = readSettingsOr()
    const runtime = opened

    if (settings[settingsKeys.chat.followUpSuggestions] === true) {
      const answer = content
      const prompt =
        [...session.messages].reverse().find((message) => message.role === 'user')?.content ?? ''
      // Same rule as the sub-agent: a stored model wins while it resolves, else the conversation's
      const model = subagentModelOf({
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
): ChatSessionState => {
  const replyId = replyMessageIdOf(runId)

  if (replyId) {
    run.replyId = replyId
  }

  runErrors.delete(session.id)
  // The user moved on: a proposal still being written for the previous reply is no longer wanted
  suggesting.get(session.id)?.abort()
  emitState(session)
  // After the run is claimed: the list's `running` flag is read from that map.
  broadcastSessions()

  void executeRun(session, runId, run, providers, provider).catch((error) => {
    logError('chat', 'the run crashed outside its own guard', error)
    settle(session, runFailure(messageOf(error)))
  })

  return stateOf(session)
}

/**
 * Manual compaction: the same work the automatic path does, run on a conversation the user asked to
 * shrink. `compacting` is held in memory only, so a window that reloads mid-request still reads the
 * stored status; the state event is what shows the progress.
 */
export const compactChatSession = async (
  session: ChatSession,
  providers: ModelProvider[],
  provider: ModelProvider,
): Promise<CompactionResult> => {
  const id = session.id

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const controller = new AbortController()
  compacting.set(id, controller)
  emitState(session)

  try {
    const { models, model } = openModel(session, providers, provider)

    // Declarations only: a summary request must never execute a tool, so nothing needs a live host
    const roots = workspaceOf(session)
    const toolset = declaredTools(roots, session.id, readSessionToolNames(session.id) ?? undefined)
    // Not stored here: the run that follows builds the same text, and an idle conversation has no
    // reason to write a prompt it will not send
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
      estimateBefore: estimateContextTokensFromAnchor(contextMessages(session, provider), fixed),
      automatic: false,
    })
  } finally {
    compacting.delete(id)
    // Read back rather than patched: the point may have moved, or the write may have failed
    emitState(readChatSession(id) ?? session)
  }
}
