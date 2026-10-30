import type {
  ChatAnswer,
  ChatAnswers,
  ChatApprovalDecision,
  ChatContainer,
  ChatLimitDecision,
  ChatModelRef,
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
import type { OpenDialogOptions } from 'electron'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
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
  recoverInterruptedRuns,
  removeChatContainer,
  renameChatContainer,
  renameChatSession,
  saveDraftText,
  clearSessionFrozenContext,
  startSession,
  updateSessionEffort,
  updateSessionModel,
} from '../../shared/chat/chat-store.js'
import { beginEditRun, beginRegenerateRun, rollbackToPrompt } from '../../shared/chat/chat-store.js'
import { isChatThinkingLevel, isWorkspaceFile } from '../../shared/chat/chat.js'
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
import { credentialStore, withCredentialError } from './credentials.js'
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
    throw invalidFrom(error)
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

/** A store failure is reported as a bad request; its message still has to be scrubbed first. */
const invalidFrom = (error: unknown) =>
  new AppError('chat.invalid', { message: redactSecrets(messageOf(error)) })

const asId = (value: unknown, field = 'session id') => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('chat.invalid', { message: field })
  }

  return value
}

const asContainerId = (value: unknown) => asId(value, 'container id')

const asText = (value: unknown, field: string) => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('chat.invalid', { message: field })
  }

  return value.trim()
}

const asPrompt = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError('chat.invalid', { message: 'empty prompt' })
  }

  return value.trim()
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
    throw new AppError('chat.invalid', { message: 'answers' })
  }

  return { selected: value.selected, freeText: value.freeText, skipped: value.skipped }
}

const asAnswers = (value: unknown): ChatAnswers => {
  if (!isRecord(value)) {
    throw new AppError('chat.invalid', { message: 'answers' })
  }

  return Object.fromEntries(
    Object.entries(value).map(([header, answer]) => [header, asAnswer(answer)]),
  )
}

const asLimitDecision = (value: unknown): ChatLimitDecision => {
  if (value !== 'continue' && value !== 'stop') {
    throw new AppError('chat.invalid', { message: 'limit decision' })
  }

  return value
}

const asApprovalDecision = (value: unknown): ChatApprovalDecision => {
  if (value !== 'approved' && value !== 'rejected') {
    throw new AppError('chat.invalid', { message: 'approval decision' })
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
    throw new AppError('chat.invalid', { message: 'container path' })
  }

  // Canonical before it is stored: the same folder reached through a symlink or a short name must
  // resolve to the container that already exists rather than create a second one.
  const target = canonicalPath(value)
  const kind = containerKindOf(target)

  return kind ? containerFromPath(kind, target) : null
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

  return containerFromPath(kind, canonicalPath(picked.filePaths[0]))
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

const send = (id: string, text: unknown): ChatSessionState => {
  const body = asPrompt(text)

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const { providers, provider } = assertModel(load(id).model)
  const runId = randomUUID()

  try {
    // The prompt and the lease are one transaction: from here on, a crash leaves a recoverable run
    // instead of a question with no answer.
    beginRun({ sessionId: id, runId, replyId: randomUUID(), prompt: body })
  } catch (error) {
    throw invalidFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider)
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

  if (isBusy(id)) {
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
    throw invalidFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider)
}

const regenerate = (id: string): ChatSessionState => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  const { providers, provider } = assertModel(session.model)
  const runId = randomUUID()

  try {
    beginRegenerateRun({ sessionId: id, runId, replyId: randomUUID() })
  } catch (error) {
    throw invalidFrom(error)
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
    throw invalidFrom(error)
  }

  // The frozen tool list is gone, so what lazy loading remembered no longer matches it
  forgetLoadedTools(id)
}

const editResend = (id: string, messageId: string, text: unknown): ChatSessionState => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const session = load(id)
  const { providers, provider } = assertModel(session.model)
  const runId = randomUUID()

  try {
    beginEditRun({
      sessionId: id,
      messageId,
      runId,
      replyId: randomUUID(),
      text: asPrompt(text),
    })
  } catch (error) {
    throw invalidFrom(error)
  }

  return beginTurn(load(id), runId, providers, provider)
}

const rollback = (id: string, messageId: string): ChatSessionState => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  try {
    rollbackToPrompt({ sessionId: id, messageId })
  } catch (error) {
    throw invalidFrom(error)
  }

  const next = load(id)
  emitState(next)
  broadcastSessions()

  return stateOf(next)
}

const setModel = (id: string, ref: ChatModelRef): ChatSessionState => {
  if (isBusy(id)) {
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

  ipcMain.handle(ipcChannels.chat.catalog, catalog)
  ipcMain.handle(ipcChannels.chat.list, () => listSummaries())
  ipcMain.handle(ipcChannels.chat.containers, () => listChatContainers())

  ipcMain.handle(ipcChannels.chat.addContainer, (_event, kind: unknown) => pickContainer(kind))
  ipcMain.handle(ipcChannels.chat.addContainerPath, (_event, path: unknown) =>
    addContainerByPath(path),
  )

  ipcMain.handle(ipcChannels.chat.removeContainer, (_event, value: unknown) => {
    try {
      removeChatContainer(asContainerId(value))
    } catch (error) {
      throw invalidFrom(error)
    }

    broadcastContainers()
    broadcastSessions()
  })

  ipcMain.handle(ipcChannels.chat.renameContainer, (_event, value: unknown, name: unknown) => {
    let container: ChatContainer

    try {
      container = renameChatContainer(asContainerId(value), asText(name, 'container name'))
    } catch (error) {
      throw invalidFrom(error)
    }

    broadcastContainers()

    return container
  })

  ipcMain.handle(ipcChannels.chat.get, (_event, value: unknown) => {
    const session = readSession(asId(value))

    return session ? stateOf(session) : null
  })

  ipcMain.handle(ipcChannels.chat.markRead, (_event, value: unknown) => {
    try {
      markSessionRead(asId(value))
    } catch (error) {
      throw invalidFrom(error)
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
      throw invalidFrom(error)
    }
  })

  ipcMain.handle(
    ipcChannels.chat.saveDraftText,
    (_event, value: unknown, text: unknown, containerId: unknown) => {
      if (typeof text !== 'string') {
        throw new AppError('chat.invalid', { message: 'draft text' })
      }

      try {
        saveDraftText(asId(value), text, asContainerId(containerId))
      } catch (error) {
        throw invalidFrom(error)
      }
    },
  )

  ipcMain.handle(
    ipcChannels.chat.start,
    (
      _event,
      value: unknown,
      containerId: unknown,
      model: unknown,
      effort: unknown,
      text: unknown,
    ) => start(asId(value), asContainerId(containerId), model, effort, text),
  )

  ipcMain.handle(ipcChannels.chat.send, (_event, value: unknown, text: unknown) =>
    send(asId(value), text),
  )

  ipcMain.handle(ipcChannels.chat.regenerate, (_event, value: unknown) => regenerate(asId(value)))

  ipcMain.handle(
    ipcChannels.chat.editResend,
    (_event, value: unknown, messageId: unknown, text: unknown) =>
      editResend(asId(value), asId(messageId, 'message id'), text),
  )

  ipcMain.handle(ipcChannels.chat.rollback, (_event, value: unknown, messageId: unknown) =>
    rollback(asId(value), asId(messageId, 'message id')),
  )

  ipcMain.handle(ipcChannels.chat.setEffort, (_event, value: unknown, effort: unknown) =>
    setEffort(asId(value), effort),
  )

  ipcMain.handle(ipcChannels.chat.refreshContext, (_event, value: unknown) =>
    refreshContext(asId(value)),
  )

  ipcMain.handle(ipcChannels.chat.abort, (_event, value: unknown) => abortRun(asId(value)))

  // The conversation has to be idle, so the summary reads a history nothing is appending to
  ipcMain.handle(ipcChannels.chat.compact, async (_event, value: unknown) => {
    const id = asId(value)
    const session = load(id)
    const { providers, provider } = assertModel(session.model)
    const result = await compactChatSession(session, providers, provider)

    // The reason is already in the main-process log; the window only needs to know it failed. A
    // summary that could not be stored is reported the same way: replaying it once would lose it
    if (result.status === 'failed' || (result.status === 'compacted' && !result.persisted)) {
      throw new AppError('chat.compactionFailed')
    }

    return result.status === 'compacted' ? 'compacted' : 'noop'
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
      throw invalidFrom(error)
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
      throw invalidFrom(error)
    }

    broadcastSessions()
  })

  ipcMain.handle(ipcChannels.chat.unarchive, (_event, value: unknown) => {
    try {
      archiveChatSession(asId(value), false)
    } catch (error) {
      throw invalidFrom(error)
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
      throw invalidFrom(error)
    }

    broadcastSessions()
  })
}
