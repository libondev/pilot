import type {
  ChatAnswer,
  ChatAnswers,
  ChatApprovalDecision,
  ChatContainer,
  ChatDraftImage,
  ChatImage,
  ChatLimitDecision,
  ChatModelRef,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSession,
  ChatSessionState,
  ChatThinkingLabels,
  ChatThinkingLevel,
  ChatModelCatalog,
} from '../../shared/chat/chat.js'
import type {
  ModelDefinition,
  ModelProvider,
} from '../../shared/providers/model-provider-schema.js'
import { ipcMain, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import {
  addChatContainer,
  archiveChatSession,
  beginRun,
  deleteChatSession,
  duplicateSession,
  listChatContainers,
  markSessionRead,
  pruneChatDrafts,
  readChatDraft,
  readChatSession,
  readMessageImage,
  recoverInterruptedRuns,
  removeChatContainer,
  renameChatContainer,
  renameChatSession,
  saveDraftText,
  clearSessionFrozenContext,
  startSession,
  updateSessionEffort,
  updateSessionMode,
  updateSessionModel,
  beginEditRun,
  beginRegenerateRun,
  rollbackToPrompt,
} from '../../shared/chat/chat-store.js'
import {
  chatSessionIdPattern,
  isChatImageMimeType,
  isChatThinkingLevel,
  isWorkspaceFile,
  maxChatImageBytes,
  maxChatImages,
  maxChatImagesTotalBytes,
  type ChatAgentMode,
} from '../../shared/chat/chat.js'
import { readDraftImages, writeDraftImages } from '../../shared/chat/draft-images.js'
import { canonicalPath, readWorkspaceRoots } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { CredentialError } from '../../shared/credentials/credential-store.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  defaultModelContextWindow,
  defaultModelMaxTokens,
} from '../../shared/providers/model-provider-schema.js'
import { readModelProviders } from '../../shared/providers/model-providers.js'
import { findProviderModel } from '../../shared/providers/model-runtime.js'
import { answerApproval } from './chat-approval.js'
import { answerLimit } from './chat-limits.js'
import { chatModeInfoOf, chatModesDir, defaultChatModeId, resolveChatModes } from './chat-modes.js'
import { answerQuestion } from './chat-questions.js'
import {
  abortRun,
  beginTurn,
  broadcastContainers,
  broadcastSessions,
  compactChatSession,
  dropRun,
  emitState,
  isBusy,
  listSummaries,
  setActiveSession,
  stateOf,
} from './chat-run.js'
import { applyRollback, collectSnapshots, planRollback } from './checkpoints.js'
import { credentialStore, withCredentialError } from './credentials.js'
import { pickPaths } from './dialogs.js'
import { logError, logWarn } from './log.js'
import { forgetLoadedTools } from './tools/index.js'

/**
 * The IPC surface of the chat: one handler per channel, each validating its input, calling the store
 * or the run engine (chat-run.ts) and broadcasting what changed. No streaming, no tool execution and
 * no prompt assembly happens here.
 */

const readSession = (id: string): ChatSession | undefined => {
  try {
    return readChatSession(id)
  } catch (error) {
    throw failedFrom(error)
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

const assertModel = async (ref: ChatModelRef) => {
  const providers = readModelProviders()
  const found = findProviderModel(providers, ref)

  if (!found) {
    throw new AppError('chat.modelMissing', undefined, {
      detail: `no such model: ${ref.providerId}/${ref.modelId}`,
    })
  }

  // A disabled provider keeps its configuration but must not answer: the select hides its models, and
  // this is what a conversation that already points at one is told when it tries to send.
  if (found.provider.disabled === true) {
    throw new AppError('chat.providerDisabled', { provider: found.provider.name })
  }

  if (found.provider.auth === 'api-key') {
    const { credentialId } = found.provider

    // No `credential` means no key was ever saved for this provider; there is no other name to try.
    if (!credentialId) {
      throw new AppError('chat.keyMissing', { provider: found.provider.name })
    }

    try {
      await credentialStore.get(credentialId)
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
    throw invalidRequest('model reference')
  }

  return { providerId: value.providerId, modelId: value.modelId }
}

const asEffort = (value: unknown): ChatThinkingLevel => {
  if (!isChatThinkingLevel(value)) {
    throw invalidRequest('thinking level')
  }

  return value
}

/**
 * A mode a conversation may switch to: one the current list holds. The set of ids is open - a mode
 * is a user file - so "known" means "resolves right now", and a mode whose file was deleted is
 * refused instead of being stored again.
 */
const asMode = (value: unknown): ChatAgentMode => {
  const id = typeof value === 'string' ? value.trim() : ''

  if (!id || !resolveChatModes().some((mode) => mode.id === id)) {
    throw invalidRequest('mode')
  }

  return id
}

/**
 * The mode a draft starts in. It may have been remembered from an earlier conversation, so an id
 * that no longer resolves starts the conversation in the default instead of failing its first
 * message.
 */
const draftModeOf = (value: unknown): ChatAgentMode => {
  const id = typeof value === 'string' ? value.trim() : ''

  return id && resolveChatModes().some((mode) => mode.id === id) ? id : defaultChatModeId
}

/**
 * A request the app could not act on. The detail names the field or value that was wrong, for the
 * log; the user gets the one sentence the catalog has for the code, because "answers" or
 * "container kind" is a developer's word for what they already typed.
 */
const invalidRequest = (detail: string) => new AppError('chat.invalid', undefined, { detail })

/**
 * A store or filesystem failure is not a bad request: the caller sent something valid and the app
 * could not carry it out. The reason goes to the log rather than to the screen — it is
 * platform-specific English that changes with the machine — while the user gets an action they can
 * take. A coded error passes through untouched; its detail is the only part worth recording.
 */
const failedFrom = (error: unknown) => {
  if (error instanceof AppError) {
    if (error.detail) {
      logWarn('chat', `${error.code}: ${error.detail}`)
    }

    return error
  }

  logError('chat', 'request failed', error)

  return new AppError('chat.storeFailed', undefined, {
    detail: redactSecrets(messageOf(error)),
    cause: error,
  })
}

const asId = (value: unknown, field = 'session id') => {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidRequest(field)
  }

  return value
}

const asText = (value: unknown, field: string) => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidRequest(field)
  }

  return value.trim()
}

const asPrompt = (value: unknown, withImages: boolean) => {
  if (typeof value !== 'string' || (!value.trim() && !withImages)) {
    throw invalidRequest('empty prompt')
  }

  return value.trim()
}

const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/

/**
 * Images come from the renderer's clipboard, so they are validated here rather than trusted: an
 * endpoint rejects an unsupported type or an oversized request long after the prompt was stored.
 */
const asImages = (value: unknown): ChatImage[] => {
  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value) || value.length > maxChatImages) {
    throw invalidRequest('images')
  }

  const images = value.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.data !== 'string' ||
      !isChatImageMimeType(entry.mimeType) ||
      !base64Pattern.test(entry.data) ||
      Math.ceil((entry.data.length * 3) / 4) > maxChatImageBytes
    ) {
      throw invalidRequest('images')
    }

    return {
      data: entry.data,
      mimeType: entry.mimeType,
      ...(typeof entry.name === 'string' && entry.name ? { name: entry.name.slice(0, 200) } : {}),
    }
  })

  // Per-file limits do not add up to a request an endpoint will take; this one fails here instead
  const total = images.reduce((sum, image) => sum + Math.ceil((image.data.length * 3) / 4), 0)

  if (total > maxChatImagesTotalBytes) {
    throw new AppError('chat.imagesTooLarge')
  }

  return images
}

/**
 * The composer's pictures: the same checks as a prompt's, plus the id that names them on disk. That
 * id becomes a file name, so anything that is not a uuid is refused rather than escaped.
 */
const asDraftImages = (value: unknown): ChatDraftImage[] => {
  if (!Array.isArray(value) || value.length > maxChatImages) {
    throw invalidRequest('draft images')
  }

  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !chatSessionIdPattern.test(entry.id)) {
      throw invalidRequest('draft image id')
    }

    const [image] = asImages([entry])

    return { id: entry.id, ...image }
  })
}

/** Answers come from the questionnaire's own component state, so only their shape is checked. */
const asAnswer = (value: unknown): ChatAnswer => {
  if (
    !isRecord(value) ||
    !Array.isArray(value.selected) ||
    !value.selected.every((entry) => typeof entry === 'string') ||
    !(value.freeText === null || typeof value.freeText === 'string') ||
    typeof value.skipped !== 'boolean'
  ) {
    throw invalidRequest('answers')
  }

  return { selected: value.selected, freeText: value.freeText, skipped: value.skipped }
}

const asAnswers = (value: unknown): ChatAnswers => {
  if (!isRecord(value)) {
    throw invalidRequest('answers')
  }

  return Object.fromEntries(
    Object.entries(value).map(([header, answer]) => [header, asAnswer(answer)]),
  )
}

const asLimitDecision = (value: unknown): ChatLimitDecision => {
  if (value !== 'continue' && value !== 'stop') {
    throw invalidRequest('limit decision')
  }

  return value
}

const asApprovalDecision = (value: unknown): ChatApprovalDecision => {
  if (value !== 'approved' && value !== 'rejected') {
    throw invalidRequest('approval decision')
  }

  return value
}

const containerFromPath = (kind: 'folder' | 'workspace', target: string): ChatContainer => {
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

/**
 * What the path can become, decided by what is on disk rather than by what the drop said: a folder
 * is a workspace, a `.code-workspace` file is an import, and anything else is not ours.
 */
const containerKindOf = (target: string): 'folder' | 'workspace' | null => {
  try {
    if (statSync(target).isDirectory()) {
      return 'folder'
    }
  } catch {
    return null
  }

  return isWorkspaceFile(target) ? 'workspace' : null
}

const addContainerByPath = (value: unknown): ChatContainer | null => {
  if (typeof value !== 'string' || !value) {
    throw invalidRequest('container path')
  }

  // Canonical before it is stored: the same folder reached through a symlink or a short name must
  // resolve to the container that already exists rather than create a second one.
  const target = canonicalPath(value)
  const kind = containerKindOf(target)

  return kind ? containerFromPath(kind, target) : null
}

const pickContainer = async (kind: unknown): Promise<ChatContainer | null> => {
  if (kind !== 'folder' && kind !== 'workspace') {
    throw invalidRequest('container kind')
  }

  const [picked] = await pickPaths(
    kind === 'folder'
      ? { properties: ['openDirectory'] }
      : {
          properties: ['openFile'],
          filters: [{ name: 'Workspace', extensions: ['code-workspace'] }],
        },
  )

  return picked ? containerFromPath(kind, picked) : null
}

/** Only the names travel to the renderer: the wire value is the main process's business. */
const thinkingLabelsOf = (model: ModelDefinition): ChatThinkingLabels => {
  const labels: ChatThinkingLabels = {}

  for (const [level, alias] of Object.entries(model.thinkingLevelAliases ?? {})) {
    if (alias.label) {
      labels[level as ChatThinkingLevel] = alias.label
    }
  }

  return labels
}

const catalog = (): ChatModelCatalog => {
  try {
    const providers = readModelProviders()
    const entries = withCredentialError(() => credentialStore.list())
    const credentialIds = new Set(entries.map((entry) => entry.id))

    return {
      // A disabled provider contributes no models at all: the select groups by provider, so an empty
      // switch already leaves no header behind
      models: providers
        .filter((provider) => provider.disabled !== true)
        .flatMap((provider) =>
          provider.models.map((model) => ({
            providerId: provider.id,
            providerName: provider.name,
            modelId: model.id,
            modelName: model.name ?? model.id,
            thinkingLevels: model.thinkingLevels ?? [],
            thinkingLevelLabels: thinkingLabelsOf(model),
            contextWindow: model.contextWindow ?? defaultModelContextWindow,
            maxTokens: model.maxTokens ?? defaultModelMaxTokens,
            available:
              provider.auth === 'none' ||
              (provider.credentialId !== undefined && credentialIds.has(provider.credentialId)),
          })),
        ),
      error: null,
    }
  } catch (error) {
    return { models: [], error: messageOf(error) }
  }
}

const send = async (id: string, text: unknown, images: unknown): Promise<ChatSessionState> => {
  const attached = asImages(images)
  const body = asPrompt(text, attached.length > 0)

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  const { providers, provider } = await assertModel(session.model)
  const runId = randomUUID()

  try {
    // The prompt and the lease are one transaction: from here on, a crash leaves a recoverable run
    // instead of a question with no answer.
    beginRun({ sessionId: id, runId, replyId: randomUUID(), prompt: body, images: attached })
  } catch (error) {
    throw failedFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider, !session.title)
}

/**
 * First message of a draft. The session row is created here, in the same transaction as the user
 * message, so an opened-but-unused conversation never exists as a session.
 */
const start = async (
  id: string,
  containerId: string,
  model: unknown,
  effort: unknown,
  mode: unknown,
  text: unknown,
  images: unknown,
): Promise<ChatSessionState> => {
  const attached = asImages(images)
  const body = asPrompt(text, attached.length > 0)

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  // A draft that already became a session (a second submit, or an id restored after a restart) is
  // an ordinary send: re-creating it would discard the model the conversation is actually using.
  if (readSession(id)) {
    return send(id, body, attached)
  }

  const ref = asModelRef(model)
  const level = asEffort(effort)
  const { providers, provider } = await assertModel(ref)
  const runId = randomUUID()

  try {
    startSession({
      id,
      containerId,
      model: ref,
      effort: level,
      mode: draftModeOf(mode),
      runId,
      replyId: randomUUID(),
      prompt: body,
      images: attached,
    })
  } catch (error) {
    throw failedFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider, true)
}

const regenerate = async (id: string): Promise<ChatSessionState> => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  const { providers, provider } = await assertModel(session.model)
  const runId = randomUUID()

  try {
    beginRegenerateRun({ sessionId: id, runId, replyId: randomUUID() })
  } catch (error) {
    throw failedFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider)
}

/** The conversation keeps its history; only what its next request is built from is dropped. */
const refreshContext = (id: string) => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  load(id)

  try {
    clearSessionFrozenContext(id)
  } catch (error) {
    throw failedFrom(error)
  }

  // The frozen tool list is gone, so what lazy loading remembered no longer matches it
  forgetLoadedTools(id)
}

const editResend = async (
  id: string,
  messageId: string,
  text: unknown,
  images: unknown,
): Promise<ChatSessionState> => {
  const attached = asImages(images)

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  const { providers, provider } = await assertModel(session.model)
  const runId = randomUUID()

  try {
    beginEditRun({
      sessionId: id,
      messageId,
      runId,
      replyId: randomUUID(),
      // The box holds the prompt's own images too, so the edit replaces the row's parts with these
      text: asPrompt(text, attached.length > 0),
      images: attached,
    })
  } catch (error) {
    throw failedFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider)
}

/**
 * Pulls a conversation back to a prompt. The two halves are independent: a user may want the files
 * back and keep reading the conversation, or cut the messages and leave the disk alone. Files are
 * restored before the messages are cut, so a failed restore cannot leave a conversation that lost
 * its messages while the broken work is still on disk.
 */
const rollback = (id: string, messageId: string, restore: unknown): ChatRollbackOutcome => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const mode: ChatRollbackRestore =
    restore === 'code' || restore === 'both' ? restore : 'conversation'
  const plan = planRollback(id, messageId)

  if (!plan) {
    throw new AppError('chat.rollbackMissingPrompt')
  }

  const applied =
    mode === 'conversation' ? { restored: 0, deleted: 0, failed: [] } : applyRollback(plan)

  if (mode !== 'code') {
    try {
      rollbackToPrompt({ sessionId: id, messageId })
    } catch (error) {
      throw failedFrom(error)
    }
  }

  // The cut took the checkpoints with it; their blobs are what the disk can have back right away
  collectSnapshots()

  const next = load(id)
  emitState(next)
  broadcastSessions()

  return { state: stateOf(next), ...applied }
}

/** What the confirmation dialog shows: how much a rollback would remove and what it would touch. */
const rollbackPreview = (id: string, messageId: string): ChatRollbackPreview | null => {
  const plan = planRollback(id, messageId)

  return plan
    ? {
        messageId: plan.messageId,
        messages: plan.messages,
        files: plan.files.map((file) => ({
          path: file.path,
          action: file.action,
          conflict: file.conflict,
        })),
      }
    : null
}

const setModel = async (id: string, ref: ChatModelRef): Promise<ChatSessionState> => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  await assertModel(ref)
  const session = load(id)
  session.model = ref
  updateSessionModel(id, ref)
  emitState(session)
  broadcastSessions()

  return stateOf(session)
}

const setEffort = (id: string, value: unknown): ChatSessionState => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const effort = asEffort(value)
  const session = load(id)
  session.effort = effort
  updateSessionEffort(id, effort)
  emitState(session)

  return stateOf(session)
}

const setMode = (id: string, value: unknown): ChatSessionState => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const mode = asMode(value)
  const session = load(id)
  session.mode = mode
  updateSessionMode(id, mode)
  emitState(session)

  return stateOf(session)
}

export const registerChatSessions = () => {
  // Before any window exists: a lease left open by a process that is no longer running becomes an
  // interrupted reply, so the first list the renderer reads is already the recovered one.
  try {
    const recovered = recoverInterruptedRuns()

    if (recovered.length) {
      logWarn('chat', `recovered ${recovered.length} interrupted run(s)`)
    }
  } catch (error) {
    // A database that cannot be recovered from is still better served by starting the app than by
    // refusing to open; the affected conversation will simply show no reply.
    logError('chat', 'failed to recover interrupted runs', error)
  }

  try {
    pruneChatDrafts()
  } catch (error) {
    logError('chat', 'failed to prune abandoned drafts', error)
  }

  ipcMain.handle(ipcChannels.chat.catalog, catalog)
  ipcMain.handle(ipcChannels.chat.list, () => listSummaries())
  ipcMain.handle(ipcChannels.chat.containers, () => listChatContainers())

  ipcMain.handle(ipcChannels.chat.addContainer, (_event, kind: unknown) => pickContainer(kind))
  ipcMain.handle(ipcChannels.chat.addContainerPath, (_event, path: unknown) =>
    addContainerByPath(path),
  )

  ipcMain.handle(ipcChannels.chat.removeContainer, (_event, value: unknown) => {
    try {
      removeChatContainer(asId(value, 'container id'))
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastContainers()
    broadcastSessions()
  })

  ipcMain.handle(ipcChannels.chat.renameContainer, (_event, value: unknown, name: unknown) => {
    let container: ChatContainer

    try {
      container = renameChatContainer(asId(value, 'container id'), asText(name, 'container name'))
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastContainers()

    return container
  })

  ipcMain.handle(ipcChannels.chat.get, (_event, value: unknown) => {
    const session = readSession(asId(value))

    return session ? stateOf(session) : null
  })

  // Ids are matched against the row rather than validated: an unknown one simply answers nothing
  ipcMain.handle(ipcChannels.chat.image, (_event, messageId: unknown, partId: unknown) =>
    typeof messageId === 'string' && typeof partId === 'string'
      ? (readMessageImage(messageId, partId) ?? null)
      : null,
  )

  ipcMain.handle(ipcChannels.chat.markRead, (_event, value: unknown) => {
    try {
      markSessionRead(asId(value))
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastSessions()
  })

  // Reported on navigation only, and a lost report is corrected by the next one, so it needs no reply
  ipcMain.on(ipcChannels.chat.setActive, (event, value: unknown) => {
    setActiveSession(event.sender.id, typeof value === 'string' ? value : null)
  })

  ipcMain.handle(ipcChannels.chat.draft, (_event, value: unknown) => {
    try {
      return readChatDraft(asId(value))
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(
    ipcChannels.chat.saveDraftText,
    (_event, value: unknown, text: unknown, html: unknown, containerId: unknown) => {
      if (typeof text !== 'string' || typeof html !== 'string') {
        throw invalidRequest('draft text')
      }

      try {
        saveDraftText(asId(value), text, html, asId(containerId, 'container id'))
      } catch (error) {
        throw failedFrom(error)
      }
    },
  )

  ipcMain.handle(ipcChannels.chat.draftImages, (_event, value: unknown) => {
    try {
      return readDraftImages(asId(value))
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(ipcChannels.chat.saveDraftImages, (_event, value: unknown, images: unknown) => {
    try {
      writeDraftImages(asId(value), asDraftImages(images))
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(
    ipcChannels.chat.start,
    (
      _event,
      value: unknown,
      containerId: unknown,
      model: unknown,
      effort: unknown,
      mode: unknown,
      text: unknown,
      images: unknown,
    ) => start(asId(value), asId(containerId, 'container id'), model, effort, mode, text, images),
  )

  ipcMain.handle(ipcChannels.chat.send, (_event, value: unknown, text: unknown, images: unknown) =>
    send(asId(value), text, images),
  )

  ipcMain.handle(ipcChannels.chat.regenerate, (_event, value: unknown) => regenerate(asId(value)))

  ipcMain.handle(
    ipcChannels.chat.editResend,
    (_event, value: unknown, messageId: unknown, text: unknown, images: unknown) =>
      editResend(asId(value), asId(messageId, 'message id'), text, images),
  )

  ipcMain.handle(ipcChannels.chat.rollbackPreview, (_event, value: unknown, messageId: unknown) =>
    rollbackPreview(asId(value), asId(messageId, 'message id')),
  )

  ipcMain.handle(
    ipcChannels.chat.rollback,
    (_event, value: unknown, messageId: unknown, restore: unknown) =>
      rollback(asId(value), asId(messageId, 'message id'), restore),
  )

  ipcMain.handle(ipcChannels.chat.setEffort, (_event, value: unknown, effort: unknown) =>
    setEffort(asId(value), effort),
  )

  ipcMain.handle(ipcChannels.chat.setMode, (_event, value: unknown, mode: unknown) =>
    setMode(asId(value), mode),
  )

  ipcMain.handle(ipcChannels.chat.modes, () => chatModeInfoOf(resolveChatModes()))

  // The settings page opens a mode file where it lives; a built-in has no file to show
  ipcMain.handle(ipcChannels.chat.revealMode, (_event, file: unknown) => {
    if (typeof file === 'string' && file.length > 0) {
      shell.showItemInFolder(file)
    }
  })

  ipcMain.handle(ipcChannels.chat.openModesFolder, async () => {
    const folder = chatModesDir()

    // The folder is where a user's first mode goes: opening a missing one would just fail
    mkdirSync(folder, { recursive: true })
    await shell.openPath(folder)
  })

  ipcMain.handle(ipcChannels.chat.refreshContext, (_event, value: unknown) =>
    refreshContext(asId(value)),
  )

  ipcMain.handle(ipcChannels.chat.abort, (_event, value: unknown) => abortRun(asId(value)))

  // The conversation has to be idle, so the summary reads a history nothing is appending to
  ipcMain.handle(ipcChannels.chat.compact, async (_event, value: unknown) => {
    const id = asId(value)
    const session = load(id)
    const { providers, provider } = await assertModel(session.model)
    const result = await compactChatSession(session, providers, provider)

    // The reason is already in the main-process log; the window only needs to know it failed. A
    // summary that could not be stored is reported the same way: replaying it once would lose it
    if (result.status === 'failed' || (result.status === 'compacted' && !result.persisted)) {
      throw new AppError('chat.compactionFailed')
    }

    if (result.status === 'compacted') {
      return 'compacted'
    }

    return result.status === 'noop' && result.reason === 'no-cut'
      ? 'nothing-to-cut'
      : 'not-worth-cutting'
  })

  // The run pushes the state the form came from, so answering only has to hand the answers over
  ipcMain.handle(ipcChannels.chat.answerQuestion, (_event, requestId: unknown, answers: unknown) =>
    answerQuestion(asId(requestId), asAnswers(answers)),
  )

  ipcMain.handle(ipcChannels.chat.answerLimit, (_event, requestId: unknown, decision: unknown) =>
    answerLimit(asId(requestId), asLimitDecision(decision)),
  )

  ipcMain.handle(
    ipcChannels.chat.answerApproval,
    (_event, requestId: unknown, decision: unknown, remember: unknown) =>
      answerApproval(asId(requestId), asApprovalDecision(decision), remember === true),
  )

  ipcMain.handle(ipcChannels.chat.setModel, (_event, value: unknown, ref: unknown) =>
    setModel(asId(value), asModelRef(ref)),
  )

  ipcMain.handle(ipcChannels.chat.renameSession, (_event, value: unknown, title: unknown) => {
    let session: ChatSession

    try {
      session = renameChatSession(asId(value), asText(title, 'session title'))
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastSessions()
    // The window that has the renamed conversation on screen reads the title from its state, not
    // from the list
    emitState(session)
  })

  ipcMain.handle(ipcChannels.chat.duplicate, (_event, value: unknown, untilSeq: unknown) => {
    const newId = randomUUID()

    duplicateSession({
      sourceId: asId(value),
      newId,
      ...(typeof untilSeq === 'number' && Number.isFinite(untilSeq)
        ? { untilSeq: Math.round(untilSeq) }
        : {}),
    })
    broadcastSessions()

    return { id: newId }
  })

  ipcMain.handle(ipcChannels.chat.archive, (_event, value: unknown) => {
    const id = asId(value)

    try {
      if (readSession(id)) {
        archiveChatSession(id, true)
      } else {
        // A conversation that was never sent has no messages to keep, so there is nothing to archive
        deleteChatSession(id)
      }
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastSessions()
  })

  ipcMain.handle(ipcChannels.chat.unarchive, (_event, value: unknown) => {
    try {
      archiveChatSession(asId(value), false)
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastSessions()
  })

  ipcMain.handle(ipcChannels.chat.deleteChat, (_event, value: unknown) => {
    const id = asId(value)

    // Stop the stream first: a run that keeps writing into a session that no longer exists would
    // broadcast a state the sidebar can no longer place.
    dropRun(id)

    try {
      deleteChatSession(id)
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastSessions()
  })
}
