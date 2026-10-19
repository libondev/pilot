import type {
  ChatEvent,
  ChatModelRef,
  ChatSession,
  ChatSessionState,
  ChatUsage,
  ModelCatalog,
} from '../../shared/chat.js'
import type { ModelProvider } from '../../shared/model-provider-schema.js'
import type { AssistantMessage, Context, Message } from '@earendil-works/pi-ai'
import { BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { AppError } from '../../shared/app-error.js'
import {
  deleteChatSession,
  listChatSessions,
  readChatSession,
  writeChatSession,
} from '../../shared/chat-store.js'
import { CredentialError } from '../../shared/credential-store.js'
import { readModelProviders } from '../../shared/model-providers.js'
import {
  createModelRuntime,
  findProviderModel,
  type ProviderKeyResolver,
} from '../../shared/model-runtime.js'
import { redactSecrets } from '../../shared/redact.js'
import { credentialStore, withCredentialError } from './credentials.js'

const systemPrompt = [
  "You are Pilot, a helpful assistant running on the user's computer.",
  'Answer clearly and concisely.',
  'You have no tools and cannot read files, run commands, or browse the web.',
].join(' ')

const running = new Map<string, AbortController>()
const partials = new Map<string, string>()
const runErrors = new Map<string, string>()

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const broadcast = (event: ChatEvent) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('chat:event', event)
    }
  }
}

const broadcastSessions = () => {
  try {
    broadcast({ type: 'sessions', sessions: listChatSessions() })
  } catch (error) {
    console.error('[chat] failed to list sessions:', redactSecrets(messageOf(error)))
  }
}

const stateOf = (session: ChatSession): ChatSessionState => ({
  session,
  streaming: running.has(session.id),
  partial: partials.get(session.id) ?? '',
  error: runErrors.get(session.id) ?? null,
})

const emitState = (session: ChatSession) => {
  broadcast({ type: 'state', state: stateOf(session) })
}

const load = (id: string): ChatSession => {
  let session: ChatSession | undefined

  try {
    session = readChatSession(id)
  } catch (error) {
    throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
  }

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
    try {
      credentialStore.get(found.provider.credential ?? found.provider.id)
    } catch (error) {
      throw keyError(error, found.provider)
    }
  }

  return { providers, ...found }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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

const asId = (value: unknown) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('chat.invalid', { message: 'session id' })
  }

  return value
}

const zeroUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
})

const toPiMessages = (session: ChatSession, provider: ModelProvider): Message[] => {
  const messages: Message[] = []

  for (const message of session.messages) {
    const timestamp = Date.parse(message.createdAt) || Date.now()

    if (message.role === 'user') {
      messages.push({ role: 'user', content: message.content, timestamp })
      continue
    }

    if (message.error || !message.content) {
      continue
    }

    messages.push({
      role: 'assistant',
      content: [{ type: 'text', text: message.content }],
      api: provider.protocol,
      provider: provider.id,
      model: session.model.modelId,
      usage: zeroUsage(),
      stopReason: 'stop',
      timestamp,
    })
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
  totalTokens: message.usage.totalTokens,
  ...(message.usage.cost.total > 0 ? { cost: message.usage.cost.total } : {}),
})

const runFailure = (detail?: string) =>
  new AppError('chat.runFailed', {
    message: redactSecrets(detail?.trim() || 'Unknown provider error'),
  }).message

const aborted = () => new AppError('chat.aborted').message

const titleFrom = (text: string) => {
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? ''
  return firstLine.slice(0, 60)
}

const appendAssistant = (
  session: ChatSession,
  content: string,
  error: string | undefined,
  usage?: ChatUsage,
) => {
  session.messages.push({
    id: randomUUID(),
    role: 'assistant',
    content,
    createdAt: new Date().toISOString(),
    ...(error ? { error } : {}),
    ...(usage ? { usage } : {}),
  })
}

const run = async (session: ChatSession, controller: AbortController) => {
  const id = session.id
  let final: AssistantMessage | undefined
  let detail: string | undefined
  let partial = ''

  try {
    const { providers, provider } = assertModel(session.model)
    const resolveKey: ProviderKeyResolver = (entry) =>
      credentialStore.get(entry.credential ?? entry.id).apiKey
    const models = createModelRuntime(providers, resolveKey)
    const model = models.getModel(provider.id, session.model.modelId)

    if (!model) {
      throw new AppError('chat.modelMissing', { model: session.model.modelId })
    }

    const context: Context = {
      systemPrompt,
      messages: toPiMessages(session, provider),
    }

    const stream = models.streamSimple(model, context, { signal: controller.signal })

    for await (const event of stream) {
      if (event.type === 'text_delta') {
        partial += event.delta
        partials.set(id, partial)
        broadcast({ type: 'delta', sessionId: id, text: partial })
        continue
      }

      if (event.type === 'done') {
        final = event.message
        continue
      }

      if (event.type === 'error') {
        final = event.error
      }
    }

    if (!final) {
      final = await stream.result()
    }
  } catch (error) {
    detail = messageOf(error)
  }

  let error: string | undefined

  if (controller.signal.aborted) {
    error = aborted()
  } else if (final?.stopReason === 'error') {
    error = runFailure(final.errorMessage ?? detail)
  } else if (final?.stopReason === 'aborted') {
    error = aborted()
  } else if (!final) {
    error = runFailure(detail)
  }

  const content = final ? textOf(final) : partial
  const usage = final ? usageOf(final) : undefined

  if (content || error) {
    appendAssistant(session, content, error, usage)
  }

  session.updatedAt = new Date().toISOString()

  try {
    writeChatSession(session)
  } catch (writeError) {
    error = runFailure(messageOf(writeError))
  }

  if (error) {
    runErrors.set(id, error)
  } else {
    runErrors.delete(id)
  }

  running.delete(id)
  partials.delete(id)
  emitState(session)
  broadcastSessions()
}

const create = (ref: ChatModelRef): ChatSessionState => {
  assertModel(ref)
  const now = new Date().toISOString()
  const session: ChatSession = {
    version: 1,
    id: randomUUID(),
    title: '',
    createdAt: now,
    updatedAt: now,
    model: ref,
    messages: [],
  }

  writeChatSession(session)
  broadcastSessions()

  return stateOf(session)
}

const send = (id: string, text: unknown): ChatSessionState => {
  if (typeof text !== 'string' || !text.trim()) {
    throw new AppError('chat.invalid', { message: 'empty prompt' })
  }

  if (running.has(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  assertModel(session.model)

  const body = text.trim()
  session.messages.push({
    id: randomUUID(),
    role: 'user',
    content: body,
    createdAt: new Date().toISOString(),
  })

  if (!session.title) {
    session.title = titleFrom(body)
  }

  session.updatedAt = new Date().toISOString()
  writeChatSession(session)
  broadcastSessions()

  const controller = new AbortController()
  running.set(id, controller)
  partials.set(id, '')
  runErrors.delete(id)
  emitState(session)

  void run(session, controller).catch((error) => {
    const coded = runFailure(messageOf(error))
    runErrors.set(id, coded)
    running.delete(id)
    partials.delete(id)
    emitState(session)
    broadcastSessions()
  })

  return stateOf(session)
}

const setModel = (id: string, ref: ChatModelRef): ChatSessionState => {
  if (running.has(id)) {
    throw new AppError('chat.busy')
  }

  assertModel(ref)
  const session = load(id)
  session.model = ref
  session.updatedAt = new Date().toISOString()
  writeChatSession(session)
  emitState(session)
  broadcastSessions()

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
          keyless: provider.auth === 'none',
          available:
            provider.auth === 'none' || credentialIds.has(provider.credential ?? provider.id),
        })),
      ),
      error: null,
    }
  } catch (error) {
    return { models: [], error: messageOf(error) }
  }
}

export const registerChatSessions = () => {
  ipcMain.handle('chat:catalog', catalog)
  ipcMain.handle('chat:list', () => listChatSessions())

  ipcMain.handle('chat:get', (_event, value: unknown) => {
    const id = asId(value)

    try {
      const session = readChatSession(id)
      return session ? stateOf(session) : null
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }
  })

  ipcMain.handle('chat:create', (_event, value: unknown) => create(asModelRef(value)))

  ipcMain.handle('chat:send', (_event, value: unknown, text: unknown) => send(asId(value), text))

  ipcMain.handle('chat:abort', (_event, value: unknown) => {
    const controller = running.get(asId(value))
    controller?.abort()
    return Boolean(controller)
  })

  ipcMain.handle('chat:setModel', (_event, value: unknown, ref: unknown) =>
    setModel(asId(value), asModelRef(ref)),
  )

  ipcMain.handle('chat:delete', (_event, value: unknown) => {
    const id = asId(value)

    if (running.has(id)) {
      throw new AppError('chat.busy')
    }

    try {
      deleteChatSession(id)
    } catch (error) {
      throw new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })
    }

    partials.delete(id)
    runErrors.delete(id)
    broadcastSessions()
  })
}
