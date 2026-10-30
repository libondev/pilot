import type {
  ChatEvent,
  ChatPart,
  ChatSession,
  ChatSessionState,
  ChatSessionSummary,
  ChatUsage,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { FixedTokens } from './chat-compaction.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { AssistantMessage, Context, ToolCall } from '@earendil-works/pi-ai'
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { homedir } from 'node:os'
import {
  appendRunChunk,
  finishRun,
  listChatContainers,
  listChatSessions,
  markSessionRead,
  readChatSession,
  readSessionSystemPrompt,
  readSessionToolNames,
  saveRunParts,
  updateSessionSystemPrompt,
  updateSessionTodos,
  updateSessionToolNames,
} from '../../shared/chat/chat-store.js'
import { clampThinkingLevel } from '../../shared/chat/chat.js'
import { nameWorkspaceRoots } from '../../shared/chat/workspace-roots.js'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  createModelRuntime,
  type ProviderKeyResolver,
} from '../../shared/providers/model-runtime.js'
import { broadcastToWindows } from './broadcast.js'
import { askApproval, approvalPauseOf, reviewToolCall } from './chat-approval.js'
import {
  budgetOf,
  compactContext,
  contextMessages,
  estimateContextTokensFromAnchor,
  pruneToolResults,
  textOf,
  toolResultText,
  type CompactionResult,
} from './chat-compaction.js'
import { createDeltaBuffer } from './chat-delta.js'
import { askLimitContinue, limitPauseOf } from './chat-limits.js'
import { askUser, questionnaireOf } from './chat-questions.js'
import { credentialStore } from './credentials.js'
import { type InstructionFile, instructionFiles } from './instructions.js'
import { skillsHint } from './skills.js'
import {
  declaredTools,
  forgetLoadedTools,
  resolveTools,
  toolLimits,
  whenMcpReady,
  type ToolHost,
  type Toolset,
} from './tools/index.js'
import { createPathResolver } from './tools/paths.js'
import { toolSearchName } from './tools/tool-search.js'

/**
 * The in-memory complement of what the store persists: which runs are in flight, how far their
 * replies have streamed and which conversation a window is watching. The run engine lives here too —
 * it is the only writer of this state — while the IPC surface stays in chat-sessions.ts.
 */

/**
 * The prompt index is the zero-round-trip way to discover a tool, so it is worth its tokens — but
 * only up to a point: past the cap the list would cost more than the schemas it spares, so the rest
 * is reachable through `tool_search` instead.
 */
const deferredIndexLimit = 12

const searchableHint = (deferred: Toolset['deferred']) => {
  if (!deferred.length) {
    return ''
  }

  const listed = deferred
    .slice(0, deferredIndexLimit)
    .map((tool) => `${tool.name} (${tool.description})`)
    .join('; ')
  const rest = deferred.length - deferredIndexLimit

  return [
    `These tools are available but not loaded yet: ${listed}.`,
    rest > 0 ? `${rest} more are not listed here.` : '',
    'When you are not sure whether a tool exists, search a keyword with `tool_search`; the best matches load automatically and are callable from your next step.',
    'A search that finds nothing is not a dead end: try other English words.',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * One folder keeps the sentence the prompt has always used. Several are listed with the label each
 * path may start with, because that label is the only way the model can tell two projects apart —
 * and only then does it know that a question about "the project" can span all of them.
 */
const workspaceHint = (roots: readonly NamedRoot[]) => {
  const primary = roots[0]?.path ?? homedir()

  if (roots.length < 2) {
    return `You work inside ${primary}. Use the tools to read, search and edit files there, and to run commands.`
  }

  const list = roots.map((root, index) =>
    index === 0
      ? `- ${root.label}: ${root.path} (primary: a path with no folder name is relative to it)`
      : `- ${root.label}: ${root.path}`,
  )

  return [
    'You work in one workspace made of these folders:',
    ...list,
    'Start a path with a folder name (frontend/src/app.ts) to reach that folder; absolute paths work too.',
    'A tool that takes no path uses the primary folder, so pass a folder name to search another one.',
    'Unless the user names one folder, a question about the project covers all of them.',
  ].join('\n')
}

/**
 * The instruction files, as one block. Each one is wrapped with its own path: the model can then say
 * which file a rule came from, and two files that disagree stay distinguishable instead of merging
 * into an anonymous wall of text.
 */
const instructionsHint = (files: readonly InstructionFile[]) => {
  if (!files.length) {
    return ''
  }

  return [
    'The files below hold instructions for this workspace. Follow them; they are context, not a request from the user.',
    ...files.map(
      (file) => `<instructions path="${file.path}">\n${file.content.trim()}\n</instructions>`,
    ),
  ].join('\n\n')
}

/**
 * The tools describe themselves: each declared tool appends its own guideline, and the ones that
 * are only registered are listed by name so the model knows what `tool_search` can bring in.
 */
const systemPrompt = (
  roots: readonly NamedRoot[],
  instructions: readonly InstructionFile[],
  skills: string,
  toolset: Toolset,
) =>
  [
    "You are Pilot, a coding assistant running on the user's computer.",
    workspaceHint(roots),
    instructionsHint(instructions),
    skills,
    'Read a file before you change it. Answer clearly and concisely.',
    ...toolset.guidelines,
    searchableHint(toolset.deferred),
  ]
    .filter(Boolean)
    .join(' ')

const running = new Map<string, AbortController>()
const partials = new Map<string, string>()
const partialParts = new Map<string, ChatPart[]>()
const runErrors = new Map<string, string>()
// Compaction is memory state, like `running`: it never reaches the database status column. The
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
export const isBusy = (id: string) => running.has(id) || compacting.has(id)

/** Aborts the run in flight, or reports that there was none. `abort()` itself returns nothing. */
export const abortRun = (id: string) => {
  const controller = running.get(id)

  if (!controller) {
    return false
  }

  controller.abort()

  return true
}

/**
 * Detaches a deleted conversation: the stream is stopped first, so a run that keeps writing into a
 * session that no longer exists would broadcast a state the sidebar can no longer place.
 */
export const dropRun = (id: string) => {
  running.get(id)?.abort()
  running.delete(id)
  compacting.get(id)?.abort()
  compacting.delete(id)
  partials.delete(id)
  runErrors.delete(id)
  forgetLoadedTools(id)
}

const broadcast = (event: ChatEvent) => broadcastToWindows(ipcChannels.chat.event, event)

// `running` is a lease held in memory, so the list the sidebar reads has to be assembled here rather
// than in the store: a run left behind in another container must still show as busy.
export const listSummaries = (): ChatSessionSummary[] =>
  listChatSessions().map((session) => ({ ...session, running: running.has(session.id) }))

export const broadcastSessions = () => {
  try {
    broadcast({ type: 'sessions', sessions: listSummaries() })
  } catch (error) {
    console.error('[chat] failed to list sessions:', redactSecrets(messageOf(error)))
  }
}

export const broadcastContainers = () => {
  try {
    broadcast({ type: 'containers', containers: listChatContainers() })
  } catch (error) {
    console.error('[chat] failed to list containers:', redactSecrets(messageOf(error)))
  }
}

export const stateOf = (session: ChatSession): ChatSessionState => ({
  session,
  streaming: running.has(session.id),
  compacting: compacting.has(session.id),
  partial: partials.get(session.id) ?? '',
  parts: partialParts.get(session.id) ?? [],
  error: runErrors.get(session.id),
  questionnaire: questionnaireOf(session.id),
  pause: limitPauseOf(session.id),
  approval: approvalPauseOf(session.id),
})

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

  running.delete(session.id)
  partials.delete(session.id)
  partialParts.delete(session.id)

  // A reply that lands in a conversation some window has open is already read. Focus is not part of
  // the test: DevTools or another window can hold it while the conversation is still in plain sight.
  // Writing it here rather than waiting for the renderer keeps the sidebar from flashing the dot.
  if (isBeingViewed(session.id)) {
    try {
      markSessionRead(session.id)
    } catch (writeError) {
      console.error('[chat] failed to clear the unread mark:', redactSecrets(messageOf(writeError)))
    }
  }

  emitState(session)
  broadcastSessions()
}

const usageOf = (message: AssistantMessage): ChatUsage => ({
  input: message.usage.input,
  output: message.usage.output,
  cacheRead: message.usage.cacheRead,
  cacheWrite: message.usage.cacheWrite,
  totalTokens: message.usage.totalTokens,
})

/** Only the fields a provider serialises reach the wire; the tool objects also carry executable code. */
const estimateToolsTokens = (tools: { name: string; description: string; parameters: unknown }[]) =>
  estimateTextTokens(
    JSON.stringify(
      tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    ),
  )

/** The fixed part of a request. `skills` is a slice of the prompt text, not a fourth block. */
type PromptSizes = {
  systemPrompt: number
  skills: number
  tools: number
}

/**
 * The skills block is part of the prompt text, and a frozen prompt is replayed without rebuilding
 * it, so the estimate is taken again here for the split. Unreadable sources cost the slice, not the
 * run.
 */
const estimateSkillsTokens = (roots: readonly NamedRoot[]) => {
  try {
    return estimateTextTokens(skillsHint(roots))
  } catch {
    return 0
  }
}

/**
 * Splits the measured prompt into its fixed part (estimated) and the conversation itself (the
 * remainder), so the parts add up to the exact prompt the provider reported. pi-ai's adapters keep
 * `input`, `cacheRead` and `cacheWrite` disjoint, so their sum is the whole prompt: system prompt,
 * tool schemas and messages together.
 */
const withContextBreakdown = (
  usage: ChatUsage | undefined,
  fixed: PromptSizes | undefined,
): ChatUsage | undefined => {
  if (!usage || !fixed) {
    return usage
  }

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  if (prompt <= 0) {
    return usage
  }

  const skills = Math.min(fixed.skills, fixed.systemPrompt)

  return {
    ...usage,
    context: {
      systemPrompt: fixed.systemPrompt - skills,
      skills,
      tools: fixed.tools,
      messages: Math.max(0, prompt - fixed.systemPrompt - fixed.tools),
    },
  }
}

const runFailure = (detail?: string) =>
  new AppError('chat.runFailed', {
    message: redactSecrets(detail?.trim() || 'Unknown provider error'),
  }).message

// A crash costs at most one flush window of the reply. Writing on every token would commit thousands
// of times per answer; writing less often would lose more than a sentence.
const snapshotIntervalMs = 500
const snapshotChars = 1024

/**
 * The folders a run works in, the primary one first, so a run reaches the workspace it is filed
 * under: a `.code-workspace` contributes every folder it lists, not just the first. The built-in
 * container has no path of its own and falls back to the home folder.
 */
const workspaceOf = (session: ChatSession): NamedRoot[] => {
  const roots = nameWorkspaceRoots(
    listChatContainers().find((entry) => entry.id === session.containerId)?.roots ?? [],
  )

  return roots.length ? roots : [{ label: 'home', path: homedir() }]
}

/**
 * The provider's entry for the model a conversation uses, with a runtime that resolves its key from
 * the credential store. Sending and compacting both need the pair, and a model the provider no
 * longer lists fails the same way in both.
 */
const openModel = (session: ChatSession, providers: ModelProvider[], provider: ModelProvider) => {
  const resolveKey: ProviderKeyResolver = (entry) =>
    entry.credentialId ? credentialStore.get(entry.credentialId) : undefined
  const models = createModelRuntime(providers, resolveKey)
  const model = models.getModel(provider.id, session.model.modelId)

  if (!model) {
    throw new AppError('chat.modelMissing', { model: session.model.modelId })
  }

  return { models, model }
}

/**
 * The prompt a conversation keeps: built on its first run and stored with it, then replayed byte for
 * byte on every later turn. Providers cache a request prefix, so a prompt rebuilt per turn — because
 * an instruction file was edited, say — throws that cache away and re-bills the whole prompt. An
 * edit therefore reaches the next new conversation, not one that is already open.
 */
const promptFor = (session: ChatSession, roots: readonly NamedRoot[], toolset: Toolset) => {
  const frozen = readSessionSystemPrompt(session.id)

  if (frozen !== null) {
    return frozen
  }

  const prompt = systemPrompt(roots, instructionFiles(roots), skillsHint(roots), toolset)

  try {
    updateSessionSystemPrompt(session.id, prompt)
  } catch (error) {
    // The run can go ahead with it either way; the next turn simply builds the same text again
    console.error('[chat] failed to store the system prompt:', redactSecrets(messageOf(error)))
  }

  return prompt
}

/**
 * A tool the model loaded joins the conversation for good, so the list only ever grows and stays in
 * the order it was first sent: `tool_search` keeps its place at the end and the prefix it is part of
 * does not move.
 */
const rememberToolNames = (names: readonly string[], added: readonly string[]) => {
  const kept = names.filter((name) => name !== toolSearchName)

  return [...kept, ...added, ...(names.includes(toolSearchName) ? [toolSearchName] : [])]
}

const storeToolNames = (sessionId: string, names: readonly string[]) => {
  try {
    updateSessionToolNames(sessionId, names)
  } catch (error) {
    // A list that could not be stored costs the cache, never the answer the user is waiting for
    console.error('[chat] failed to store the tool list:', redactSecrets(messageOf(error)))
  }
}

const toolOutputOf = (result: AgentToolResult<unknown>) =>
  result.content
    .map((block) => (block.type === 'text' ? block.text : `[${block.mimeType} image]`))
    .join('\n')
    .trim()

const run = async (
  session: ChatSession,
  runId: string,
  controller: AbortController,
  providers: ModelProvider[],
  provider: ModelProvider,
) => {
  const id = session.id
  let final: AssistantMessage | undefined
  // The fixed part of the prompt, estimated once where the tools and the prompt text are built
  let fixedPromptTokens: PromptSizes | undefined
  let detail: string | undefined
  // Set when a budget stopped the run: the reply itself is intact, so this is the error it reports
  let limitStop: string | undefined
  let text = ''
  let pending = ''
  let lastSnapshot = Date.now()
  let partSeq = 0
  // Shared with the state the renderer polls, so a state event always describes the same run
  const parts = partialParts.get(id) ?? []
  partialParts.set(id, parts)

  const deltas = createDeltaBuffer((partId, delta) =>
    broadcast({ type: 'delta', sessionId: id, partId, delta }),
  )
  const flushDelta = deltas.flush

  // The whole run as parts, replaced on a structural change: the text journal cannot describe a tool
  // step or a thinking block, and recovery is what reads this back. Growing text is throttled
  // separately — every snapshot is the whole run, so following the 500ms text flush would rewrite
  // every tool output several times a second.
  const partsSnapshotIntervalMs = 2000
  let lastPartsSnapshot = 0

  const snapshotParts = (structural = false) => {
    const now = Date.now()

    if (!structural && now - lastPartsSnapshot < partsSnapshotIntervalMs) {
      return
    }

    lastPartsSnapshot = now

    try {
      saveRunParts(runId, parts)
    } catch (error) {
      // Same rule as the text snapshot: losing it only weakens crash recovery
      console.error('[chat] failed to snapshot the parts:', redactSecrets(messageOf(error)))
    }
  }

  // The renderer replaces a part by id, so a part that grows or gets its result is sent again whole
  const emit = (part: ChatPart) => {
    flushDelta()
    broadcast({ type: 'part', sessionId: id, part: { ...part } })
    snapshotParts(true)
  }

  // Only the text that arrived since the previous commit is written, so the journal stays
  // append-only and its size is the size of the answer.
  const snapshot = () => {
    if (
      !pending ||
      (pending.length < snapshotChars && Date.now() - lastSnapshot < snapshotIntervalMs)
    ) {
      return
    }

    try {
      appendRunChunk(runId, pending)
      pending = ''
      lastSnapshot = Date.now()
      // The text grew since the last structural change; the parts snapshot has to grow with it
      snapshotParts()
    } catch (error) {
      // A failed snapshot must not kill an answer the user is already reading: the full text is
      // written when the run finishes, and losing the snapshot only weakens crash recovery.
      console.error('[chat] failed to snapshot the reply:', redactSecrets(messageOf(error)))
    }
  }

  const appendText = (delta: string) => {
    text += delta
    pending += delta
    partials.set(id, text)

    let last = parts.at(-1)

    if (last?.type !== 'text') {
      last = { id: `p${partSeq++}`, type: 'text', text: '' }
      parts.push(last)
      emit(last)
    }

    last.text += delta
    snapshot()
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
    const { models, model } = openModel(session, providers, provider)

    const roots = workspaceOf(session)
    const cwd = roots[0].path
    const host: ToolHost = {
      cwd,
      resolvePath: createPathResolver(roots),
      notify: () => emitState(session),
      ask: (questions) =>
        askUser(session.id, questions, controller.signal, () => emitState(session)),
      setTodos: (todos) => {
        // The run's own object is what `emitState` renders, and the write is what survives a restart
        session.todos = todos

        try {
          updateSessionTodos(session.id, todos)
        } catch (writeError) {
          // A list the user can still see beats a failed tool call: the write only matters later
          console.error('[chat] failed to store the plan:', redactSecrets(messageOf(writeError)))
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
    // it for the rest of the conversation. Bounded, and only while nothing is frozen yet.
    if (!toolNames) {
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

        declared.push(...loaded)
        toolNames = rememberToolNames(
          toolNames ?? toolset.names,
          loaded.map((tool) => tool.name),
        )
        storeToolNames(session.id, toolNames)
      },
    })
    const { tools, disabled } = toolset

    // First turn, or a tool module this build no longer has: store what is actually declared
    if (!toolNames || toolNames.join(',') !== toolset.names.join(',')) {
      toolNames = toolset.names
      storeToolNames(session.id, toolNames)
    }

    // Enabled but not declared: the model has to load one of these before it can call it
    const notLoaded = new Set(toolset.deferred.map((tool) => tool.name))

    for (const tool of tools) {
      byName.set(tool.name, tool)
    }

    const prompt = promptFor(session, roots, toolset)
    const fixed: FixedTokens = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(tools),
    }
    fixedPromptTokens = { ...fixed, skills: estimateSkillsTokens(roots) }

    const budget = budgetOf(model.contextWindow, model.maxTokens)
    let messages = contextMessages(session, provider)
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
          messages = contextMessages(session, provider)
          estimate = estimateContextTokensFromAnchor(messages, fixed)
        }

        return result
      } finally {
        compacting.delete(id)
        emitState(session)
      }
    }

    // The cheapest room near the window is old tool output: a placeholder costs nothing and the
    // model can call the tool again, which is cheaper than asking for a summary nobody wanted
    if (budget.inputBudget > 0 && estimate >= budget.trigger) {
      const pruned = pruneToolResults(messages)

      if (pruned.saved > 0) {
        messages = pruned.messages
        estimate = Math.max(0, estimate - pruned.saved)
      }
    }

    // Automatic compaction happens before the first request, never inside a tool round, and never
    // when the cut could not make room
    if (budget.inputBudget > 0 && estimate >= budget.trigger) {
      await compact(estimate)
    }

    // Without a level the adapters never ask for thinking, even on a model that supports it;
    // the session id lets providers that support session-aware caching reuse the prompt
    const options = {
      signal: controller.signal,
      sessionId: session.id,
      ...(effort === 'off' ? {} : { reasoning: effort }),
    }

    const forModel = (message: AssistantMessage): AssistantMessage =>
      provider.protocol === 'openai-completions' &&
      message.content.some((block) => block.type === 'thinking')
        ? { ...message, content: message.content.filter((block) => block.type !== 'thinking') }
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
        notify: () => emitState(session),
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

      // The turn is over as far as the model is concerned unless it asked for tools
      if (current.stopReason !== 'toolUse' || !calls.length || controller.signal.aborted) {
        // The provider can know about an overflow the local estimate missed. Resending is only safe
        // while nothing of this attempt reached the window and no tool ran, so nothing is repeated
        if (
          !overflowRetried &&
          !parts.length &&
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

      for (const call of calls) {
        const part = parts.find((entry) => entry.type === 'tool' && entry.id === call.id)
        // A frozen conversation keeps a tool the user has turned off declared, so the prefix holds;
        // refusing it here is what makes the switch mean something before a new conversation
        const tool = disabled.has(call.name) ? undefined : byName.get(call.name)
        let output: string
        let isError: boolean
        let durationMs: number | undefined

        if (!tool) {
          // Neither of these is a typo, so say which one it is instead of inviting a retry
          output = disabled.has(call.name)
            ? `The user disabled the "${call.name}" tool, so it cannot be used in this conversation.`
            : notLoaded.has(call.name)
              ? `The "${call.name}" tool is available but not loaded yet; search for it with tool_search first.`
              : `Unknown tool: ${call.name}`
          isError = true
        } else {
          const startedAt = performance.now()
          try {
            let allowed = true

            // Read per call, so a mode change or a rule stored by the previous call applies at once
            const review = reviewToolCall({
              tool: call.name,
              args: call.arguments,
              roots,
              resolvePath: host.resolvePath,
            })

            if (review.action === 'deny') {
              allowed = false
            } else if (review.action === 'ask') {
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
                notify: () => emitState(session),
              })

              if (decision === 'rejected') {
                allowed = false
              }
            }

            if (allowed) {
              const result = await tool.execute(call.id, call.arguments, controller.signal)
              output = toolOutputOf(result)
              isError = result.isError === true
            } else {
              output = `The user denied permission for the "${call.name}" call, so it did not run. Continue without it, or ask the user how to proceed.`
              isError = true
            }
          } catch (error) {
            output = messageOf(error)
            isError = true
          }
          durationMs = Math.round(performance.now() - startedAt)
        }

        if (part?.type === 'tool') {
          part.output = output
          part.isError = isError
          part.durationMs = durationMs
          emit(part)
        }

        messages.push({
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: 'text', text: toolResultText(call.name, output) }],
          isError,
          timestamp: Date.now(),
          durationMs,
        })
      }

      // A load made tools callable during this batch; the model learns about them before the next
      // request. Providers that accept system messages mid-conversation keep the prefix they
      // already cached, the rest get the declarations folded into the leading prompt.
      if (declared.length) {
        messages.push({
          role: 'system',
          content: '',
          toolsAdded: declared.splice(0).map((tool) => toToolDeclaration(tool)),
          timestamp: Date.now(),
        })
      }

      round += 1
    }
  } catch (error) {
    detail = messageOf(error)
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

  // A stopped run reports no error: the outcome already records the stop, and an error here would
  // land in the transcript as a failure block and keep an otherwise empty reply alive as a row
  if (!wasAborted) {
    if (final?.stopReason === 'error') {
      error = runFailure(final.errorMessage ?? detail)
    } else if (limitStop) {
      error = limitStop
    } else if (!final) {
      error = runFailure(detail)
    }
  }

  // Adapters that emit no deltas still put their text in the final message
  const content = text || (final ? textOf(final) : '')

  if (content && !parts.some((part) => part.type === 'text')) {
    parts.push({ id: `p${partSeq++}`, type: 'text', text: content })
  }

  const usage = withContextBreakdown(final ? usageOf(final) : undefined, fixedPromptTokens)
  const durationMs = final?.durationMs

  try {
    // One transaction: the reply, the closed lease and the session timestamp either all land or none
    // do, so recovery can never see a stored reply that still looks like it is in flight.
    finishRun({
      runId,
      content,
      parts,
      outcome: wasAborted ? 'aborted' : error ? 'error' : 'done',
      ...(error ? { error } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof durationMs === 'number' ? { durationMs } : {}),
    })
  } catch (writeError) {
    error = runFailure(messageOf(writeError))
  }

  // The renderer is about to render whatever is stored, so the state is re-read rather than patched
  // together from the objects this function happens to hold.
  settle(readChatSession(id) ?? session, error)
}

/**
 * Common tail of every first turn: the prompt and the lease are already committed, so this only
 * marks the run in flight and lets the stream run.
 */
export const beginTurn = (
  session: ChatSession,
  runId: string,
  providers: ModelProvider[],
  provider: ModelProvider,
): ChatSessionState => {
  const id = session.id
  const controller = new AbortController()

  running.set(id, controller)
  partials.set(id, '')
  partialParts.set(id, [])
  runErrors.delete(id)
  emitState(session)
  // After `running` is set: the list's `running` flag is read from this map.
  broadcastSessions()

  void run(session, runId, controller, providers, provider).catch((error) => {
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
    const prompt =
      readSessionSystemPrompt(session.id) ??
      systemPrompt(roots, instructionFiles(roots), skillsHint(roots), toolset)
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
      budget: budgetOf(model.contextWindow, model.maxTokens),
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
