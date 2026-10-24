import type {
  ChatContainer,
  ChatEvent,
  ChatModelRef,
  ChatPart,
  ChatSession,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ChatUsage,
  ModelCatalog,
} from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import type {
  AssistantMessage,
  Context,
  JsonObject,
  Message,
  TextContent,
  ToolCall,
  ToolResultMessage,
} from '@earendil-works/pi-ai'
import type { OpenDialogOptions } from 'electron'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { createCodingTools, createReadOnlyTools } from '@earendil-works/pi-coding-agent'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import {
  addChatContainer,
  appendRunChunk,
  archiveChatSession,
  beginRun,
  deleteChatSession,
  finishRun,
  listChatContainers,
  listChatSessions,
  markSessionRead,
  pruneChatDrafts,
  readChatDraft,
  readChatSession,
  recoverInterruptedRuns,
  removeChatContainer,
  renameChatContainer,
  renameChatSession,
  saveDraftModel,
  saveDraftText,
  startSession,
  updateSessionEffort,
  updateSessionModel,
} from '../../shared/chat/chat-store.js'
import { isChatThinkingLevel } from '../../shared/chat/chat.js'
import { canonicalPath, readWorkspaceRoots } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { CredentialError } from '../../shared/credentials/credential-store.js'
import { readModelProviders } from '../../shared/providers/model-providers.js'
import {
  createModelRuntime,
  defaultContextWindow,
  findProviderModel,
  type ProviderKeyResolver,
} from '../../shared/providers/model-runtime.js'
import { broadcastToWindows } from './broadcast.js'
import { credentialStore, withCredentialError } from './credentials.js'

const systemPrompt = (cwd: string) =>
  [
    "You are Pilot, a coding assistant running on the user's computer.",
    `You work inside ${cwd}. Use the tools to read, search and edit files there, and to run commands.`,
    'Read a file before you change it. Answer clearly and concisely.',
  ].join(' ')

const running = new Map<string, AbortController>()
const partials = new Map<string, string>()
const partialParts = new Map<string, ChatPart[]>()
const runErrors = new Map<string, string>()
// The conversation a window is showing. Only needed to tell a reply the user watched from one they
// did not, and the app has a single window, so one value is enough.
let activeSessionId: string | null = null

const broadcast = (event: ChatEvent) => broadcastToWindows('chat:event', event)

// `running` is a lease held in memory, so the list the sidebar reads has to be assembled here rather
// than in the store: a run left behind in another container must still show as busy.
const listSummaries = (): ChatSessionSummary[] =>
  listChatSessions().map((session): ChatSessionSummary => ({
    ...session,
    status: running.has(session.id) ? 'running' : session.status,
  }))

const broadcastSessions = () => {
  try {
    broadcast({ type: 'sessions', sessions: listSummaries() })
  } catch (error) {
    console.error('[chat] failed to list sessions:', redactSecrets(messageOf(error)))
  }
}

const broadcastContainers = () => {
  try {
    broadcast({ type: 'containers', containers: listChatContainers() })
  } catch (error) {
    console.error('[chat] failed to list containers:', redactSecrets(messageOf(error)))
  }
}

const stateOf = (session: ChatSession): ChatSessionState => ({
  session: withHistoricalBreakdown(session),
  streaming: running.has(session.id),
  partial: partials.get(session.id) ?? '',
  parts: partialParts.get(session.id) ?? [],
  error: runErrors.get(session.id) ?? null,
})

const emitState = (session: ChatSession) => {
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

const readSession = (id: string): ChatSession | undefined => {
  try {
    return readChatSession(id)
  } catch (error) {
    throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
  }
}

const load = (id: string): ChatSession => {
  const session = readSession(id)

  if (!session) {
    throw new AppError('chat.notFound')
  }

  return session
}

const keyError = (error: unknown, provider: ModelProvider) => {
  if (error instanceof CredentialError) {
    if (error.code === 'missing') {
      return new AppError('chat.keyMissing', { provider: provider.name })
    }

    if (error.code === 'unavailable') {
      return new AppError('credentials.unavailable')
    }
  }

  return new AppError('chat.keyUnreadable', { provider: provider.name })
}

const assertModel = (ref: ChatModelRef) => {
  const providers = readModelProviders()
  const found = findProviderModel(providers, ref)

  if (!found) {
    throw new AppError('chat.modelMissing', { model: ref.modelId })
  }

  if (found.provider.auth === 'api-key') {
    const credentialId = found.provider.credential

    // No `credential` means no key was ever saved for this provider; there is no other name to try.
    if (!credentialId) {
      throw new AppError('chat.keyMissing', { provider: found.provider.name })
    }

    try {
      credentialStore.get(credentialId)
    } catch (error) {
      throw keyError(error, found.provider)
    }
  }

  return { providers, ...found }
}

const asModelRef = (value: unknown): ChatModelRef => {
  if (
    !isRecord(value) ||
    typeof value.providerId !== 'string' ||
    typeof value.modelId !== 'string'
  ) {
    throw new AppError('chat.invalid', { message: 'model reference' })
  }

  return { providerId: value.providerId, modelId: value.modelId }
}

const asEffort = (value: unknown): ChatThinkingLevel => {
  if (!isChatThinkingLevel(value)) {
    throw new AppError('chat.invalid', { message: 'thinking level' })
  }

  return value
}

const asId = (value: unknown) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('chat.invalid', { message: 'session id' })
  }

  return value
}

const asContainerId = (value: unknown) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('chat.invalid', { message: 'container id' })
  }

  return value
}

const asText = (value: unknown, field: string) => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('chat.invalid', { message: field })
  }

  return value.trim()
}

const pickContainer = async (kind: unknown): Promise<ChatContainer | null> => {
  if (kind !== 'folder' && kind !== 'workspace') {
    throw new AppError('chat.invalid', { message: 'container kind' })
  }

  const options: OpenDialogOptions =
    kind === 'folder'
      ? { properties: ['openDirectory'] }
      : {
          properties: ['openFile'],
          filters: [{ name: 'Workspace', extensions: ['code-workspace'] }],
        }
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)

  if (picked.canceled || !picked.filePaths.length) {
    return null
  }

  // Canonical before it is stored: the same folder reached through a symlink or a short name must
  // resolve to the container that already exists rather than create a second one.
  const target = canonicalPath(picked.filePaths[0])
  const container =
    kind === 'folder'
      ? addChatContainer({
          kind: 'folder',
          name: basename(target) || target,
          roots: [{ path: target, name: null }],
          file: null,
        })
      : addChatContainer({
          kind: 'workspace',
          name: basename(target, '.code-workspace'),
          // An unreadable file still becomes a container: its conversations are in the database, and
          // it is shown as unavailable rather than silently dropped.
          roots: readWorkspaceRoots(target) ?? [],
          file: target,
        })

  broadcastContainers()

  return container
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

// The fixed part is a pure function of the working directory, so it is computed once per directory.
const fixedPromptCache = new Map<string, { systemPrompt: number; tools: number }>()

const fixedPromptTokensFor = (cwd: string) => {
  let fixed = fixedPromptCache.get(cwd)

  if (!fixed) {
    fixed = {
      systemPrompt: estimateTextTokens(systemPrompt(cwd)),
      tools: estimateToolsTokens(toolsOf(cwd)),
    }
    fixedPromptCache.set(cwd, fixed)
  }

  return fixed
}

/**
 * Replies stored before the split was tracked never learned their breakdown, but their measured
 * usage survives: estimating the same fixed parts again on read fills the history in without
 * re-running it. A reply that already carries one keeps what its own run recorded.
 */
const withHistoricalBreakdown = (session: ChatSession): ChatSession => {
  const fixed = fixedPromptTokensFor(workingDirOf(session))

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
 * The conversation's own working directory, so a run edits the workspace it is filed under. The
 * built-in container has no path of its own and falls back to the home folder.
 */
const workingDirOf = (session: ChatSession) =>
  listChatContainers().find((entry) => entry.id === session.containerId)?.roots[0]?.path ??
  homedir()

// `read` is in both lists; the coding set also brings bash, edit and write.
const toolsOf = (cwd: string) => {
  const seen = new Set<string>()

  return [...createCodingTools(cwd), ...createReadOnlyTools(cwd)].filter((tool) => {
    if (seen.has(tool.name)) {
      return false
    }

    seen.add(tool.name)

    return true
  })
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
      entry.credential ? credentialStore.get(entry.credential) : undefined
    const effort = session.effort
    const models = createModelRuntime(providers, resolveKey)
    const model = models.getModel(provider.id, session.model.modelId)

    if (!model) {
      throw new AppError('chat.modelMissing', { model: session.model.modelId })
    }

    const cwd = workingDirOf(session)
    const tools = toolsOf(cwd)
    fixedPromptTokens = fixedPromptTokensFor(cwd)
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    const messages = toPiMessages(session, provider)
    // Without a level the adapters never ask for thinking, even on a model that supports it
    const options = {
      signal: controller.signal,
      ...(effort === 'off' ? {} : { reasoning: effort }),
    }

    for (let round = 0; round <= maxToolRounds; round += 1) {
      const context: Context = {
        systemPrompt: systemPrompt(cwd),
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
        const tool = byName.get(call.name)
        let output: string
        let isError: boolean
        let durationMs: number | undefined

        if (!tool) {
          output = `Unknown tool: ${call.name}`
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

const asPrompt = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError('chat.invalid', { message: 'empty prompt' })
  }

  return value.trim()
}

/**
 * Common tail of every first turn: the prompt and the lease are already committed, so this only
 * re-reads what is stored, marks the run in flight and lets the stream run.
 */
const beginTurn = (
  id: string,
  runId: string,
  providers: ModelProvider[],
  provider: ModelProvider,
): ChatSessionState => {
  const current = load(id)
  const controller = new AbortController()

  running.set(id, controller)
  partials.set(id, '')
  partialParts.set(id, [])
  runErrors.delete(id)
  emitState(current)
  // After `running` is set: the list's `running` flag is read from this map.
  broadcastSessions()

  void run(current, runId, controller, providers, provider).catch((error) => {
    settle(current, runFailure(messageOf(error)))
  })

  return stateOf(current)
}

const send = (id: string, text: unknown): ChatSessionState => {
  const body = asPrompt(text)

  if (running.has(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  const { providers, provider } = assertModel(session.model)
  const runId = randomUUID()

  try {
    // The prompt and the lease are one transaction: from here on, a crash leaves a recoverable run
    // instead of a question with no answer.
    beginRun({ sessionId: id, runId, replyId: randomUUID(), prompt: body })
  } catch (error) {
    throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
  }

  return beginTurn(id, runId, providers, provider)
}

/**
 * First message of a draft. The session row is created here, in the same transaction as the user
 * message, so an opened-but-unused conversation never exists as a session.
 */
const start = (
  id: string,
  containerId: string,
  model: unknown,
  effort: unknown,
  text: unknown,
): ChatSessionState => {
  const body = asPrompt(text)

  if (running.has(id)) {
    throw new AppError('chat.busy')
  }

  // A draft that already became a session (a second submit, or an id restored after a restart) is
  // an ordinary send: re-creating it would discard the model the conversation is actually using.
  if (readSession(id)) {
    return send(id, body)
  }

  const ref = asModelRef(model)
  const level = asEffort(effort)
  const { providers, provider } = assertModel(ref)
  const runId = randomUUID()

  try {
    startSession({
      id,
      containerId,
      model: ref,
      effort: level,
      runId,
      replyId: randomUUID(),
      prompt: body,
    })
  } catch (error) {
    throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
  }

  return beginTurn(id, runId, providers, provider)
}

const setModel = (id: string, ref: ChatModelRef): ChatSessionState => {
  if (running.has(id)) {
    throw new AppError('chat.busy')
  }

  assertModel(ref)
  const session = load(id)
  session.model = ref
  updateSessionModel(id, ref)
  emitState(session)
  broadcastSessions()

  return stateOf(session)
}

const setEffort = (id: string, value: unknown): ChatSessionState => {
  if (running.has(id)) {
    throw new AppError('chat.busy')
  }

  const effort = asEffort(value)
  const session = load(id)
  session.effort = effort
  updateSessionEffort(id, effort)
  emitState(session)

  return stateOf(session)
}

const catalog = (): ModelCatalog => {
  try {
    const providers = readModelProviders()
    const entries = withCredentialError(() => credentialStore.list())
    const credentialIds = new Set(entries.map((entry) => entry.id))

    return {
      models: providers.flatMap((provider) =>
        provider.models.map((model) => ({
          providerId: provider.id,
          providerName: provider.name,
          modelId: model.id,
          modelName: model.name ?? model.id,
          reasoning: model.reasoning === true,
          contextWindow: model.contextWindow ?? defaultContextWindow,
          available:
            provider.auth === 'none' ||
            (provider.credential !== undefined && credentialIds.has(provider.credential)),
        })),
      ),
      error: null,
    }
  } catch (error) {
    return { models: [], error: messageOf(error) }
  }
}

export const registerChatSessions = () => {
  // Before any window exists: a lease left open by a process that is no longer running becomes an
  // interrupted reply, so the first list the renderer reads is already the recovered one.
  try {
    const recovered = recoverInterruptedRuns()

    if (recovered.length) {
      console.warn(`[chat] recovered ${recovered.length} interrupted run(s).`)
    }
  } catch (error) {
    // A database that cannot be recovered from is still better served by starting the app than by
    // refusing to open; the affected conversation will simply show no reply.
    console.error('[chat] failed to recover interrupted runs:', redactSecrets(messageOf(error)))
  }

  try {
    pruneChatDrafts()
  } catch (error) {
    console.error('[chat] failed to prune abandoned drafts:', redactSecrets(messageOf(error)))
  }

  ipcMain.handle('chat:catalog', catalog)
  ipcMain.handle('chat:list', () => listSummaries())
  ipcMain.handle('chat:containers', () => listChatContainers())

  ipcMain.handle('chat:addContainer', (_event, kind: unknown) => pickContainer(kind))

  ipcMain.handle('chat:removeContainer', (_event, value: unknown) => {
    try {
      removeChatContainer(asContainerId(value))
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastContainers()
    broadcastSessions()
  })

  ipcMain.handle('chat:renameContainer', (_event, value: unknown, name: unknown) => {
    let container: ChatContainer

    try {
      container = renameChatContainer(asContainerId(value), asText(name, 'container name'))
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastContainers()

    return container
  })

  ipcMain.handle('chat:get', (_event, value: unknown) => {
    const session = readSession(asId(value))

    return session ? stateOf(session) : null
  })

  ipcMain.handle('chat:markRead', (_event, value: unknown) => {
    try {
      markSessionRead(asId(value))
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastSessions()
  })

  // Reported on navigation only, and a lost report is corrected by the next one, so it needs no reply
  ipcMain.on('chat:setActive', (_event, value: unknown) => {
    activeSessionId = typeof value === 'string' ? value : null
  })

  ipcMain.handle('chat:draft', (_event, value: unknown) => {
    try {
      return readChatDraft(asId(value)) ?? null
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }
  })

  ipcMain.handle(
    'chat:saveDraftModel',
    (_event, value: unknown, containerId: unknown, model: unknown) => {
      saveDraftModel(asId(value), asContainerId(containerId), asModelRef(model))
      // A draft with a model is a conversation that must appear in the list
      broadcastSessions()
    },
  )

  ipcMain.handle('chat:saveDraftText', (_event, value: unknown, text: unknown) => {
    if (typeof text !== 'string') {
      throw new AppError('chat.invalid', { message: 'draft text' })
    }

    try {
      saveDraftText(asId(value), text)
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }
  })

  ipcMain.handle(
    'chat:start',
    (
      _event,
      value: unknown,
      containerId: unknown,
      model: unknown,
      effort: unknown,
      text: unknown,
    ) => start(asId(value), asContainerId(containerId), model, effort, text),
  )

  ipcMain.handle('chat:send', (_event, value: unknown, text: unknown) => send(asId(value), text))

  ipcMain.handle('chat:setEffort', (_event, value: unknown, effort: unknown) =>
    setEffort(asId(value), effort),
  )

  ipcMain.handle('chat:abort', (_event, value: unknown) => {
    const controller = running.get(asId(value))
    controller?.abort()
    return Boolean(controller)
  })

  ipcMain.handle('chat:setModel', (_event, value: unknown, ref: unknown) =>
    setModel(asId(value), asModelRef(ref)),
  )

  ipcMain.handle('chat:renameSession', (_event, value: unknown, title: unknown) => {
    let session: ChatSession

    try {
      session = renameChatSession(asId(value), asText(title, 'session title'))
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastSessions()
    // The window that has the renamed conversation on screen reads the title from its state, not
    // from the list
    emitState(session)
  })

  ipcMain.handle('chat:archive', (_event, value: unknown) => {
    const id = asId(value)

    try {
      if (readSession(id)) {
        archiveChatSession(id, true)
      } else {
        // A conversation that was never sent has no messages to keep, so there is nothing to archive
        deleteChatSession(id)
      }
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastSessions()
  })

  ipcMain.handle('chat:unarchive', (_event, value: unknown) => {
    try {
      archiveChatSession(asId(value), false)
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastSessions()
  })

  ipcMain.handle('chat:delete', (_event, value: unknown) => {
    const id = asId(value)

    // Stop the stream first: a run that keeps writing into a session that no longer exists would
    // broadcast a state the sidebar can no longer place.
    running.get(id)?.abort()
    running.delete(id)
    partials.delete(id)
    runErrors.delete(id)

    try {
      deleteChatSession(id)
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    broadcastSessions()
  })
}
