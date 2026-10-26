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
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type {
  AssistantMessage,
  Context,
  JsonObject,
  Message,
  TextContent,
  ToolCall,
  ToolResultMessage,
} from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { createHash } from 'node:crypto'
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
import { askUser, questionnaireOf } from './chat-questions.js'
import { credentialStore } from './credentials.js'
import { type InstructionFile, instructionFiles } from './instructions.js'
import {
  declaredTools,
  forgetLoadedTools,
  resolveTools,
  type ToolHost,
  type Toolset,
} from './tools/index.js'
import { loadToolsName } from './tools/load-tools.js'
import { createPathResolver } from './tools/paths.js'

/**
 * The in-memory complement of what the store persists: which runs are in flight, how far their
 * replies have streamed and which conversation a window is watching. The run engine lives here too —
 * it is the only writer of this state — while the IPC surface stays in chat-sessions.ts.
 */

/**
 * The prompt index is the zero-round-trip way to discover a tool, so it is worth its tokens — but
 * only up to a point: past the cap the list would cost more than the schemas it spares, so the rest
 * is reachable through `loadTools` instead.
 */
const deferredIndexLimit = 12

const loadableHint = (deferred: Toolset['deferred']) => {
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
    rest > 0 ? `${rest} more can be loaded; call loadTools without names to list them.` : '',
    'Call loadTools with their names to use them.',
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
 * are only registered are listed by name so the model knows what `loadTools` can bring in.
 */
const systemPrompt = (
  roots: readonly NamedRoot[],
  instructions: readonly InstructionFile[],
  toolset: Toolset,
) =>
  [
    "You are Pilot, a coding assistant running on the user's computer.",
    workspaceHint(roots),
    instructionsHint(instructions),
    'Read a file before you change it. Answer clearly and concisely.',
    ...toolset.guidelines,
    loadableHint(toolset.deferred),
  ]
    .filter(Boolean)
    .join(' ')

const running = new Map<string, AbortController>()
const partials = new Map<string, string>()
const partialParts = new Map<string, ChatPart[]>()
const runErrors = new Map<string, string>()
// The conversation a window is showing. Only needed to tell a reply the user watched from one they
// did not, and the app has a single window, so one value is enough.
let activeSessionId: string | null = null

export const setActiveSession = (id: string | null) => {
  activeSessionId = id
}

export const isRunning = (id: string) => running.has(id)

/** Aborts the run in flight, or reports that there was none. */
export const abortRun = (id: string) => Boolean(running.get(id)?.abort())

/**
 * Detaches a deleted conversation: the stream is stopped first, so a run that keeps writing into a
 * session that no longer exists would broadcast a state the sidebar can no longer place.
 */
export const dropRun = (id: string) => {
  running.get(id)?.abort()
  running.delete(id)
  partials.delete(id)
  runErrors.delete(id)
  forgetLoadedTools(id)
}

const broadcast = (event: ChatEvent) => broadcastToWindows(ipcChannels.chat.event, event)

// `running` is a lease held in memory, so the list the sidebar reads has to be assembled here rather
// than in the store: a run left behind in another container must still show as busy.
export const listSummaries = (): ChatSessionSummary[] =>
  listChatSessions().map((session): ChatSessionSummary => ({
    ...session,
    status: running.has(session.id) ? 'running' : session.status,
  }))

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
  session: withHistoricalBreakdown(session),
  streaming: running.has(session.id),
  partial: partials.get(session.id) ?? '',
  parts: partialParts.get(session.id) ?? [],
  error: runErrors.get(session.id),
  questionnaire: questionnaireOf(session.id),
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

  // A reply that lands in the conversation the user has open is already read. Focus is not part of
  // the test: DevTools or another window can hold it while the conversation is still in plain sight.
  // Writing it here rather than waiting for the renderer keeps the sidebar from flashing the dot.
  if (activeSessionId === session.id) {
    try {
      markSessionRead(session.id)
    } catch (writeError) {
      console.error('[chat] failed to clear the unread mark:', redactSecrets(messageOf(writeError)))
    }
  }

  emitState(session)
  broadcastSessions()
}

const zeroUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
})

const toolArguments = (input: string): JsonObject => {
  try {
    const parsed: unknown = JSON.parse(input)

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : {}
  } catch {
    return {}
  }
}

/**
 * Tool calls are replayed with their results, otherwise the model would see its own calls as
 * unanswered and repeat them. Thinking is dropped: without the provider's signature it is either
 * rejected (Anthropic) or billed again for nothing.
 */
const toPiMessages = (session: ChatSession, provider: ModelProvider): Message[] => {
  const messages: Message[] = []

  for (const message of session.messages) {
    const timestamp = Date.parse(message.createdAt) || Date.now()

    if (message.role === 'user') {
      messages.push({ role: 'user', content: message.content, timestamp })
      continue
    }

    if (message.error || message.interrupted || !message.content) {
      continue
    }

    const content: (TextContent | ToolCall)[] = []
    const results: ToolResultMessage[] = []

    for (const part of message.parts ?? []) {
      if (part.type === 'text' && part.text) {
        content.push({ type: 'text', text: part.text })
        continue
      }

      // A call whose tool never returned has no result to replay and would only confuse the model
      if (part.type === 'tool' && part.output !== undefined) {
        content.push({
          type: 'toolCall',
          id: part.id,
          name: part.name,
          arguments: toolArguments(part.input),
        })
        results.push({
          role: 'toolResult',
          toolCallId: part.id,
          toolName: part.name,
          content: [{ type: 'text', text: part.output }],
          isError: part.isError === true,
          timestamp,
        })
      }
    }

    if (!content.length) {
      content.push({ type: 'text', text: message.content })
    }

    messages.push({
      role: 'assistant',
      content,
      api: provider.protocol,
      provider: provider.id,
      model: session.model.modelId,
      usage: zeroUsage(),
      stopReason: results.length ? 'toolUse' : 'stop',
      timestamp,
    })
    messages.push(...results)
  }

  return messages
}

const textOf = (message: AssistantMessage) => {
  let text = ''

  for (const block of message.content) {
    if (block.type === 'text') {
      text += block.text
    }
  }

  return text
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

/**
 * Splits the measured prompt into its fixed part (estimated) and the conversation itself (the
 * remainder), so the parts add up to the exact prompt the provider reported. pi-ai's adapters keep
 * `input`, `cacheRead` and `cacheWrite` disjoint, so their sum is the whole prompt: system prompt,
 * tool schemas and messages together.
 */
const withContextBreakdown = (
  usage: ChatUsage | undefined,
  fixed: { systemPrompt: number; tools: number } | undefined,
): ChatUsage | undefined => {
  if (!usage || !fixed) {
    return usage
  }

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  if (prompt <= 0) {
    return usage
  }

  return {
    ...usage,
    context: {
      systemPrompt: fixed.systemPrompt,
      tools: fixed.tools,
      messages: Math.max(0, prompt - fixed.systemPrompt - fixed.tools),
    },
  }
}

/**
 * The fixed part is a pure function of the workspace, *the enabled tools* and the prompt: the
 * toggles change both the declarations and the guidelines, and a frozen prompt can differ between
 * two conversations in the same folder. All three are therefore in the key, or a conversation would
 * keep reporting the size of a prompt or a tool set it no longer uses. The prompt is hashed rather
 * than spelled out, because an instruction file can be long.
 */
const fixedPromptCache = new Map<string, { systemPrompt: number; tools: number }>()

const promptSignature = (prompt: string) =>
  createHash('sha256').update(prompt).digest('hex').slice(0, 16)

const fixedPromptTokensFor = (session: ChatSession, roots: readonly NamedRoot[]) => {
  // Measured against the declarations this conversation actually sends, not the current settings
  const tools = declaredTools(roots, session.id, readSessionToolNames(session.id) ?? undefined)
  const prompt =
    readSessionSystemPrompt(session.id) ?? systemPrompt(roots, instructionFiles(roots), tools)
  // The declared names cover the toggles, the lazy switch and what this conversation loaded; the
  // deferred ones matter too, because the prompt indexes them
  const deferred = tools.deferred.map((tool) => tool.name).join(',')
  const workspace = roots.map((root) => `${root.label}=${root.path}`).join('\n')
  const key = `${workspace}\u0000${tools.names.join(',')}\u0000${deferred}\u0000${promptSignature(prompt)}`
  let fixed = fixedPromptCache.get(key)

  if (!fixed) {
    fixed = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(tools.tools),
    }
    fixedPromptCache.set(key, fixed)
  }

  return fixed
}

/**
 * Replies stored before the split was tracked never learned their breakdown, but their measured
 * usage survives: estimating the same fixed parts again on read fills the history in without
 * re-running it. A reply that already carries one keeps what its own run recorded.
 */
const withHistoricalBreakdown = (session: ChatSession): ChatSession => {
  const fixed = fixedPromptTokensFor(session, workspaceOf(session))

  return {
    ...session,
    messages: session.messages.map((message) =>
      message.usage && !message.usage.context
        ? { ...message, usage: withContextBreakdown(message.usage, fixed) }
        : message,
    ),
  }
}

const runFailure = (detail?: string) =>
  new AppError('chat.runFailed', {
    message: redactSecrets(detail?.trim() || 'Unknown provider error'),
  }).message

const aborted = () => new AppError('chat.aborted').message

// A crash costs at most one flush window of the reply. Writing on every token would commit thousands
// of times per answer; writing less often would lose more than a sentence.
const snapshotIntervalMs = 500
const snapshotChars = 1024

/** A model that keeps calling tools must not keep the turn open forever. */
const maxToolRounds = 24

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

  const prompt = systemPrompt(roots, instructionFiles(roots), toolset)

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
 * the order it was first sent: `loadTools` keeps its place at the end and the prefix it is part of
 * does not move.
 */
const rememberToolNames = (names: readonly string[], added: readonly string[]) => {
  const kept = names.filter((name) => name !== loadToolsName)

  return [...kept, ...added, ...(names.includes(loadToolsName) ? [loadToolsName] : [])]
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
  let fixedPromptTokens: { systemPrompt: number; tools: number } | undefined
  let detail: string | undefined
  let text = ''
  let pending = ''
  let lastSnapshot = Date.now()
  let partSeq = 0
  // Shared with the state the renderer polls, so a state event always describes the same run
  const parts = partialParts.get(id) ?? []
  partialParts.set(id, parts)

  // The renderer replaces a part by id, so a part that grows or gets its result is sent again whole
  const emit = (part: ChatPart) => broadcast({ type: 'part', sessionId: id, part: { ...part } })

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
    broadcast({ type: 'delta', sessionId: id, partId: last.id, delta })
  }

  const appendThinking = (delta: string, part: ChatPart) => {
    if (part.type !== 'thinking') {
      return
    }

    part.text += delta
    broadcast({ type: 'delta', sessionId: id, partId: part.id, delta })
  }

  try {
    const resolveKey: ProviderKeyResolver = (entry) =>
      entry.credentialId ? credentialStore.get(entry.credentialId) : undefined
    // A session can carry a level its model no longer offers; the request follows the curated list,
    // so the wire value stays what the effort slider is showing. `off` is only in that list when
    // the model itself declares it, so the others clamp it to their lowest stop.
    const declaredLevels =
      provider.models.find((entry) => entry.id === session.model.modelId)?.thinkingLevels ?? []
    const effort = clampThinkingLevel(session.effort, declaredLevels)
    const models = createModelRuntime(providers, resolveKey)
    const model = models.getModel(provider.id, session.model.modelId)

    if (!model) {
      throw new AppError('chat.modelMissing', { model: session.model.modelId })
    }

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
    const messages = toPiMessages(session, provider)
    // Executable calls, which grows when the model loads a tool mid-turn
    const byName = new Map<string, AgentTool<any>>()
    // Declarations still owed to the model. They are appended after a batch's tool results, so no
    // provider ever sees a system message wedged between a call and its result.
    const declared: AgentTool<any>[] = []
    // The declarations this conversation started with; null until this run decides and stores them
    let toolNames = readSessionToolNames(session.id)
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
    fixedPromptTokens = {
      systemPrompt: estimateTextTokens(prompt),
      tools: estimateToolsTokens(tools),
    }
    // Without a level the adapters never ask for thinking, even on a model that supports it;
    // the session id lets providers that support session-aware caching reuse the prompt
    const options = {
      signal: controller.signal,
      sessionId: session.id,
      ...(effort === 'off' ? {} : { reasoning: effort }),
    }

    for (let round = 0; round <= maxToolRounds; round += 1) {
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

      final = current

      // The turn is over as far as the model is concerned unless it asked for tools
      if (current.stopReason !== 'toolUse' || !calls.length || controller.signal.aborted) {
        break
      }

      messages.push(current)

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
              ? `The "${call.name}" tool is available but not loaded yet; call loadTools with its name first.`
              : `Unknown tool: ${call.name}`
          isError = true
        } else {
          const startedAt = performance.now()
          try {
            const result = await tool.execute(call.id, call.arguments, controller.signal)
            output = toolOutputOf(result)
            isError = result.isError === true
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
          content: [{ type: 'text', text: output }],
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
    }
  } catch (error) {
    detail = messageOf(error)
  }

  const wasAborted = controller.signal.aborted || final?.stopReason === 'aborted'
  let error: string | undefined

  if (wasAborted) {
    error = aborted()
  } else if (final?.stopReason === 'error') {
    error = runFailure(final.errorMessage ?? detail)
  } else if (!final) {
    error = runFailure(detail)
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
