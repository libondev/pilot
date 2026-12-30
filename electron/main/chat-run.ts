import type { Agent, AgentRow } from '../../shared/agents/profile.js'
import type {
  ChatAgentRef,
  ChatImage,
  ChatMessage,
  ChatPart,
  ChatPromptPart,
  ChatSession,
  ChatSubagentSummary,
  ChatUsageRequest,
} from '../../shared/chat/chat.js'
import type { PromptInputDigests } from '../../shared/chat/prompt-updates.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { HookEvent, HookNotice } from '../../shared/hooks/types.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { FixedTokens } from './chat-compaction.js'
import type { ChatRun } from './chat-runtime.js'
import type { SubagentHostFactoryInput } from './chat-subagents.js'
import type { SharedBoardPostInput, SharedBoardPostOutcome } from './shared-board-router.js'
import type { SubagentHost, Toolset } from './tools/types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { Api, AssistantMessage, Context, Message, Model } from '@earendil-works/pi-ai'
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { randomUUID } from 'node:crypto'
import { parseCompactionConfig, resolveContextBudget } from '../../shared/chat/chat-budget.js'
import { readSessionPruneBefore } from '../../shared/chat/chat-compaction-store.js'
import {
  addSessionUsage,
  finishRun,
  readChatSession,
  renameChatSession,
  readSessionAgentTools,
  readSessionSystemPrompt,
  readSessionPromptStamp,
  replyMessageIdOf,
  readReplyTranscript,
  readSessionToolNames,
  savePromptTranscript,
  saveReplyTranscript,
  updateSessionAgentTools,
  updateSessionSystemPrompt,
  updateSessionToolNames,
} from '../../shared/chat/chat-store.js'
import { titleFromPrompt } from '../../shared/chat/chat-title.js'
import {
  agentRefsOf,
  clampEffortLevel,
  mentionedAgentIdsOf,
  promptTokensOf,
  sessionRefsOf,
} from '../../shared/chat/chat.js'
import {
  readPromptState,
  readPromptUpdate,
  savePromptState,
} from '../../shared/chat/prompt-updates.js'
import {
  appendSharedNote,
  createSharedTask,
  deleteSharedNote,
  deleteSharedTask,
  dispatchSeqOfThread,
  listSharedBoard,
  listSharedNotes,
  listSharedTasks,
  normalizeBoardBody,
  postSharedBoard,
  readSharedNote,
  updateSharedTask,
  writeSharedNote,
} from '../../shared/chat/shared-store.js'
import { clearToolIntents, recordToolIntents } from '../../shared/chat/tool-intents.js'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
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
import { multiInstanceHandles } from '../../shared/squads/mentions.js'
import {
  delegateName,
  sharedBoardName,
  sharedNoteName,
  sharedTaskName,
  subagentName,
} from '../../shared/tools/delegate.js'
import { buildMentionedAgentsContext } from './agent-context.js'
import { agentFor } from './agents.js'
import { withBackgroundReminder } from './background/reminder.js'
import { broadcastToWindows } from './broadcast.js'
import { askApproval, reviewToolCall, saveHookPermissions } from './chat-approval.js'
import {
  broadcastChatEvent,
  broadcastSessions,
  emitMessages,
  emitMessagesReset,
  emitQueue,
  emitRun,
  emitSession,
  emitSharedBoard,
  emitSharedNotes,
  emitSharedTasks,
  emitState,
  flushRunDeltas,
  isBeingViewed,
  listSubagentSummaries,
  messageRefOf,
  refreshSession,
} from './chat-broadcast.js'
import {
  contextMessages,
  estimateContextTokensFromAnchor,
  modelReadsImages,
  promptUpdateMessage,
  type CompactionResult,
} from './chat-compaction.js'
import { finishTurn, failureOf, forModel } from './chat-finish.js'
import { firstPromptOf, maybeTitle, scheduleFollowUps, titleRequestOf } from './chat-follow-ups.js'
import { createCallGate } from './chat-gate.js'
import { createToolHost } from './chat-host.js'
import { instanceId } from './chat-instance.js'
import { askLimitContinue } from './chat-limits.js'
import { createNestedCalls } from './chat-nested.js'
import { createOutputImageCollector } from './chat-output-images.js'
import {
  withNewPart,
  withPart,
  withThinkingDuration,
  withThinkingEnd,
  withToolCall,
} from './chat-parts.js'
import {
  currentQueuePolicy,
  peekSteerPrompts,
  removeQueuedPrompts,
  type QueuedPrompt,
} from './chat-queue.js'
import { createReplyWriter } from './chat-reply.js'
import { createContextRoom, runCompaction } from './chat-room.js'
import { createRunBudget } from './chat-run-budget.js'
import {
  allRuntimes,
  abortBackgroundCompaction,
  bumpRevision,
  claimCompaction,
  clearBackgroundCompaction,
  findRuntime,
  isClaimedBy,
  releaseCompaction,
  releaseRun,
  runtimeOf,
  setBackgroundCompaction,
  setRunRetry,
} from './chat-runtime.js'
import { createModelRound, type ModelRoundResult } from './chat-stream.js'
import { isThinTitlePrompt, cleanTitle, suggestChatTitle } from './chat-title.js'
import { createToolRound } from './chat-tool-round.js'
import { createLimiter, toolConcurrencyLimit } from './chat-tools.js'
import {
  createTranscriptWriter,
  encodeTranscript,
  leadingReplyOf,
  loadedToolsOf,
  promptMessageOf,
  withContext,
  type TranscriptEntry,
} from './chat-transcript.js'
import { estimateToolsTokens, type PromptSizes } from './chat-usage.js'
import { captureBefore, openTurn } from './checkpoints.js'
import { credentialStore } from './credentials.js'
import { workspaceRootsOf } from './default-workspace.js'
import { dispatch } from './hooks/dispatch.js'
import { emitHookEvent } from './hooks/emit.js'
import { registerFrontmatterHooks } from './hooks/frontmatter.js'
import { takeHookReminders } from './hooks/reminders.js'
import { hasSessionStarted, markSessionStarted } from './hooks/session-hooks.js'
import { fitChatImages, resolveImageLimits } from './images/index.js'
import { instructionsSnapshot } from './instructions.js'
import { logError, logInfo, logWarn } from './log.js'
import { whenMcpReady } from './mcp/manager.js'
import { providerFetch, watchProviderAttempts } from './provider-fetch.js'
import { buildReferencedSessionsContext } from './session-context.js'
import { currentSettings } from './settings-store.js'
import { skillsSnapshot, type SkillsSnapshot } from './skills.js'
import {
  appendRosterAgents,
  resolveSquadContext,
  withSharedTools,
  type ResolvedSquadContext,
  type SquadRosterMember,
} from './squad-runtime.js'
import {
  buildPromptUpdate,
  buildSystemPrompt,
  isPromptCurrent,
  promptInputDigests,
  promptStampOf,
  readCustomPrompt,
  readPromptBlocks,
  type PromptDelegation,
  type PromptModel,
  type PromptSections,
  type PromptSubagentContext,
} from './system-prompt.js'
import { askUserName } from './tools/ask-user.js'
import {
  agentToolSnapshot,
  createToolsByNames,
  declaredTools,
  isToolReachable,
  resolveTools,
  toolLimits,
  toolModeOf,
  toolReplayOf,
} from './tools/index.js'
import { readSessionName } from './tools/read-session.js'
import { todoListName } from './tools/todo-list.js'
import { callersOfTool } from './tools/types.js'
import { hostEnvironmentOf } from './workspace/environment.js'

/** The turn a continue sends; it asks for the next words without becoming a stored message. */
const continueInstruction =
  'Continue from exactly where the previous reply stopped. Do not repeat anything already written; begin with the next word or sentence.'

/** Whether a continued reply holds work to resume; one that wrote nothing retries the original request as it stands. */
const hasReplyProgress = (parts: readonly ChatPart[]) =>
  parts.some(
    (part) =>
      part.type === 'tool' ||
      part.type === 'output-image' ||
      ((part.type === 'text' || part.type === 'thinking') && part.text.length > 0),
  )

/** Below this, a prompt is too short for caching to matter and too noisy to report a miss on. */
const cacheMissMinPromptTokens = 4096

const budgetOfSession = (model: Model<Api>) => {
  const settings = parseCompactionConfig(currentSettings()[settingsKeys.chat.compaction])

  return resolveContextBudget({
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    settings,
  })
}

const hookCtx = (
  sessionId: string,
  signal: AbortSignal,
  roots: readonly NamedRoot[],
  cwd: string,
  effort?: string,
) => ({
  signal,
  sessionId,
  cwd,
  roots: roots.map((root) => root.path),
  rootConnectionId: roots[0]?.connectionId,
  ...(effort ? { effort } : {}),
  onNotice: (notice: HookNotice) => broadcastToWindows(ipcChannels.hooks.notice, notice),
})

/** Set by chat-sessions; queue draining, subagents and shared board routing belong to it. */
type ChatRunHooks = {
  onDrainQueue: (id: string, outcome: 'done' | 'error' | 'aborted') => void
  createSubagentHost: (input: SubagentHostFactoryInput) => SubagentHost
  postSharedBoard: (input: SharedBoardPostInput) => Promise<SharedBoardPostOutcome>
  onChildSettled: (session: ChatSession, outcome: 'done' | 'error' | 'aborted') => void
}

let runHooks: ChatRunHooks | undefined

export const configureChatRunHooks = (hooks: ChatRunHooks) => {
  runHooks = hooks
}

type RunSettledListener = (outcome: 'done' | 'error' | 'aborted') => void
const runSettledListeners = new Map<string, Set<RunSettledListener>>()

/** Subscribes to the next settlement(s) of a session's runs. */
export const onRunSettled = (sessionId: string, listener: RunSettledListener): (() => void) => {
  const set = runSettledListeners.get(sessionId) ?? new Set<RunSettledListener>()
  set.add(listener)
  runSettledListeners.set(sessionId, set)

  return () => {
    const current = runSettledListeners.get(sessionId)
    current?.delete(listener)

    if (current && current.size === 0) {
      runSettledListeners.delete(sessionId)
    }
  }
}

export const clearRunSettledListeners = (sessionId: string) => {
  runSettledListeners.delete(sessionId)
}

const notifyRunSettled = (sessionId: string, outcome: 'done' | 'error' | 'aborted') => {
  const listeners = runSettledListeners.get(sessionId)

  if (!listeners?.size) {
    return
  }

  for (const listener of listeners) {
    try {
      listener(outcome)
    } catch (error) {
      logError('chat', 'run settled listener failed', error)
    }
  }
}

/** A queued prompt that could not start reads like a failed run; the next turn clears it. */
export const setRunError = (id: string, error: unknown) => {
  runtimeOf(id).error = messageOf(error)
}

/** Writes every reply still streaming. Called once on quit, before the database closes. */
export const flushRuns = () => {
  for (const runtime of allRuntimes()) {
    try {
      runtime.flusher?.()
    } catch (error) {
      logError('chat', 'failed to flush a reply before quitting', error)
    }
  }
}

/** A run settles once: a failure after the fact must not re-emit its end or start the queue twice. */
const settledRuns = new WeakSet<ChatRun>()

const settle = (
  session: ChatSession,
  run: ChatRun,
  outcome: 'done' | 'error' | 'aborted',
  error: string | undefined,
) => {
  if (settledRuns.has(run)) {
    return
  }

  settledRuns.add(run)

  const runtime = findRuntime(session.id)

  if (runtime) {
    runtime.flusher = undefined
    // A settled run is not retrying: the count belongs to the request that just ended
    runtime.retry = undefined
  }

  // If the conversation was dropped (session deleted), stay silent and leak no runtime state.
  const active = isClaimedBy(session.id, run)

  flushRunDeltas(session.id)
  releaseRun(session.id, run)

  if (!active) {
    return
  }

  if (error) {
    runtimeOf(session.id).error = error
  } else if (runtime) {
    runtime.error = undefined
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

  if (!session.parentSessionId) {
    broadcastSessions()
  }

  if (session.parentSessionId && runHooks) {
    try {
      runHooks.onChildSettled(session, outcome)
    } catch (error) {
      logError('chat', 'child settled handler failed', error)
    }
  }

  notifyRunSettled(session.id, outcome)
  runHooks?.onDrainQueue(session.id, outcome)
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

// A crash costs at most one flush window of the reply. Writing on every token would commit thousands
// of times per answer; writing less often would lose more than a sentence.

const agentOf = async (
  session: ChatSession,
  roots: readonly NamedRoot[],
  squadContext?: ResolvedSquadContext,
): Promise<AgentRow | null> => {
  if (session.agentId) {
    return agentFor(roots, session.agentId)
  }

  if (!session.parentSessionId && session.squadId) {
    return squadContext?.leader ?? null
  }

  return null
}

const delegationOf = (
  session: ChatSession,
  squadContext: ResolvedSquadContext,
  delegateReachable: boolean,
): PromptDelegation | null => {
  if (session.parentSessionId) {
    return null
  }

  const shared = squadContext.squad !== null
  const roster = delegateReachable
    ? squadContext.roster.map((entry) => ({
        id: entry.agent.id,
        name: entry.agent.name,
        role: entry.role,
      }))
    : []

  if (!shared && !roster.length) {
    return null
  }

  return {
    shared,
    peerCommunication: squadContext.squad?.peerCommunication ?? true,
    squadName: squadContext.squad?.name,
    squadPrompt: squadContext.squad?.prompt,
    roster,
  }
}

const subagentContextOf = (
  session: ChatSession,
  squadContext: ResolvedSquadContext,
  shared: boolean,
): PromptSubagentContext | null => {
  if (!session.parentSessionId) {
    return null
  }

  const teammates = squadContext.roster
    .filter((entry) => entry.agent.id !== session.agentId)
    .map((entry) => ({ id: entry.agent.id, name: entry.agent.name, role: entry.role }))

  return {
    agentName: session.subagentName ?? session.agentId ?? 'Member',
    ...(session.subagentRole ? { role: session.subagentRole } : {}),
    shared,
    peerCommunication: squadContext.squad?.peerCommunication ?? true,
    squadName: squadContext.squad?.name,
    squadPrompt: squadContext.squad?.prompt,
    ...(teammates.length ? { teammates } : {}),
  }
}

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

type BuiltPrompt = {
  prompt: string
  update: string | null
  /** The last message seq the conversation held when the update was rendered. */
  updateSeq: number | null
}

type PromptMemo = { inputs: PromptInputDigests; update: string | null; updateSeq: number | null }

const promptMemo = new Map<string, PromptMemo>()
const promptMemoCap = 64

const sameInputs = (left: PromptInputDigests, right: PromptInputDigests) =>
  left.custom === right.custom &&
  left.agent === right.agent &&
  left.instructions === right.instructions &&
  left.skills === right.skills &&
  left.toolGuidelines === right.toolGuidelines &&
  left.deferredTools === right.deferredTools &&
  left.unavailableTools === right.unavailableTools &&
  left.delegation === right.delegation &&
  left.subagentContext === right.subagentContext

const rememberPrompt = (
  sessionId: string,
  inputs: PromptInputDigests,
  update: string | null,
  updateSeq: number | null,
) => {
  if (promptMemo.size >= promptMemoCap) {
    const oldest = promptMemo.keys().next().value

    if (oldest !== undefined) {
      promptMemo.delete(oldest)
    }
  }

  promptMemo.set(sessionId, { inputs, update, updateSeq })
}

/** Everything the prompt is composed from, read fresh: a conversation frozen before this ran keeps its own. */
const composePrompt = async (input: {
  blocks: ReturnType<typeof readPromptBlocks>
  roots: readonly NamedRoot[]
  toolset: Toolset
  agent: Agent | null
  model: PromptModel
  skills: SkillsSnapshot
  customPrompt: string
  delegation?: PromptDelegation | null
  subagentContext?: PromptSubagentContext | null
  sessionId?: string
}): Promise<{ prompt: string; sections: PromptSections }> => {
  const snapshot = await instructionsSnapshot(input.roots, input.agent, input.sessionId)
  const sections: PromptSections = {
    customPrompt: input.customPrompt,
    agent: input.agent ? { name: input.agent.name, prompt: input.agent.prompt } : null,
    instructions: snapshot.files,
    instructionsVersion: snapshot.fingerprint,
    skills: input.skills.text,
    skillsVersion: input.skills.version,
    toolGuidelines: input.toolset.guidelines,
    deferredTools: input.toolset.deferred,
    unavailableTools: input.toolset.unavailable,
    delegation: input.delegation,
    subagentContext: input.subagentContext,
  }

  return {
    prompt: buildSystemPrompt({
      blocks: input.blocks,
      roots: input.roots,
      instructions: snapshot.files,
      skills: input.skills.text,
      toolset: input.toolset,
      model: input.model,
      customPrompt: input.customPrompt,
      agent: input.agent
        ? {
            name: input.agent.name,
            prompt: input.agent.prompt,
            instructionScope: input.agent.profile.instructionScope,
          }
        : null,
      delegation: input.delegation,
      subagentContext: input.subagentContext,
    }),
    sections,
  }
}

const lastSeqOf = (messages: readonly ChatMessage[]) =>
  messages.reduce((max, message) => Math.max(max, message.seq), 0)

/**
 * The prompt a conversation keeps: built on its first run and stored with it, then replayed byte for
 * byte. Providers cache a request prefix, so rebuilding per turn — because an instruction file was
 * edited, say — throws that cache away and re-bills the whole conversation. An edit to an editable
 * section (instructions, skills, custom prompt, agent body) reaches the next run as a context update
 * appended to the request instead; a packaged block change (version, identity, reminder) still
 * rebuilds. New tool declarations are announced through the transcript, so the frozen top-level list
 * stays a stable prefix.
 */
const promptFor = async (
  session: ChatSession,
  roots: readonly NamedRoot[],
  toolset: Toolset,
  agent: Agent | null,
  model: PromptModel,
  skills: SkillsSnapshot,
  delegation: PromptDelegation | null,
  subagentContext: PromptSubagentContext | null,
): Promise<BuiltPrompt> => {
  const blocks = readPromptBlocks()
  const frozen = readSessionSystemPrompt(session.id)
  const customPrompt = readCustomPrompt()

  if (frozen !== null) {
    // The agent was deleted after this conversation started: a rebuild would silently drop the
    // instructions the chat was started with.
    if (session.agentId && agent === null) {
      const state = readPromptState(session.id)

      return { prompt: frozen, update: state?.updates ?? null, updateSeq: state?.updateSeq ?? null }
    }

    const state = isPromptCurrent(readSessionPromptStamp(session.id), blocks)
      ? readPromptState(session.id)
      : undefined

    if (state) {
      try {
        const snapshot = await instructionsSnapshot(roots, agent, session.id)
        const sections: PromptSections = {
          customPrompt,
          agent: agent ? { name: agent.name, prompt: agent.prompt } : null,
          instructions: snapshot.files,
          instructionsVersion: snapshot.fingerprint,
          skills: skills.text,
          skillsVersion: skills.version,
          toolGuidelines: toolset.guidelines,
          deferredTools: toolset.deferred,
          unavailableTools: toolset.unavailable,
          delegation,
          subagentContext,
        }
        const current = promptInputDigests(sections)
        const memo = promptMemo.get(session.id)

        // Same inputs as the last turn of this process and the stored state still agrees: its answer
        // stands, nothing rendered
        if (
          memo &&
          sameInputs(memo.inputs, current) &&
          memo.update === state.updates &&
          memo.updateSeq === state.updateSeq
        ) {
          return { prompt: frozen, update: memo.update, updateSeq: memo.updateSeq }
        }

        if (sameInputs(state.inputs, current)) {
          // Back at the frozen prompt's inputs: no section differs, so the stored update is dropped
          if (state.updates !== null) {
            try {
              savePromptState(session.id, state.inputs, null, null)
            } catch (error) {
              logError('chat', 'failed to store the prompt update', error)
            }
          }

          rememberPrompt(session.id, current, null, null)

          return { prompt: frozen, update: null, updateSeq: null }
        }

        const update = buildPromptUpdate({ baseline: state.inputs, current, sections })
        let updateSeq: number | null = null

        if (update !== null) {
          updateSeq = update === state.updates ? state.updateSeq : lastSeqOf(session.messages)
        }

        if (update !== state.updates) {
          try {
            savePromptState(session.id, state.inputs, update, updateSeq)
          } catch (error) {
            logError('chat', 'failed to store the prompt update', error)
          }
        }

        rememberPrompt(session.id, current, update, updateSeq)

        return { prompt: frozen, update, updateSeq }
      } catch (error) {
        // A tree that cannot be checked costs this turn its update, never the request itself
        logError('chat', 'failed to check the prompt inputs', error)

        return { prompt: frozen, update: state.updates, updateSeq: state.updateSeq }
      }
    }
  }

  const built = await composePrompt({
    blocks,
    roots,
    toolset,
    agent,
    model,
    skills,
    customPrompt,
    delegation,
    subagentContext,
    sessionId: session.id,
  })

  promptMemo.delete(session.id)

  try {
    // The stale path lands here too: the row is overwritten, so the next turn reads the new text
    updateSessionSystemPrompt(session.id, built.prompt, promptStampOf(blocks))
    savePromptState(session.id, promptInputDigests(built.sections), null, null)
  } catch (error) {
    logError('chat', 'failed to store the system prompt', error)
  }

  return { prompt: built.prompt, update: null, updateSeq: null }
}

const storeToolNames = (sessionId: string, names: readonly string[]) => {
  try {
    updateSessionToolNames(sessionId, names)
  } catch (error) {
    // A list that could not be stored costs the cache, never the answer the user is waiting for
    logError('chat', 'failed to store the tool list', error)
  }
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

  const runtime = runtimeOf(session.id)

  runtime.title?.abort()
  runtime.title = undefined
  runtime.titleTried = true

  // The header keeps a readable name while the model works; the response replaces it
  const provisional = cleanTitle(titleFromPrompt(prompt)) || cleanTitle(titleFromPrompt(reply))

  if (provisional) {
    const renamed = renameChatSession(session.id, provisional)
    emitSession(renamed)
    broadcastSessions()
  }

  const controller = new AbortController()

  runtime.title = controller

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
    const { title, requests } = await suggestChatTitle({
      prompt,
      ...(titleReply ? { reply: titleReply } : {}),
      models,
      model: titleModel,
      provider: titleProvider,
      signal: controller.signal,
    })

    for (const request of requests) {
      addSessionUsage(session.id, request)
    }

    // A newer retitle replaced this one; its own result is the one to keep
    if (controller.signal.aborted) {
      if (requests.length) {
        refreshSession(session.id)
      }

      return
    }

    if (!title) {
      if (requests.length) {
        refreshSession(session.id)
      }

      throw new AppError('chat.titleFailed')
    }

    renameChatSession(session.id, title)
    refreshSession(session.id)
  } finally {
    const current = findRuntime(session.id)

    if (current?.title === controller) {
      current.title = undefined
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
  /** Whether `final` was already written into `sent` at a round boundary, so finishing must not add it twice. */
  let finalRecorded = false
  /** Length of `reply.text()` the transcript already carries, so a failure adds only the unwritten tail. */
  let recordedText = 0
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
  let terminatedByTool = false
  let opened: ReturnType<typeof openModel> | undefined
  /**
   * The conversation read back from its rows, plus what the run sent since. Declared here because
   * `record` appends to it.
   */
  let messages: Message[] = []
  /** The answer streaming right now; the row carries it as an aborted entry until its round lands. */
  let streaming: { text: string; since: number } | undefined

  const roots = workspaceRootsOf(session.containerId)
  const cwd = roots[0].path

  const emitHookNotice = (notice: HookNotice) => {
    reply.commit(
      withNewPart(reply.parts(), (partId) => ({
        id: partId,
        type: 'notice',
        code: 'hookMessage',
        message: notice.message,
        ...(notice.translation ? { translation: notice.translation } : {}),
      })),
    )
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
    ...hookCtx(id, signal, hookRoots, cwd, session.effort),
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
  const transcript = createTranscriptWriter(earlierTranscript)
  // What the row's transcript column currently holds, so a repeat boundary writes nothing
  let storedTranscript: string | null | undefined

  const record = (message: Message, images?: readonly string[]) => {
    messages.push(message)
    sent.push(images?.length ? { message, images } : { message })
  }

  /** What the row now says it sent; written at every round boundary, and once more when the answer ends. */
  const storeSent = () => {
    try {
      const next = transcript.sent(sent)

      if (next !== storedTranscript) {
        saveReplyTranscript(runId, next)
        storedTranscript = next
      }

      return true
    } catch (error) {
      // A transcript that failed to land costs the next turn its cache, never this answer
      logError('chat', 'failed to store the transcript', error)

      return false
    }
  }

  /** The words streamed so far as an `aborted` assistant entry: what a crash or failed request left the model able to read back. */
  const abortedAssistantOf = (text: string, timestamp: number): AssistantMessage => ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: provider.protocol as Api,
    provider: provider.id,
    model: session.model.modelId,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'aborted',
    timestamp,
  })

  /**
   * The in-flight answer, written beside the parts snapshot as an `aborted` assistant entry: a crash
   * leaves the next turn its words to read instead of a bubble the model never saw. Replaced by the
   * round's own message as soon as the stream finishes.
   */
  const storePartial = () => {
    const text = streaming?.text ?? ''

    if (!streaming || !text) {
      return
    }

    const partial = abortedAssistantOf(text, streaming.since)

    try {
      saveReplyTranscript(runId, transcript.partial(sent, { message: partial }))
      // The column now carries a partial answer instead of what `sent` names
      storedTranscript = undefined
    } catch (error) {
      // Losing it only costs a crashed attempt its partial answer, never the live one
      logError('chat', 'failed to store the streaming answer', error)
    }
  }

  const reply = createReplyWriter({
    sessionId: id,
    runId,
    run,
    broadcast: broadcastChatEvent,
    bumpRevision,
    savePartial: storePartial,
  })

  // A generated picture exists only in the raw chunk: pi's normalized stream has no block for it
  const outputImages = createOutputImageCollector({
    signal: controller.signal,
    fetch: providerFetch,
    onUnreadable: () => logWarn('chat', 'a provider named a picture link that could not be read'),
  })

  let activeImageLimits = resolveImageLimits()

  // A generated picture is a part of its own: it is not words, and the transcript cannot replay it
  const appendOutputImages = async () => {
    const pending: ChatImage[] = []

    await outputImages.append((image) => {
      pending.push(image)
    })

    if (pending.length === 0) {
      return
    }

    const fitted = await fitChatImages(pending, activeImageLimits)

    for (const image of fitted.images) {
      reply.commit(
        withPart(reply.parts(), {
          id: randomUUID(),
          type: 'output-image',
          data: image.data,
          mimeType: image.mimeType,
        }),
      )
    }
  }

  // An overflow replays the same prompt, so its pictures arrive again with the new stream
  const dropPendingOutputImages = outputImages.dropPending

  const notifyPause = () => {
    emitRun(session.id)

    if (!session.parentSessionId) {
      broadcastSessions()
    }
  }

  // Read here rather than with the prompt: these are run guards, not part of what the model sees
  const runBudget = createRunBudget({
    sessionId: id,
    signal: controller.signal,
    limits: toolLimits(),
    abort: () => controller.abort(),
    notify: notifyPause,
    askLimit: askLimitContinue,
  })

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
    activeImageLimits = resolveImageLimits(model)

    const { model: requestModel, reasoning } = preferredThinkingRequest(model, effort)

    opened = runtime

    const isChild = Boolean(session.parentSessionId)
    const rootSessionId = session.parentSessionId ?? session.id

    // A prompt that already names a task is titled now; a greeting waits for the reply to say what
    // the chat is actually about. The delay lets the answer's own request reach the provider first.
    if (!isChild && !isThinTitlePrompt(firstPromptOf(session))) {
      maybeTitle(session, providers, models, model, provider, { delayMs: 1000 })
    }

    const squadContext = await resolveSquadContext(roots, session.squadId ?? null)
    const inSquad = squadContext.squad !== null
    const agent = await agentOf(session, roots, squadContext)
    const profile = agent?.profile ?? null
    const promptMessage = [...session.messages].reverse().find((message) => message.role === 'user')
    const existingSubagents: ChatSubagentSummary[] = isChild ? [] : listSubagentSummaries(id)
    const selfAgentId = agent?.id ?? session.agentId ?? null
    const squadRoleByAgentId = new Map(
      squadContext.roster.map((entry) => [entry.agent.id, entry.role]),
    )
    const activeRoster: SquadRosterMember[] = [...squadContext.roster]
    // A child knows its teammates from the root conversation, the same way the board router reads them.
    const rosterSource = isChild ? readChatSession(rootSessionId) : session
    const siblingAgents = isChild ? listSubagentSummaries(rootSessionId) : existingSubagents

    appendRosterAgents(activeRoster, {
      agentIds: [
        ...mentionedAgentIdsOf(rosterSource?.messages ?? []),
        ...(promptMessage && !isChild ? agentRefsOf(promptMessage).map((ref) => ref.agentId) : []),
        ...siblingAgents.flatMap((child) => (child.agentId ? [child.agentId] : [])),
      ],
      availableAgents: squadContext.activeAgents,
      squadRoleByAgentId,
      selfAgentId,
    })

    const shared = inSquad || isChild || activeRoster.length > 0
    // An agent's current narrowing comes from its profile and the global toggles; a deleted agent
    // keeps the last stored snapshot so a later run can never widen what it allowed.
    const storedAgentTools = readSessionAgentTools(session.id)
    const rawAgentTools = profile ? agentToolSnapshot(profile) : storedAgentTools
    const agentTools = rawAgentTools
      ? withSharedTools(rawAgentTools, shared, {
          squadLeader: inSquad && !isChild,
          ...(profile ? { delegateExplicitlyOff: profile.tools[delegateName] === 'off' } : {}),
        })
      : rawAgentTools
    const delegatePolicyAllowed =
      !isChild &&
      isToolReachable(delegateName, {
        modes: agentTools?.modes,
        allow: agentTools?.allow,
      })

    const runSquadContext: ResolvedSquadContext = { ...squadContext, roster: activeRoster }
    const subagentType = agent?.id ?? session.agentId ?? session.subagentName ?? 'subagent'
    const subagentLabel = agent?.name ?? session.subagentName ?? subagentType
    // Once per session per process: what it injects is read back from the transcript, so a per-turn
    // dispatch would only stack the same text again
    const resumed = session.messages.some((message) => message.role === 'assistant')
    let sessionStart = emptyOutcome()

    if (!hasSessionStarted(id)) {
      if (isChild) {
        sessionStart = await dispatch(
          'SubagentStart',
          {
            hook_event_name: 'SubagentStart',
            agent_id: id,
            agent_type: subagentType,
            pilot_agent_name: subagentLabel,
            prompt: promptMessage?.content ?? '',
          },
          runHookCtx(controller.signal, roots, cwd),
        )
      } else {
        sessionStart = await dispatch(
          'SessionStart',
          { source: resumed ? 'resume' : 'startup', model: model.id },
          runHookCtx(controller.signal, roots, cwd),
        )
      }
    }

    markSessionStarted(id)

    if (sessionStart.additionalContext.length) {
      run.hookContext.push(sessionStart.additionalContext.join('\n\n'))
    }

    await registerFrontmatterHooks(id, roots)

    const previousCwd = findRuntime(id)?.hookCwd

    if (previousCwd && previousCwd !== cwd) {
      emitHookEvent(
        'CwdChanged',
        { hook_event_name: 'CwdChanged', cwd, previous_cwd: previousCwd },
        hookCtx(id, controller.signal, roots, cwd, session.effort),
      )
    }

    runtimeOf(id).hookCwd = cwd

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

    const host = createToolHost({
      session,
      roots,
      cwd,
      signal: controller.signal,
      providers,
      models,
      model,
      effort,
      agent,
      notifyPause,
      notify: () => emitState(session),
      notifySession: () => emitSession(session),
      hookCtx: (hookCwd) => hookCtx(id, controller.signal, roots, hookCwd, session.effort),
      addSideUsage,
      callable: () =>
        [...byName.values()]
          .filter((tool) => !disabled.has(tool.name))
          .map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            outputSchema: tool.outputSchema,
            callers: callersOfTool(tool),
          })),
      callTool: (input) => nested.call(input),
      subagents:
        !isChild && delegatePolicyAllowed
          ? runHooks?.createSubagentHost({
              session,
              providers,
              model,
              agent,
              roots,
              squadContext: runSquadContext,
              signal: controller.signal,
              attachChildSession: reply.attachChildSession,
            })
          : undefined,
      shared: {
        notes: {
          list: () => listSharedNotes(rootSessionId),
          read: (name) => readSharedNote(rootSessionId, name),
          write: (name, content, expectedUpdatedAt) => {
            const note = writeSharedNote(rootSessionId, {
              name,
              content,
              authorAgentId: agent?.id ?? null,
              authorName: session.subagentName ?? agent?.name ?? (isChild ? 'Member' : 'Leader'),
              expectedUpdatedAt,
            })
            emitSharedNotes(rootSessionId)
            return note
          },
          append: (name, content) => {
            const note = appendSharedNote(rootSessionId, {
              name,
              content,
              authorAgentId: agent?.id ?? null,
              authorName: session.subagentName ?? agent?.name ?? (isChild ? 'Member' : 'Leader'),
            })
            emitSharedNotes(rootSessionId)
            return note
          },
          delete: (name) => {
            const deleted = deleteSharedNote(rootSessionId, name)
            if (deleted) {
              emitSharedNotes(rootSessionId)
            }
            return deleted
          },
        },
        tasks: {
          list: () => listSharedTasks(rootSessionId),
          create: (input) => {
            const result = createSharedTask(rootSessionId, input)
            emitSharedTasks(rootSessionId)
            return result
          },
          update: (taskId, patch) => {
            const result = updateSharedTask(rootSessionId, taskId, patch)
            emitSharedTasks(rootSessionId)
            return result
          },
          delete: (taskId) => {
            const deleted = deleteSharedTask(rootSessionId, taskId)
            if (deleted) {
              emitSharedTasks(rootSessionId)
            }
            return deleted
          },
        },
        board: {
          list: (fromSeq, limit) => listSharedBoard(rootSessionId, fromSeq, limit),
          handles: () => multiInstanceHandles(listSubagentSummaries(rootSessionId)),
          post: async (kind, body) => {
            const authorName =
              session.subagentName ?? agent?.name ?? (isChild ? 'Member' : 'Leader')
            const threadId = isChild ? session.id : null
            const replyToSeq = threadId ? dispatchSeqOfThread(rootSessionId, threadId) : null

            if (runHooks) {
              return runHooks.postSharedBoard({
                rootSessionId,
                authorSessionId: session.id,
                authorAgentId: agent?.id ?? null,
                authorName,
                kind,
                body,
                threadId,
                replyToSeq,
              })
            }

            const normalized = normalizeBoardBody(body)
            const entry = postSharedBoard(rootSessionId, {
              authorSessionId: session.id,
              authorAgentId: agent?.id ?? null,
              authorName,
              kind,
              body: normalized.body,
              threadId,
              replyToSeq,
            })
            emitSharedBoard(rootSessionId)

            return {
              entry,
              woken: [],
              skippedBudget: [],
              failed: [],
              ignoredMentions: [],
              availableTargets: [],
              truncated: normalized.truncated,
              peerDisabled: false,
            }
          },
        },
      },
    })
    // Executable calls, which grows when the model loads a tool mid-turn
    const byName = new Map<string, AgentTool<any>>()
    // Declarations still owed to the model. They are appended after a batch's tool results, so no
    // provider ever sees a system message wedged between a call and its result.
    const declared: AgentTool<any>[] = []
    // The declarations this conversation started with; null until this run decides and stores them
    let toolNames = readSessionToolNames(session.id)

    // Let starting servers appear before this run decides its tool set; a server that finishes later
    // still reaches the next run as an announcement.
    if (!controller.signal.aborted) {
      await Promise.race([whenMcpReady(), whenAborted(controller.signal)])
    }

    if (profile && agentTools && JSON.stringify(agentTools) !== JSON.stringify(storedAgentTools)) {
      try {
        updateSessionAgentTools(session.id, agentTools)
      } catch (error) {
        logError('chat', 'failed to store the agent tool set', error)
      }
    }

    const images = modelReadsImages(provider, model.id)
    const reminders = takeHookReminders(id)

    if (reminders.length) {
      run.hookContext.push(...reminders)
    }

    // The date and model live in the frozen system prompt: they are the same for this conversation's
    // whole life, and a message would be cut by compaction.
    const contextText = run.hookContext.join('\n\n')
    const delegationReady = delegatePolicyAllowed && shared

    // The prompt's turn is written before anything is read: whatever this run sends, the row says it
    // sent. A regenerate reuses the row and may run on another model, so it is written again rather
    // than patched. A continue leaves it alone: rewriting bytes the provider cached costs the prefix.
    if (promptMessage && !run.continuing) {
      const leading = leadingReplyOf(session, promptMessage)
      const refs = sessionRefsOf(promptMessage)
      const referencedContext = refs.length
        ? buildReferencedSessionsContext({
            currentSessionId: id,
            refs,
            readSessionAvailable: isToolReachable(readSessionName, {
              frozen: toolNames ?? undefined,
              modes: agentTools?.modes,
              allow: agentTools?.allow,
            }),
          })
        : ''
      const mentionedContext = buildMentionedAgentsContext({
        refs: agentRefsOf(promptMessage),
        availableAgents: squadContext.activeAgents,
        existingSubagents,
        squadRoleByAgentId,
        delegateAllowed: delegationReady,
        shared: shared && !inSquad && !isChild,
        selfAgentId,
      })
      const promptContext = [contextText, referencedContext, mentionedContext]
        .filter(Boolean)
        .join('\n\n')

      try {
        savePromptTranscript(
          promptMessage.id,
          encodeTranscript([
            promptMessageOf(promptMessage, {
              images,
              context: promptContext,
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
    const initialPruneBefore = readSessionPruneBefore(id)

    // A continue appends to the reply it continues, and that row is still unfinished: the plain read
    // leaves it out, so the replay has to come from a read that includes it.
    const replaySession = run.continuing
      ? (readChatSession(id, { unfinished: true }) ?? session)
      : session

    messages = contextMessages(
      replaySession,
      provider,
      Number.POSITIVE_INFINITY,
      initialPruneBefore,
    )

    const excludeTools: string[] = []

    if (shared) {
      excludeTools.push(todoListName)
    } else {
      excludeTools.push(sharedNoteName, sharedTaskName, sharedBoardName)
    }

    if (isChild) {
      excludeTools.push(askUserName)
    }

    const hasDelegationDemand = shared || loadedToolsOf(messages).includes(delegateName)
    const canDelegate = delegatePolicyAllowed && hasDelegationDemand

    if (!canDelegate) {
      excludeTools.push(delegateName, subagentName)
    }

    // Resolved once; only an explicit load changes it during the turn. Loads from earlier turns come
    // from the replayed transcript, so a rollback that drops one makes it searchable again.
    const toolset = resolveTools(host, {
      ...(toolNames ? { frozen: toolNames } : {}),
      ...(agentTools ? { modes: agentTools.modes, allow: agentTools.allow } : {}),
      ...(excludeTools.length ? { exclude: excludeTools } : {}),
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
      fitImages: (images) => fitChatImages(images, resolveImageLimits(model)),
    })

    // Only the first run stores the top-level list; later runs keep it frozen and announce changes
    // through the transcript, so a settled prefix stays cached.
    if (!toolNames && !controller.signal.aborted) {
      toolNames = toolset.names
      storeToolNames(session.id, toolNames)
    }

    if (toolset.additions.length && !controller.signal.aborted) {
      const added = toolset.additions.map((tool) => toToolDeclaration(tool))

      // New declarations ride the conversation tail like a tool_search load; the frozen top-level
      // list stays untouched.
      record({ role: 'system', content: '', toolsAdded: added, timestamp: Date.now() })
      const folded = withNewPart(reply.parts(), (partId) => ({
        id: partId,
        type: 'tools',
        declarations: added,
      }))
      reply.setParts(folded.parts)
      storeSent()
    }

    // A tool loaded on an earlier turn is executable again, even though it is not declared here
    for (const [name, tool] of toolset.available) {
      byName.set(name, tool)
    }

    // Read once: the token count and the incremental prompt check both need the same skills text
    const skills = await skillsSnapshot(roots, agent).catch((): SkillsSnapshot => ({
      text: '',
      version: '',
    }))
    const promptContext = await promptFor(
      session,
      roots,
      toolset,
      agent,
      promptModelOf(model, provider),
      skills,
      delegationOf(session, squadContext, canDelegate),
      subagentContextOf(session, runSquadContext, shared),
    )
    const prompt = promptContext.prompt
    const promptUpdate = promptContext.update
    const fixed: FixedTokens = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(tools),
    }
    fixedPromptTokens = { ...fixed, skills: estimateTextTokens(skills.text) }

    if (promptUpdate) {
      messages.push(promptUpdateMessage(promptUpdate))
    }

    const budget = budgetOfSession(model)

    // A continue has no prompt row of its own: the turn it sends rides on the reply it continues, so it
    // is recorded there and read back like every other message
    if (run.continuing && !controller.signal.aborted) {
      const content = withContext(
        hasReplyProgress(reply.parts()) ? continueInstruction : '',
        contextText,
      )

      if (content) {
        record({ role: 'user', content, timestamp: Date.now() })
      }

      storeSent()
    }

    /** One line per reply is enough: a prefix that moved stays moved for the rounds after it. */
    let cacheMissReported = false

    let activeBackgroundController: AbortController | undefined

    const room = createContextRoom({
      session,
      provider,
      models,
      model,
      systemPrompt: prompt,
      tools,
      fixed,
      budget,
      signal: controller.signal,
      initialPruneBefore,
      messages: () => messages,
      setMessages: (next) => {
        messages = next
      },
      promptUpdate,
      hookCtx: () => runHookCtx(controller.signal, roots, cwd),
      snapshotReply: () => reply.snapshot(true),
      pushHookContext: (text) => {
        run.hookContext.push(text)
      },
      setCompacting: (compacting) => {
        run.compacting = compacting
        emitState(session)
      },
      onBackgroundCompaction: (bgController) => {
        if (bgController) {
          activeBackgroundController = bgController
          setBackgroundCompaction(id, bgController)
        } else if (activeBackgroundController) {
          clearBackgroundCompaction(id, activeBackgroundController)
          activeBackgroundController = undefined
        }
      },
      runCompaction,
    })

    await room.makeRoom()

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
      setRunRetry(session.id, retrying)

      emitRun(session.id)
    })

    // Read here rather than with the prompt: these are run guards, not part of what the model sees
    let overflowRetried = false

    const concurrency = toolConcurrencyLimit()

    /**
     * A script's calls draw on the same budget. They cannot open the budget pause — that needs a second
     * pause while the script runs — so a call over the limit fails and the model is told to wrap up.
     */
    const nested = createNestedCalls({
      gate,
      runSignal: controller.signal,
      budget: { take: runBudget.nestedTake, limit: runBudget.nestedLimit },
      show: reply.showNestedCall,
      limiter: createLimiter(concurrency),
    })

    const toolRound = createToolRound({
      gate,
      signal: controller.signal,
      nested,
      reply,
      record,
      concurrency,
      recordIntents: (entries) => {
        if (!run.replyId || !entries.length) {
          return
        }

        try {
          recordToolIntents(
            entries.map((entry) => ({
              runId,
              messageId: run.replyId as string,
              callId: entry.call.id,
              toolName: entry.call.name,
              replay: toolReplayOf(entry.call.name),
            })),
          )
        } catch (error) {
          // A missing record only costs the interrupted cards their wording, never the call
          logError('chat', 'failed to record tool intents', error)
        }
      },
      hookCtx: () => runHookCtx(controller.signal, roots, host.cwd),
      dispatch,
      takeDeferredStop: () => {
        const reason = deferredStopReason
        deferredStopReason = undefined
        return reason
      },
      stopFromHook,
      pushHookContext: (text) => {
        run.hookContext.push(text)
      },
      takeDeclarations: () => declared.splice(0),
    })

    /** The steered prompts ready to be absorbed at the next boundary. */
    const pendingSteers = (): QueuedPrompt[] =>
      peekSteerPrompts(id, currentQueuePolicy().steeringMode)

    /**
     * Absorbs steered prompts into the reply in flight: each prompt part keeps its queue item's id,
     * and its user turn joins the transcript the next request sends.
     */
    const absorbSteers = (prompts: readonly QueuedPrompt[]) => {
      if (!prompts.length) {
        return
      }

      for (const prompt of prompts) {
        const imageParts = prompt.images.map((image) => ({
          id: randomUUID(),
          type: 'image' as const,
          data: image.data,
          mimeType: image.mimeType,
          ...(image.name ? { name: image.name } : {}),
        }))
        const sessionRefParts = (prompt.sessionRefs ?? []).map((ref) => ({
          id: randomUUID(),
          type: 'session-ref' as const,
          sessionId: ref.sessionId,
          title: ref.title,
        }))
        const agentRefParts = (prompt.agentRefs ?? []).map((ref) => ({
          id: randomUUID(),
          type: 'agent-ref' as const,
          agentId: ref.agentId,
          name: ref.name,
        }))
        const part: ChatPromptPart = {
          id: prompt.id,
          type: 'prompt',
          text: prompt.text,
          ...(prompt.display ? { display: prompt.display } : {}),
          ...(imageParts.length ? { images: imageParts } : {}),
          ...(sessionRefParts.length ? { sessionRefs: sessionRefParts } : {}),
          ...(agentRefParts.length ? { agentRefs: agentRefParts } : {}),
        }
        const mentionedRefs: readonly ChatAgentRef[] = prompt.agentRefs ?? []

        appendRosterAgents(activeRoster, {
          agentIds: mentionedRefs.map((ref) => ref.agentId),
          availableAgents: squadContext.activeAgents,
          squadRoleByAgentId,
          selfAgentId,
        })

        const policyOptions = { modes: agentTools?.modes, allow: agentTools?.allow }
        const sharedNow =
          inSquad || isChild || activeRoster.length > 0 || listSubagentSummaries(id).length > 0
        const unlockable = [
          ...(sharedNow && !inSquad && !isChild
            ? [sharedNoteName, sharedTaskName, sharedBoardName].filter((name) => !byName.has(name))
            : []),
          ...[delegateName, subagentName].filter(
            (name) =>
              !byName.has(name) &&
              delegatePolicyAllowed &&
              toolModeOf(name, policyOptions) !== 'off',
          ),
        ]

        if (unlockable.length) {
          const added = createToolsByNames(host, unlockable)

          for (const tool of added) {
            byName.set(tool.name, tool)
          }

          const declarations = added.map((tool) => toToolDeclaration(tool))

          record({ role: 'system', content: '', toolsAdded: declarations, timestamp: Date.now() })
          const folded = withNewPart(reply.parts(), (partId) => ({
            id: partId,
            type: 'tools',
            declarations,
          }))
          reply.setParts(folded.parts)
        }

        const refs = prompt.sessionRefs ?? []
        const referencedContext = refs.length
          ? buildReferencedSessionsContext({
              currentSessionId: id,
              refs,
              readSessionAvailable: isToolReachable(readSessionName, {
                frozen: toolNames ?? undefined,
                modes: agentTools?.modes,
                allow: agentTools?.allow,
              }),
            })
          : ''
        const mentionedContext = buildMentionedAgentsContext({
          refs: mentionedRefs,
          availableAgents: squadContext.activeAgents,
          existingSubagents: listSubagentSummaries(id),
          squadRoleByAgentId,
          delegateAllowed:
            delegatePolicyAllowed &&
            (canDelegate || mentionedRefs.length > 0 || activeRoster.length > 0),
          shared: sharedNow && !inSquad && !isChild,
          selfAgentId,
        })
        const steerContext = [referencedContext, mentionedContext].filter(Boolean).join('\n\n')
        const message: ChatMessage = {
          id: prompt.id,
          role: 'user',
          seq: 0,
          content: prompt.text,
          ...(prompt.display ? { display: prompt.display } : {}),
          createdAt: new Date().toISOString(),
          parts: [...imageParts, ...sessionRefParts, ...agentRefParts],
        }
        const entry = promptMessageOf(message, {
          images,
          ...(steerContext ? { context: steerContext } : {}),
        })

        // The part reaches the renderer before the queue item leaves, so the pending bubble turns into
        // the reply's own prompt without a gap
        reply.commit(withPart(reply.parts(), part))
        record(entry.message, entry.images)
      }

      storeSent()
      removeQueuedPrompts(id, new Set(prompts.map((prompt) => prompt.id)))
      emitQueue(id)
    }

    while (true) {
      // A stop that arrived during a pause, a tool or the summary has nothing left to ask
      if (controller.signal.aborted) {
        break
      }

      // `text` spans the whole reply, but a Stop hook asks about the turn that just ended
      const roundStartAt = reply.text().length

      if (!(await runBudget.checkRound())) {
        break
      }

      // The estimate is anchored on the last usage the provider reported, a round behind by now:
      // measure what this run appended, and make room before asking again
      if (runBudget.rounds() > 0) {
        room.reestimate()

        await room.makeRoom()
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
      streaming = { text: '', since: Date.now() }
      const stream = models.streamSimple(requestModel, context, options)
      const round = createModelRound({
        controller,
        startedAt: requestedAt,
        hooks: {
          text: (delta) => {
            if (streaming) {
              streaming.text += delta
            }

            reply.appendText(delta)
          },
          thinkingDelta: reply.appendThinking,
          thinkingElapsed: (durationMs) =>
            reply.commit(withThinkingDuration(reply.parts(), durationMs)),
          thinkingEnd: (input) => reply.commit(withThinkingEnd(reply.parts(), input)),
          toolCall: (call) =>
            reply.commit(
              withToolCall(
                reply.parts(),
                call,
                call.name === 'bash' ? hostEnvironmentOf(host) : undefined,
              ),
            ),
          flushDeltas: reply.flush,
        },
      })

      run.round = round
      let roundResult: ModelRoundResult

      try {
        roundResult = await round.read(stream)
      } finally {
        run.round = undefined
        // The round owns the row from here: whatever happens next replaces or discards its partial
        streaming = undefined
      }

      const current = roundResult.message
      const calls = roundResult.calls

      if (roundResult.firstTokenMs !== undefined) {
        ttftMs ??= roundResult.firstTokenMs
      }

      // Counted before the retry check: a failed request was still billed for its prompt, while one
      // that reported no prompt never reached the model.
      const textOutput = Math.max(0, current.usage.output - (current.usage.imageOutput ?? 0))
      const unstreamedReasoning = roundResult.streamedThinking ? 0 : (current.usage.reasoning ?? 0)
      const decodeTokens = Math.max(0, textOutput - unstreamedReasoning)
      const decodeMs = roundResult.decodeMs
      const hasDecode = roundResult.deltaCount >= 2 && decodeMs >= 10 && decodeTokens > 0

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
      if (
        !room.takeCompactionFresh() &&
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
            isRecoverableLength(current, model.maxTokens))
        ) {
          // The round is discarded: its partial must not stay on the row as an interrupted answer
          storeSent()

          if ((await room.compactNow()).status === 'compacted') {
            overflowRetried = true
            recordedText = reply.text().length
            dropPendingOutputImages()
            continue
          }
        }

        // A steer that arrived while the answer streamed joins this reply instead of ending it, so
        // the Stop hook does not see a finished reply
        if (!controller.signal.aborted && pendingSteers().length > 0) {
          await appendOutputImages()

          const steers = pendingSteers()

          if (steers.length > 0) {
            record(forModel(current))
            recordedText = reply.text().length
            finalRecorded = false
            final = undefined
            absorbSteers(steers)
            continue
          }
        }

        if (!controller.signal.aborted && stopBlocks < 3) {
          let stop

          if (isChild) {
            stop = await dispatch(
              'SubagentStop',
              {
                hook_event_name: 'SubagentStop',
                agent_id: id,
                agent_type: subagentType,
                pilot_agent_name: subagentLabel,
                stop_hook_active: stopBlocks > 0,
                last_assistant_message: reply.text().slice(roundStartAt),
              },
              runHookCtx(controller.signal, roots, host.cwd),
            )
          } else {
            stop = await dispatch(
              'Stop',
              {
                stop_hook_active: stopBlocks > 0,
                last_assistant_message: reply.text().slice(roundStartAt),
              },
              runHookCtx(controller.signal, roots, host.cwd),
            )
          }
          const feedback = [stop.blockReason, ...stop.additionalContext]
            .filter(Boolean)
            .join('\n\n')

          if (feedback && !stop.stop) {
            stopBlocks += 1
            record(forModel(current))
            recordedText = reply.text().length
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
        finalRecorded = false
        break
      }

      await appendOutputImages()
      final = current
      record(forModel(current))
      recordedText = reply.text().length
      finalRecorded = true

      // A batch goes in whole or not at all: half a batch is not a valid transcript
      if (!(await runBudget.admitCalls(calls.length))) {
        break
      }

      // The calls reach the row before the first one runs, so a crash leaves them waiting there
      storeSent()

      const roundOutcome = await toolRound.run(calls)

      // The round is closed: what it sent is on the row before the request that needs it is built
      runBudget.doneRound()

      if (storeSent()) {
        clearToolIntents(runId)
      }

      room.reestimate()
      room.maybeStartBackground()

      // A steer queued during this round takes over here: the reply continues with it before the
      // next request instead of ending at this boundary
      if (!controller.signal.aborted) {
        const steers = pendingSteers()

        if (steers.length > 0) {
          final = undefined
          finalRecorded = false
          absorbSteers(steers)
          continue
        }

        if (roundOutcome.terminate) {
          terminatedByTool = true
          final = undefined
          finalRecorded = false
          break
        }
      }
    }

    room.flushBackground()
  } catch (error) {
    abortBackgroundCompaction(id)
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
  reply.flush()

  // A script cut off by the stop may still have a call queued for the end of the tick
  reply.flushNestedShows()

  const closed = reply.closeOpenTools()

  // The model is done; the file checkpoint and the row write still run below, but the window stops
  // its clock here and holds the number the footer will show.
  run.durationMs = durationMs
  emitRun(session.id)

  // The stream can end before its final message carries the words written since the previous round:
  // keep that tail in the transcript so a continue reads the half-written answer instead of an empty one.
  const trailingText = reply.text().slice(recordedText)

  if (trailingText && (finalRecorded || !final?.content.length)) {
    sent.push({ message: abortedAssistantOf(trailingText, Date.now()) })
  }

  const finished = await finishTurn({
    session,
    runId,
    run,
    signal: controller.signal,
    providerId: provider.id,
    final,
    finalRecorded,
    reply,
    closed,
    sent,
    earlierTranscript,
    turn,
    durationMs,
    responseMs,
    ttftMs,
    measuredFinal,
    totals,
    fixedPromptTokens,
    requests,
    detail,
    limitStop: runBudget.stopReason(),
    terminatedByTool,
    droppedImages: outputImages.dropped,
    hookCtx: () => hookCtx(id, controller.signal, roots, cwd, session.effort),
    isViewed: () => isBeingViewed(id),
    settle,
  })

  // Chips are proposed after the reply is on screen, outside its transcript and tool budget
  if (!session.parentSessionId) {
    scheduleFollowUps({
      session,
      runId,
      run,
      reply,
      providers,
      provider,
      runtime: opened,
      outcome: finished.outcome,
      error: finished.error,
      content: finished.content,
    })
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
  /** `append` for a new prompt; `reopen` hides a trailing reply row; `reset` replaces the transcript. */
  transcript: 'append' | 'reopen' | 'reset' = 'reset',
): void => {
  const replyId = replyMessageIdOf(runId)

  if (replyId) {
    run.replyId = replyId
  }

  const runtime = runtimeOf(session.id)

  runtime.error = undefined
  // The user moved on; a proposal for the previous reply is no longer wanted
  runtime.suggestion?.abort()
  run.startedAt = Date.now()
  run.startedPerf = performance.now()

  if (transcript === 'reset') {
    emitMessagesReset(session)
  } else if (transcript === 'reopen') {
    if (replyId) {
      emitMessages(session.id, [{ op: 'remove', id: replyId }])
    }
  } else {
    const prompt = session.messages.at(-1)

    if (prompt?.role === 'user') {
      emitMessages(session.id, [{ op: 'append', message: messageRefOf(prompt) }])
    }
  }

  emitState(session)

  if (!session.parentSessionId) {
    broadcastSessions()
  }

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

    settle(readChatSession(session.id) ?? session, run, 'error', message)
  })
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
        const agent = await agentOf(session, roots)
        const skills = await skillsSnapshot(roots, agent).catch((): SkillsSnapshot => ({
          text: '',
          version: '',
        }))
        // Not stored: the following run builds the same text, and this one sends no prompt
        const prompt =
          readSessionSystemPrompt(session.id) ??
          (
            await composePrompt({
              blocks: readPromptBlocks(),
              roots,
              toolset,
              agent,
              model: promptModelOf(model, provider),
              skills,
              customPrompt: readCustomPrompt(),
              sessionId: session.id,
            })
          ).prompt
        const fixed: FixedTokens = {
          systemPrompt: estimateTextTokens(prompt),
          tools: estimateToolsTokens(toolset.tools),
        }
        const pruneBefore = readSessionPruneBefore(session.id)
        // The same bytes the run sends, boundary included: the estimate has to describe them
        const replay = contextMessages(session, provider, Number.POSITIVE_INFINITY, pruneBefore)
        const updates = readPromptUpdate(session.id)

        return {
          session,
          provider,
          models,
          model,
          systemPrompt: prompt,
          tools: toolset.tools,
          fixed,
          budget: budgetOfSession(model),
          signal: controller.signal,
          pruneBefore,
          estimateBefore: estimateContextTokensFromAnchor(
            updates ? [...replay, promptUpdateMessage(updates.text)] : replay,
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
