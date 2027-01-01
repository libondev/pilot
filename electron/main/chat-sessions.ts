import type {
  ChatAgentRef,
  ChatAnswer,
  ChatAnswers,
  ChatApprovalDecision,
  ChatContainer,
  ChatDraftImage,
  ChatEffortLevel,
  ChatImage,
  ChatLimitDecision,
  ChatModelRef,
  ChatPromptInfo,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSession,
  ChatSessionRef,
  ChatThinkingLabels,
  ChatThinkingLevel,
  ChatModelCatalog,
  ModelChoice,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type {
  ModelDefinition,
  ModelProvider,
} from '../../shared/providers/model-provider-schema.js'
import { cleanupSessionResources } from '@earendil-works/pi-ai/session-resources'
import { ipcMain } from 'electron'
import { LRUCache } from 'lru-cache'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { access, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, posix } from 'node:path'
import { isAgentId } from '../../shared/agents/profile.js'
import { reclaimSpace } from '../../shared/chat/chat-db.js'
import { assertSessionIdle, recoverInterruptedRuns } from '../../shared/chat/chat-lease.js'
import {
  addChatContainer,
  addChatContainerRoot,
  archiveChatSession,
  childSessionIdsOf,
  deleteChatSession,
  duplicateSession,
  listChatContainers,
  listChatUsageRows,
  listDescendantUsageRows,
  markSessionRead,
  readChatDraft,
  readChatMessage,
  readChatMessagesBefore,
  readChatSession,
  readChatSessionMeta,
  readChatSessionView,
  readChatToolCalls,
  readMessageImage,
  readSessionPromptParts,
  addMessageUsage,
  readToolImages,
  replaceToolImages,
  removeChatContainer,
  removeChatContainerRoot,
  renameChatContainer,
  renameChatSession,
  saveChatDraft,
  updateSessionEffort,
  updateSessionModel,
  updateSessionTodos,
  exportChatSession,
  importChatSession,
  rollbackToPrompt,
  type ChatArchive,
} from '../../shared/chat/chat-store.js'
import { switchReplyVariant } from '../../shared/chat/chat-variant-store.js'
import { wireMessageOf } from '../../shared/chat/chat-wire.js'
import {
  chatImageBytesOf,
  chatSessionIdPattern,
  isChatEffortLevel,
  isChatImageMimeType,
  isWorkspaceFile,
  isValidAgentRef,
  maxChatAgentRefs,
  maxChatImages,
  maxChatImagesTotalBytes,
  maxChatSessionRefs,
} from '../../shared/chat/chat.js'
import {
  hasDraftImages,
  readDraftImages,
  writeDraftImages,
} from '../../shared/chat/draft-images.js'
import { readPromptUpdate } from '../../shared/chat/prompt-updates.js'
import {
  deleteSharedNote,
  listSharedNotes,
  listSharedTasks,
  renameSharedNote,
  writeSharedNote,
} from '../../shared/chat/shared-store.js'
import { canonicalPath, readWorkspaceRoots } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { fileNameOf } from '../../shared/core/file-name.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { isBase64 } from '../../shared/core/image-bytes.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { CredentialError } from '../../shared/credentials/credential-store.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { modelHasRole, modelLimitsOf } from '../../shared/providers/model-provider-schema.js'
import { createModelRuntime, findProviderModel } from '../../shared/providers/model-runtime.js'
import { isSquadId } from '../../shared/squads/squad.js'
import { generateImageParamsOf } from '../../shared/tools/generate-image-params.js'
import { pictureToolOf } from '../../shared/tools/generate-image.js'
import { setLocalAvailabilityResolver } from '../../shared/workspace/availability.js'
import {
  isLocalConnectionId,
  localConnectionId,
  type WorkspaceLocation,
} from '../../shared/workspace/connections.js'
import { agentFor } from './agents.js'
import { stopSessionBackground } from './background/registry.js'
import { closeTabsOfSession, pushState } from './browser/index.js'
import { answerApproval, answerRestoredApproval } from './chat-approval.js'
import {
  broadcastContainers,
  broadcastSessions,
  emitMessages,
  emitMessagesReset,
  emitSession,
  emitSharedBoard,
  emitSharedNotes,
  emitSharedTasks,
  emitState,
  emitSubagents,
  listSubagentSummaries,
  listSummaries,
  setActiveSession,
  stateOfWindow,
} from './chat-broadcast.js'
import { instanceId, startInstance } from './chat-instance.js'
import { answerLimit } from './chat-limits.js'
import { answerQuestion, answerRestoredQuestion } from './chat-questions.js'
import { createChatQueueActions } from './chat-queue-actions.js'
import {
  clearRunSettledListeners,
  compactChatSession,
  configureChatRunHooks,
  regenerateChatTitle,
} from './chat-run.js'
import { abortRun, dropRuntime, isBusy, setCascadeAbort } from './chat-runtime.js'
import { createChatSessionActions } from './chat-session-actions.js'
import { createSubagentManager } from './chat-subagents.js'
import { usageOverview } from './chat-usage.js'
import { applyRollback, collectSnapshots, planRollback, turnBefore } from './checkpoints.js'
import { credentialStore, withCredentialError } from './credentials.js'
import { workspaceRootsOf } from './default-workspace.js'
import { pickPaths, pickSavePath } from './dialogs.js'
import { copyChatImage, saveChatImage } from './downloads.js'
import { dispatch } from './hooks/dispatch.js'
import { emitHookEvent } from './hooks/emit.js'
import { clearHookReminders } from './hooks/reminders.js'
import { clearSessionHooks } from './hooks/session-hooks.js'
import { drawPicture, readReferenceImages } from './image-draw.js'
import { readMessageThumb } from './image-thumbs.js'
import { DEFAULT_IMAGE_LIMITS, fitChatImages, resolveImageLimits } from './images/index.js'
import { forgetInstructionAnnouncements } from './instructions.js'
import { logError, logWarn } from './log.js'
import { cachedModelProviders } from './model-providers.js'
import { createSharedBoardRouter } from './shared-board-router.js'
import { resolveSquadContext } from './squad-runtime.js'
import { squadFor } from './squads.js'
import { buildSubagentTimeline } from './subagent-timeline.js'
import { promptSkills } from './system-prompt.js'
import { createPathResolver } from './tools/paths.js'
import { readWorkspaceConnection, subscribeConnectionStates } from './workspace/registry.js'

/**
 * The IPC surface of the chat: one handler per channel, validating its input and calling the store or
 * the run engine. No streaming, tool execution or prompt assembly happens here.
 */

const readSession = (id: string): ChatSession | undefined => {
  try {
    return readChatSession(id)
  } catch (error) {
    throw failedFrom(error)
  }
}

const emitSessionEnd = (id: string, reason: 'clear' | 'other', roots: readonly NamedRoot[]) =>
  emitHookEvent(
    'SessionEnd',
    { hook_event_name: 'SessionEnd', reason },
    { sessionId: id, cwd: roots[0].path, roots: roots.map((root) => root.path) },
  )

/** What the conversation's next request carries as its fixed prefix, without building it. */
const promptInfoOf = (id: string): ChatPromptInfo | null => {
  const parts = readSessionPromptParts(id)

  if (!parts) {
    return null
  }

  const update = readPromptUpdate(id)

  return {
    systemPrompt: parts.systemPrompt,
    tools: parts.toolNames ?? [],
    skills: promptSkills(parts.systemPrompt),
    updates: update?.text ?? null,
    updateSeq: update?.seq ?? null,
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
  const providers = cachedModelProviders()
  const found = findProviderModel(providers, ref)

  if (!found) {
    throw new AppError('chat.modelMissing', undefined, {
      detail: `no such model: ${ref.providerId}/${ref.modelId}`,
    })
  }

  // A disabled provider must not answer, so a conversation already pointing at one is told on send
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

const asEffort = (value: unknown): ChatEffortLevel => {
  if (!isChatEffortLevel(value)) {
    throw invalidRequest('thinking level')
  }

  return value
}

/** A request the app could not act on: the detail is for the log, the user gets a catalog sentence. */
const invalidRequest = (detail: string) => new AppError('chat.invalid', undefined, { detail })

/**
 * A store or filesystem failure is not a bad request. The reason goes to the log (platform-specific
 * English), the user gets an action they can take, and a coded error passes through with its detail.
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

/** An agent id from the window, valid only while that file is visible from the conversation's folders. */
const asAgentId = async (value: unknown, roots: readonly NamedRoot[]): Promise<string | null> => {
  if (!isAgentId(value)) {
    return null
  }

  return (await agentFor(roots, value)) ? value : null
}

const asSquadId = async (value: unknown, roots: readonly NamedRoot[]): Promise<string | null> => {
  if (!isSquadId(value)) {
    return null
  }

  return (await squadFor(roots, value)) ? value : null
}

const asPrompt = (value: unknown, withImages: boolean) => {
  if (typeof value !== 'string' || (!value.trim() && !withImages)) {
    throw invalidRequest('empty prompt')
  }

  return value.trim()
}

/**
 * Dropped when it matches what is sent: a `/` command expands to its template for the model, while the
 * reader keeps seeing `/name args`.
 */
const asDisplay = (value: unknown, prompt: string) => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (typeof value !== 'string') {
    throw invalidRequest('display')
  }

  const display = value.trim()

  return display && display !== prompt ? display : undefined
}

const asSessionRefs = (value: unknown): ChatSessionRef[] => {
  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value) || value.length > maxChatSessionRefs) {
    throw invalidRequest('session references')
  }

  const seen = new Set<string>()
  const refs: ChatSessionRef[] = []

  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.sessionId !== 'string' ||
      !chatSessionIdPattern.test(entry.sessionId) ||
      typeof entry.title !== 'string'
    ) {
      throw invalidRequest('session references')
    }

    if (seen.has(entry.sessionId)) {
      continue
    }

    seen.add(entry.sessionId)
    refs.push({
      sessionId: entry.sessionId,
      title: entry.title.trim().slice(0, 200),
    })
  }

  return refs
}

const asAgentRefs = (value: unknown): ChatAgentRef[] => {
  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value) || value.length > maxChatAgentRefs) {
    throw invalidRequest('agent references')
  }

  const seen = new Set<string>()
  const refs: ChatAgentRef[] = []

  for (const entry of value) {
    if (!isValidAgentRef(entry)) {
      throw invalidRequest('agent references')
    }

    if (seen.has(entry.agentId)) {
      continue
    }

    seen.add(entry.agentId)
    refs.push({
      agentId: entry.agentId,
      name: entry.name.trim().slice(0, 200),
    })
  }

  return refs
}

const readPrompt = (
  text: unknown,
  images: unknown,
  display?: unknown,
  sessionRefs?: unknown,
  agentRefs?: unknown,
) => {
  const attached = asImages(images)
  const refs = asSessionRefs(sessionRefs)
  const agents = asAgentRefs(agentRefs)
  const body = asPrompt(text, attached.length > 0 || refs.length > 0)

  return {
    attached,
    body,
    shown: asDisplay(display, body),
    sessionRefs: refs,
    agentRefs: agents,
  }
}

/** Allow larger raw screenshots/BMPs at upload time; fitting shrinks them before storage. */
const maxRawUploadImageBytes = 20 * 1024 * 1024

const fitPromptImages = async (
  images: readonly ChatImage[],
  modelRef?: ChatModelRef,
): Promise<{ images: ChatImage[]; notes: readonly string[] }> => {
  if (images.length === 0) {
    return { images: [], notes: [] }
  }

  let limits = DEFAULT_IMAGE_LIMITS

  if (modelRef) {
    const found = findProviderModel(cachedModelProviders(), modelRef)

    if (found) {
      limits = resolveImageLimits(found.model as Parameters<typeof resolveImageLimits>[0])
    }
  }

  const fitted = await fitChatImages(images, limits)
  const total = fitted.images.reduce((sum, image) => sum + chatImageBytesOf(image.data), 0)

  if (total > maxChatImagesTotalBytes) {
    throw new AppError('chat.imagesTooLarge')
  }

  return fitted
}

const queueActions = createChatQueueActions({
  readPrompt,
  fitPromptImages,
  load,
  readSession,
  assertModel,
  failedFrom,
})
const {
  send,
  afterRun: handleRunSettled,
  enqueue,
  steer,
  removeQueued,
  takeQueued,
  sendQueuedNow,
} = queueActions

const subagentManager = createSubagentManager({
  queueActions,
  readSession,
  load,
  notifyParent: (parentId, prompt, display) =>
    queueActions.enqueue(parentId, prompt, [], display, undefined, undefined, { internal: true }),
})

const sharedBoardRouter = createSharedBoardRouter({
  readSession,
  listChildren: (parentId) => listSubagentSummaries(parentId),
  rootsOf: workspaceRootsOf,
  resolveSquadContext,
  enqueue: (sessionId, prompt, display) =>
    queueActions.enqueue(sessionId, prompt, [], display, undefined, undefined, { internal: true }),
  spawnMember: async ({ rootSession, roots, squadContext, agentId, prompt, title }) => {
    const { providers, provider } = await assertModel(rootSession.model)
    const models = createModelRuntime(providers, async (entry) =>
      entry.credentialId ? await credentialStore.get(entry.credentialId) : undefined,
    )
    const model = models.getModel(provider.id, rootSession.model.modelId)

    if (!model) {
      throw new Error(`Model ${provider.id}/${rootSession.model.modelId} not found.`)
    }

    const leaderAgent = rootSession.agentId
      ? await agentFor(roots, rootSession.agentId)
      : squadContext.leader
    const host = subagentManager.forParent({
      session: rootSession,
      providers,
      model,
      agent: leaderAgent,
      roots,
      squadContext,
      signal: new AbortController().signal,
    })

    await host.spawn({
      agentId,
      prompt,
      title,
      background: true,
      skipDispatchBoard: true,
    })
  },
  emitBoard: emitSharedBoard,
})

const resetWakeupsIfUserRoot = (sessionId: string) => {
  if (!readChatSessionMeta(sessionId)?.parentSessionId) {
    sharedBoardRouter.resetWakeups(sessionId)
  }
}

const withChildTracking = async <T>(sessionId: string, run: () => Promise<T>): Promise<T> => {
  const parentId = readChatSessionMeta(sessionId)?.parentSessionId ?? null

  if (!parentId) {
    return run()
  }

  const wasTracked = subagentManager.isTracked(parentId, sessionId)

  subagentManager.trackChild(parentId, sessionId)

  try {
    return await run()
  } catch (error) {
    if (!wasTracked) {
      subagentManager.untrackChild(parentId, sessionId)
    }

    throw error
  }
}

const { start, regenerate, continueReply, editResend } = createChatSessionActions({
  readPrompt,
  readSession,
  readViewState: (id) => {
    const view = readChatSessionView(id)

    if (!view) {
      throw new AppError('chat.notFound')
    }

    return stateOfWindow(view.session, view.history)
  },
  load,
  asAgentId,
  asSquadId,
  asModelRef,
  asEffort,
  queue: queueActions,
})

/** An answer to a restored pause takes the interrupted reply on, as if the user had pressed Continue. */
const resumeAfterRestoredPause = async (sessionId: string) => {
  try {
    await withChildTracking(sessionId, () => continueReply(sessionId))
  } catch (error) {
    logError('chat', 'failed to continue after answering a restored pause', error)
  }
}

/** From the renderer's clipboard, so validated here: an endpoint rejects a bad or oversized one late. */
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
      (!isChatImageMimeType(entry.mimeType) && entry.mimeType !== 'image/bmp') ||
      !isBase64(entry.data) ||
      chatImageBytesOf(entry.data) > maxRawUploadImageBytes
    ) {
      throw invalidRequest('images')
    }

    return {
      data: entry.data,
      mimeType: entry.mimeType as ChatImage['mimeType'],
      ...(typeof entry.name === 'string' && entry.name ? { name: entry.name.slice(0, 200) } : {}),
    }
  })

  return images
}

/**
 * The same checks as a prompt's, plus the id. That id becomes a file name, so anything that is not a
 * uuid is refused rather than escaped.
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
  if (value !== 'continue' && value !== 'stop' && value !== 'unlimited') {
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
          roots: [
            {
              id: randomUUID(),
              connectionId: localConnectionId,
              path: canonicalPath(target),
              name: null,
            },
          ],
          file: null,
        })
      : addChatContainer({
          kind: 'workspace',
          name: basename(target, '.code-workspace'),
          // Unreadable, but its conversations are in the database: shown as unavailable, not dropped
          roots: readWorkspaceRoots(target) ?? [],
          file: target,
        })

  markLocalRootsChanged()
  broadcastContainers()

  const added = container.roots[0]?.path

  if (added) {
    emitHookEvent(
      'DirectoryAdded',
      { hook_event_name: 'DirectoryAdded', source: 'workspace_add', path: added },
      { cwd: added, roots: container.roots.map((root) => root.path) },
    )
  }

  return container
}

/**
 * Decided by what is on disk: a folder is a workspace, a `.code-workspace` file is an import, anything
 * else is not ours.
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

  // Canonical before storing: the same folder via a symlink or short name must resolve to the one container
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

const addContainerRoot = async (value: unknown): Promise<ChatContainer | null> => {
  const id = asId(value, 'container id')
  const [picked] = await pickPaths({ properties: ['openDirectory'] })

  if (!picked) {
    return null
  }

  let container: ChatContainer

  try {
    const added = canonicalPath(picked)
    const before = listChatContainers().find((entry) => entry.id === id)?.roots.length ?? 0
    container = addChatContainerRoot(id, {
      id: randomUUID(),
      connectionId: localConnectionId,
      path: added,
      name: null,
    })

    if (container.roots.length > before) {
      markLocalRootsChanged()
      emitHookEvent(
        'DirectoryAdded',
        { hook_event_name: 'DirectoryAdded', source: 'workspace_add', path: added },
        { cwd: added, roots: container.roots.map((root) => root.path) },
      )
    }
  } catch (error) {
    throw failedFrom(error)
  }

  broadcastContainers()

  return container
}

const parseLocation = (value: unknown): WorkspaceLocation => {
  if (!isRecord(value)) {
    throw invalidRequest('workspace location')
  }

  const connectionId = typeof value.connectionId === 'string' ? value.connectionId.trim() : ''
  const path = typeof value.path === 'string' ? value.path.trim() : ''

  if (!connectionId || !path) {
    throw invalidRequest('workspace location')
  }

  return { connectionId, path }
}

/** A local folder must exist and resolves through symlinks; a remote path is POSIX and stays as given. */
const resolvedLocation = (location: WorkspaceLocation): WorkspaceLocation => {
  if (!readWorkspaceConnection(location.connectionId)) {
    throw new AppError('chat.connectionMissing')
  }

  if (isLocalConnectionId(location.connectionId)) {
    const target = canonicalPath(location.path)
    let isDirectory = false

    try {
      isDirectory = statSync(target).isDirectory()
    } catch {
      isDirectory = false
    }

    if (!isDirectory) {
      throw invalidRequest('workspace folder')
    }

    return { connectionId: location.connectionId, path: target }
  }

  if (!posix.isAbsolute(location.path)) {
    throw invalidRequest('workspace path')
  }

  return { connectionId: location.connectionId, path: posix.normalize(location.path) }
}

const containerFromLocation = (request: unknown): ChatContainer => {
  if (!isRecord(request) || request.kind !== 'folder') {
    throw invalidRequest('container kind')
  }

  const location = resolvedLocation(parseLocation(request))
  const container = addChatContainer({
    kind: 'folder',
    name: isLocalConnectionId(location.connectionId)
      ? basename(location.path) || location.path
      : fileNameOf(location.path) || location.path,
    roots: [
      { id: randomUUID(), connectionId: location.connectionId, path: location.path, name: null },
    ],
    file: null,
  })

  markLocalRootsChanged()
  broadcastContainers()
  emitHookEvent(
    'DirectoryAdded',
    { hook_event_name: 'DirectoryAdded', source: 'workspace_add', path: location.path },
    { cwd: location.path, roots: container.roots.map((root) => root.path) },
  )

  return container
}

const addContainerRootByLocation = (idValue: unknown, locationValue: unknown): ChatContainer => {
  const id = asId(idValue, 'container id')
  const location = resolvedLocation(parseLocation(locationValue))
  const before = listChatContainers().find((entry) => entry.id === id)?.roots.length ?? 0
  let container: ChatContainer

  try {
    container = addChatContainerRoot(id, {
      id: randomUUID(),
      connectionId: location.connectionId,
      path: location.path,
      name: null,
    })

    if (container.roots.length > before) {
      markLocalRootsChanged()
      emitHookEvent(
        'DirectoryAdded',
        { hook_event_name: 'DirectoryAdded', source: 'workspace_add', path: location.path },
        { cwd: location.path, roots: container.roots.map((root) => root.path) },
      )
    }
  } catch (error) {
    throw failedFrom(error)
  }

  broadcastContainers()

  return container
}

const removeContainerRoot = (value: unknown, index: unknown): ChatContainer => {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    throw invalidRequest('root index')
  }

  let container: ChatContainer

  try {
    container = removeChatContainerRoot(asId(value, 'container id'), index)
  } catch (error) {
    throw failedFrom(error)
  }

  broadcastContainers()

  return container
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
    const providers = cachedModelProviders()
    const entries = withCredentialError(() => credentialStore.list())
    const credentialIds = new Set(entries.map((entry) => entry.id))
    const choiceOf = (provider: ModelProvider, model: ModelDefinition): ModelChoice => ({
      providerId: provider.id,
      providerName: provider.name,
      modelId: model.id,
      modelName: model.name ?? model.id,
      thinkingLevels: model.thinkingLevels ?? [],
      thinkingLevelLabels: thinkingLabelsOf(model),
      ...(model.defaultThinkingLevel ? { defaultThinkingLevel: model.defaultThinkingLevel } : {}),
      ...modelLimitsOf(model),
      ...(model.cost ? { cost: model.cost } : {}),
      ...(model.modalities ? { vision: model.modalities.input.includes('image') } : {}),
      available:
        provider.auth === 'none' ||
        (provider.credentialId !== undefined && credentialIds.has(provider.credentialId)),
    })
    // Disabled providers contribute no models: the select groups by provider, so no empty header shows
    const enabled = providers.filter((provider) => provider.disabled !== true)

    return {
      // A model may serve both lists: roles decide, not a single image flag
      models: enabled.flatMap((provider) =>
        provider.models
          .filter((model) => modelHasRole(model, 'chat'))
          .map((model) => choiceOf(provider, model)),
      ),
      imageModels: enabled.flatMap((provider) =>
        provider.models
          .filter((model) => modelHasRole(model, 'image'))
          .map((model) => choiceOf(provider, model)),
      ),
      decisionModels: enabled.flatMap((provider) =>
        provider.models
          .filter((model) => modelHasRole(model, 'decision'))
          .map((model) => choiceOf(provider, model)),
      ),
      error: null,
    }
  } catch (error) {
    return { models: [], imageModels: [], decisionModels: [], error: messageOf(error) }
  }
}

const imageFailure = (error: unknown) => {
  if (error instanceof AppError) {
    return failedFrom(error)
  }

  logWarn('chat', `image regeneration failed: ${redactSecrets(messageOf(error))}`)

  return new AppError('chat.imageFailed', undefined, { detail: redactSecrets(messageOf(error)) })
}

/** One redraw per picture, so the card's cancel reaches the request it started. */
const imageRedraws = new Map<string, AbortController>()

const redrawKey = (messageId: string, partId: string) => `${messageId}:${partId}`

/** Re-runs one `generate_image` call, replacing every picture it returned. */
const regenerateImage = async (messageId: string, partId: string): Promise<void> => {
  const found = readToolImages(messageId, partId)

  if (!found || !pictureToolOf(found.name)?.redraw) {
    throw new AppError('chat.imageMissing')
  }

  // A run still writing owns the reply and its usage: redrawing now would race the finish
  if (isBusy(found.sessionId)) {
    throw new AppError('chat.busy')
  }

  const params = generateImageParamsOf(found.input)

  if (!params) {
    throw new AppError('chat.imageMissing')
  }

  const key = redrawKey(messageId, partId)
  // A second press replaces the first: the older picture is one nobody is waiting for
  imageRedraws.get(key)?.abort()

  const controller = new AbortController()
  imageRedraws.set(key, controller)

  try {
    const images = params.images?.length
      ? await readReferenceImages(
          params.images,
          createPathResolver(workspaceRootsOf(readSession(found.sessionId)?.containerId)),
        )
      : []
    const result = await drawPicture(params.prompt, {
      ...(images.length > 0 ? { images } : {}),
      ...(params.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
      ...(params.size ? { size: params.size } : {}),
      signal: controller.signal,
    })

    if (controller.signal.aborted || isBusy(found.sessionId)) {
      return
    }

    if (result.request) {
      addMessageUsage(messageId, result.request)
    }

    if (result.images.length === 0 || !replaceToolImages(messageId, partId, result.images, found)) {
      throw new Error('the image model returned no picture')
    }

    // The reply keeps its place; only the call's pictures changed, and the renderer redraws from this
    const message = readChatMessage(found.sessionId, messageId)

    if (message) {
      emitMessages(found.sessionId, [{ op: 'replace', message }])
    }
  } catch (error) {
    // A cancel is the caller's answer, not a failed draw
    if (!controller.signal.aborted) {
      throw imageFailure(error)
    }
  } finally {
    if (imageRedraws.get(key) === controller) {
      imageRedraws.delete(key)
    }
  }
}

const cancelImageRegeneration = (messageId: string, partId: string) => {
  imageRedraws.get(redrawKey(messageId, partId))?.abort()
}

/** Claims the turn before any await; a failed start gives the claim back. */
const switchVariant = (id: string, messageId: string, direction: unknown): void => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  try {
    switchReplyVariant({
      sessionId: id,
      messageId,
      direction: direction === -1 ? -1 : 1,
    })
  } catch (error) {
    throw failedFrom(error)
  }

  // The reply keeps its row, so a replace op finds it even when a window has only its newest page
  const next = load(id)
  const message = next.messages.find((entry) => entry.id === messageId)

  if (message) {
    emitMessages(next.id, [{ op: 'replace', message: wireMessageOf(message) }])
  }

  emitState(next)
  broadcastSessions()
}

/**
 * The two halves are independent: files back while reading on, or messages cut with the disk untouched.
 * Files are restored first, so a failed restore cannot lose messages while the broken work stays.
 */
const rollback = async (
  id: string,
  messageId: string,
  restore: unknown,
  confirmation?: string,
): Promise<ChatRollbackOutcome> => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const mode: ChatRollbackRestore =
    restore === 'code' || restore === 'both' ? restore : 'conversation'

  if (mode !== 'code') {
    subagentManager.clearPending(id)

    for (const childId of childSessionIdsOf(id)) {
      abortRun(childId, 'now')
    }
  }

  const plan = await planRollback(id, messageId)

  if (!plan) {
    throw new AppError('chat.rollbackMissingPrompt')
  }

  const applied =
    mode === 'conversation'
      ? { restored: 0, deleted: 0, failed: [] }
      : await applyRollback(plan, confirmation)

  const cutConversation = mode !== 'code' && applied.failed.length === 0

  if (cutConversation) {
    try {
      rollbackToPrompt({ sessionId: id, messageId })
    } catch (error) {
      throw failedFrom(error)
    }

    // The cut took the checkpoints with it; their blobs are what the disk can have back right away
    collectSnapshots()
    reclaimSpace()

    const next = load(id)
    emitMessagesReset(next)
    emitSubagents(id, { broadcastSessions: false })
    emitSharedBoard(id)
    emitSharedTasks(id)
    emitState(next)
    broadcastSessions()
  }

  return applied
}

const rollbackPreview = async (
  id: string,
  messageId: string,
): Promise<ChatRollbackPreview | null> => {
  const plan = await planRollback(id, messageId)

  return plan
    ? {
        messageId: plan.messageId,
        confirmation: plan.confirmation,
        messages: plan.messages,
        files: plan.files.map((file) => ({
          path: file.path,
          action: file.action,
          conflict: file.conflict,
        })),
      }
    : null
}

const modelRefText = (ref: ChatModelRef) => `${ref.providerId}/${ref.modelId}`

const setModel = async (id: string, ref: ChatModelRef): Promise<void> => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  await assertModel(ref)

  // The key read above yields: a send that arrived meanwhile has already claimed the conversation
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const meta = readChatSessionMeta(id)

  if (!meta) {
    throw new AppError('chat.notFound')
  }

  if (!meta.model) {
    throw new AppError('chat.notFound')
  }

  const fromModel = modelRefText(meta.model)
  const toModel = modelRefText(ref)
  const roots = workspaceRootsOf(meta.containerId)
  const pre = await dispatch(
    'PreModelSwitch',
    { hook_event_name: 'PreModelSwitch', from_model: fromModel, to_model: toModel },
    {
      signal: new AbortController().signal,
      sessionId: id,
      cwd: roots[0].path,
      roots: roots.map((root) => root.path),
      rootConnectionId: roots[0]?.connectionId,
      ...(meta.effort ? { effort: meta.effort } : {}),
    },
  )

  if (pre.blockReason) {
    throw new AppError('hooks.modelSwitchBlocked', { reason: pre.blockReason })
  }

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const freshMeta = readChatSessionMeta(id)

  if (!freshMeta) {
    throw new AppError('chat.notFound')
  }

  updateSessionModel(id, ref)
  emitSession({ ...freshMeta, model: ref })
  broadcastSessions()
  emitHookEvent(
    'PostModelSwitch',
    { hook_event_name: 'PostModelSwitch', from_model: fromModel, to_model: toModel },
    { sessionId: id, cwd: roots[0].path, roots: roots.map((root) => root.path) },
  )
}

const setEffort = (id: string, value: unknown): void => {
  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const effort = asEffort(value)
  const meta = readChatSessionMeta(id)

  if (!meta) {
    throw new AppError('chat.notFound')
  }

  updateSessionEffort(id, effort)
  emitSession({ ...meta, effort })
}

const archiveFileName = (title: string) => {
  const name = title
    .trim()
    // Control characters are never valid in a file name and some file systems reject them outright
    .replace(/\p{Cc}/gu, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .slice(0, 80)

  return `${name || 'chat'}.json`
}

const isChatArchive = (value: unknown): value is ChatArchive => {
  if (!value || typeof value !== 'object') {
    return false
  }

  const archive = value as Partial<ChatArchive>
  const session = archive.session

  if (
    archive.format !== 'pilot.chat' ||
    archive.version !== 1 ||
    !session ||
    typeof session.title !== 'string' ||
    typeof session.providerId !== 'string' ||
    typeof session.modelId !== 'string' ||
    !isChatEffortLevel(session.effort) ||
    (session.agentId !== undefined && typeof session.agentId !== 'string') ||
    (session.squadId !== undefined && typeof session.squadId !== 'string') ||
    (session.agentTools !== undefined && typeof session.agentTools !== 'string') ||
    !Array.isArray(archive.messages) ||
    archive.messages.length > 100_000 ||
    !Array.isArray(archive.variants) ||
    archive.variants.length > 10_000 ||
    (archive.sharedNotes !== undefined &&
      (!Array.isArray(archive.sharedNotes) ||
        !archive.sharedNotes.every(
          (note) =>
            isRecord(note) && typeof note.name === 'string' && typeof note.content === 'string',
        ))) ||
    (archive.sharedTasks !== undefined &&
      (!Array.isArray(archive.sharedTasks) ||
        !archive.sharedTasks.every(
          (task) =>
            isRecord(task) &&
            typeof task.id === 'number' &&
            typeof task.title === 'string' &&
            typeof task.status === 'string',
        ))) ||
    (archive.sharedBoard !== undefined &&
      (!Array.isArray(archive.sharedBoard) ||
        !archive.sharedBoard.every(
          (entry) =>
            isRecord(entry) &&
            typeof entry.seq === 'number' &&
            typeof entry.kind === 'string' &&
            typeof entry.body === 'string',
        )))
  ) {
    return false
  }

  return (
    archive.messages.every(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        typeof message.seq === 'number' &&
        (message.role === 'user' || message.role === 'assistant') &&
        typeof message.createdAt === 'string' &&
        Array.isArray(message.parts),
    ) &&
    archive.variants.every(
      (variant) =>
        typeof variant === 'object' &&
        variant !== null &&
        typeof variant.promptSeq === 'number' &&
        typeof variant.variantIndex === 'number' &&
        typeof variant.variantCount === 'number' &&
        typeof variant.archivedAt === 'string' &&
        typeof variant.snapshot === 'object' &&
        variant.snapshot !== null,
    )
  )
}

/** Writes the conversation the user picked; null when the save dialog was closed. */
const exportChat = async (id: string): Promise<string | null> => {
  load(id)

  if (isBusy(id)) {
    throw new AppError('chat.busy')
  }

  const archive = exportChatSession(id)
  const target = await pickSavePath(archiveFileName(archive.session.title), [
    { name: 'Pilot chat', extensions: ['json'] },
  ])

  if (!target) {
    return null
  }

  try {
    await writeFile(target, JSON.stringify(archive, null, 2), 'utf8')
  } catch (error) {
    throw failedFrom(error)
  }

  return target
}

/** Reads a conversation from a file into a new session; null when the open dialog was closed. */
const importChat = async (fallbackTitle: unknown): Promise<string | null> => {
  const [file] = await pickPaths({
    properties: ['openFile'],
    filters: [{ name: 'Pilot chat', extensions: ['json'] }],
  })

  if (!file) {
    return null
  }

  // A conversation is text and a bounded set of pictures, so an enormous file is a mistake
  if ((await stat(file)).size > 64 * 1024 * 1024) {
    throw new AppError('chat.importTooLarge')
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    throw new AppError('chat.importInvalid')
  }

  if (!isChatArchive(parsed)) {
    throw new AppError('chat.importInvalid')
  }

  const title =
    typeof fallbackTitle === 'string' && fallbackTitle.trim() ? fallbackTitle : 'Imported chat'

  let newId: string

  try {
    newId = importChatSession(parsed, title)
  } catch (error) {
    throw failedFrom(error)
  }

  // A conversation that exists but is missing from the list until the next restart reads as a failed import
  broadcastSessions()

  return newId
}

const localRootTtlMs = 10_000
const localRootCache = new LRUCache<string, { available: boolean }>({
  max: 256,
  ttl: localRootTtlMs,
})
const localRootPending = new Set<string>()

const markLocalRootsChanged = () => {
  localRootCache.clear()
}

export const registerChatSessions = () => {
  setLocalAvailabilityResolver((root) => {
    const cached = localRootCache.get(root.path)

    if (cached) {
      return cached.available
    }

    if (!localRootPending.has(root.path)) {
      localRootPending.add(root.path)
      void access(root.path)
        .then(
          () => true,
          () => false,
        )
        .then((available) => {
          const previous = localRootCache.get(root.path)?.available ?? true
          localRootCache.set(root.path, { available })

          if (available !== previous) {
            broadcastContainers()
          }
        })
        .finally(() => {
          localRootPending.delete(root.path)
        })
    }

    return true
  })

  subscribeConnectionStates(() => {
    broadcastContainers()
  })

  configureChatRunHooks({
    onDrainQueue: (id, outcome) => void handleRunSettled(id, outcome),
    createSubagentHost: (input) => subagentManager.forParent(input),
    postSharedBoard: async (input) => {
      const outcome = await sharedBoardRouter.post(input)

      if (input.authorSessionId && outcome.woken.includes('leader')) {
        subagentManager.markReportedByBoard(input.rootSessionId, input.authorSessionId)
      }

      return outcome
    },
    onChildSettled: (session, outcome) => subagentManager.recordSettled(session, outcome),
    takeChildChanges: (parentId) => subagentManager.takePendingChanges(parentId),
  })
  setCascadeAbort((id) => {
    subagentManager.clearPending(id)

    for (const childId of childSessionIdsOf(id)) {
      abortRun(childId, 'now')
    }
  })

  // Before any window exists: a lease left open by a dead process becomes an interrupted reply, so the
  // first list the renderer reads is already the recovered one. This instance registers first, so its
  // own heartbeat is visible to every other instance sharing the database.
  try {
    startInstance()
  } catch (error) {
    logError('chat', 'failed to register the instance', error)
  }

  try {
    const recovered = recoverInterruptedRuns()

    if (recovered.length) {
      logWarn('chat', `recovered ${recovered.length} interrupted run(s)`)
    }
  } catch (error) {
    // Starting the app beats refusing to open; the affected conversation simply shows no reply
    logError('chat', 'failed to recover interrupted runs', error)
  }

  ipcMain.handle(ipcChannels.chat.catalog, catalog)
  ipcMain.handle(ipcChannels.chat.list, () => listSummaries())
  ipcMain.handle(ipcChannels.chat.listSubagents, (_event, value: unknown) =>
    listSubagentSummaries(asId(value)),
  )
  ipcMain.handle(ipcChannels.chat.subagentTimeline, (_event, value: unknown) =>
    buildSubagentTimeline(asId(value)),
  )
  ipcMain.handle(ipcChannels.chat.subagentUsage, (_event, value: unknown) =>
    listDescendantUsageRows(asId(value)),
  )
  const resolveSharedRootId = (value: unknown): string => {
    const id = asId(value)
    const meta = readChatSessionMeta(id)

    if (!meta) {
      throw new AppError('chat.notFound')
    }

    return meta.parentSessionId ?? meta.id
  }

  ipcMain.handle(ipcChannels.chat.sharedNotes, (_event, value: unknown) =>
    listSharedNotes(resolveSharedRootId(value)),
  )
  ipcMain.handle(
    ipcChannels.chat.saveSharedNote,
    (_event, value: unknown, name: unknown, content: unknown) => {
      const rootId = resolveSharedRootId(value)

      if (typeof name !== 'string' || typeof content !== 'string') {
        throw invalidRequest('shared note')
      }

      try {
        const note = writeSharedNote(rootId, { name, content, authorName: 'User' })
        emitSharedNotes(rootId)
        return note
      } catch (error) {
        throw failedFrom(error)
      }
    },
  )
  ipcMain.handle(
    ipcChannels.chat.renameSharedNote,
    (_event, value: unknown, oldName: unknown, nextName: unknown) => {
      const rootId = resolveSharedRootId(value)

      if (typeof oldName !== 'string' || typeof nextName !== 'string') {
        throw invalidRequest('shared note name')
      }

      try {
        const note = renameSharedNote(rootId, oldName, nextName)
        emitSharedNotes(rootId)
        return note
      } catch (error) {
        throw failedFrom(error)
      }
    },
  )
  ipcMain.handle(ipcChannels.chat.deleteSharedNote, (_event, value: unknown, name: unknown) => {
    const rootId = resolveSharedRootId(value)

    if (typeof name !== 'string') {
      throw invalidRequest('shared note name')
    }

    try {
      const deleted = deleteSharedNote(rootId, name)

      if (deleted) {
        emitSharedNotes(rootId)
      }

      return deleted
    } catch (error) {
      throw failedFrom(error)
    }
  })
  ipcMain.handle(ipcChannels.chat.sharedTasks, (_event, value: unknown) =>
    listSharedTasks(resolveSharedRootId(value)),
  )
  ipcMain.handle(ipcChannels.chat.usageOverview, () =>
    usageOverview(listChatUsageRows(), cachedModelProviders()),
  )
  ipcMain.handle(ipcChannels.chat.containers, () => listChatContainers())

  ipcMain.handle(ipcChannels.chat.addContainer, (_event, kind: unknown) => pickContainer(kind))
  ipcMain.handle(ipcChannels.chat.addContainerPath, (_event, path: unknown) =>
    addContainerByPath(path),
  )

  ipcMain.handle(ipcChannels.chat.addContainerRoot, (_event, id: unknown) => addContainerRoot(id))

  ipcMain.handle(ipcChannels.chat.addContainerByLocation, (_event, request: unknown) =>
    containerFromLocation(request),
  )

  ipcMain.handle(
    ipcChannels.chat.addContainerRootByLocation,
    (_event, id: unknown, location: unknown) => addContainerRootByLocation(id, location),
  )

  ipcMain.handle(ipcChannels.chat.removeContainerRoot, (_event, id: unknown, index: unknown) =>
    removeContainerRoot(id, index),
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

  ipcMain.handle(ipcChannels.chat.get, async (_event, value: unknown, fromSeq: unknown) => {
    try {
      const id = asId(value)

      if (
        fromSeq !== undefined &&
        (typeof fromSeq !== 'number' || !Number.isInteger(fromSeq) || fromSeq < 0)
      ) {
        throw invalidRequest('message seq')
      }

      const draftImages = await hasDraftImages(id)
      const view = readChatSessionView(id, fromSeq !== undefined ? { fromSeq } : undefined)

      if (!view) {
        return null
      }

      return {
        ...stateOfWindow(view.session, view.history),
        draft: readChatDraft(id) ?? null,
        hasDraftImages: draftImages,
        subagents: listSubagentSummaries(id),
      }
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(ipcChannels.chat.toolCalls, (_event, value: unknown) => {
    try {
      return readChatToolCalls(asId(value))
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(ipcChannels.chat.earlier, (_event, value: unknown, beforeSeq: unknown) => {
    try {
      if (typeof beforeSeq !== 'number' || !Number.isInteger(beforeSeq) || beforeSeq < 0) {
        throw invalidRequest('message seq')
      }

      return readChatMessagesBefore(asId(value), beforeSeq)
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(ipcChannels.chat.prompt, (_event, value: unknown) => promptInfoOf(asId(value)))

  // Ids are matched against the row rather than validated: an unknown one simply answers nothing
  ipcMain.handle(ipcChannels.chat.image, (_event, messageId: unknown, partId: unknown) =>
    typeof messageId === 'string' && typeof partId === 'string'
      ? (readMessageImage(messageId, partId) ?? null)
      : null,
  )

  ipcMain.handle(ipcChannels.chat.imageThumb, (_event, messageId: unknown, partId: unknown) =>
    typeof messageId === 'string' && typeof partId === 'string'
      ? readMessageThumb(messageId, partId)
      : null,
  )

  ipcMain.handle(ipcChannels.chat.saveImage, async (_event, messageId: unknown, partId: unknown) =>
    typeof messageId === 'string' && typeof partId === 'string'
      ? saveChatImage(messageId, partId)
      : false,
  )

  ipcMain.handle(ipcChannels.chat.copyImage, (_event, messageId: unknown, partId: unknown) =>
    typeof messageId === 'string' && typeof partId === 'string'
      ? copyChatImage(messageId, partId)
      : false,
  )

  ipcMain.handle(ipcChannels.chat.regenerateImage, (_event, messageId: unknown, partId: unknown) =>
    regenerateImage(asId(messageId, 'message id'), asId(partId, 'image id')),
  )

  ipcMain.handle(
    ipcChannels.chat.cancelImageRegeneration,
    (_event, messageId: unknown, partId: unknown) => {
      cancelImageRegeneration(asId(messageId, 'message id'), asId(partId, 'image id'))
    },
  )

  // The "before" side of a turn's diff: the file as the turn's checkpoint found it
  ipcMain.handle(
    ipcChannels.chat.turnBefore,
    (_event, sessionId: unknown, seq: unknown, path: unknown) =>
      typeof sessionId === 'string' && typeof seq === 'number' && typeof path === 'string'
        ? turnBefore(sessionId, seq, path)
        : null,
  )

  ipcMain.handle(ipcChannels.chat.markRead, (_event, value: unknown) => {
    let changed = false

    try {
      changed = Number(markSessionRead(asId(value)).changes) > 0
    } catch (error) {
      throw failedFrom(error)
    }

    if (changed) {
      broadcastSessions()
    }
  })

  // Reported on navigation only, and a lost report is corrected by the next one, so it needs no reply
  ipcMain.on(ipcChannels.chat.setActive, (event, value: unknown) => {
    setActiveSession(event.sender.id, typeof value === 'string' ? value : null)
    pushState()
  })

  ipcMain.handle(ipcChannels.chat.draft, (_event, value: unknown) => {
    try {
      return readChatDraft(asId(value))
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(
    ipcChannels.chat.saveDraft,
    (
      _event,
      value: unknown,
      html: unknown,
      containerId: unknown,
      agentId: unknown,
      model: unknown,
      squadId: unknown,
    ) => {
      if (typeof html !== 'string') {
        throw invalidRequest('draft html')
      }

      try {
        saveChatDraft(
          asId(value),
          html,
          asId(containerId, 'container id'),
          isAgentId(agentId) ? agentId : null,
          model ? asModelRef(model) : null,
          isSquadId(squadId) ? squadId : null,
        )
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
      agentId: unknown,
      model: unknown,
      effort: unknown,
      text: unknown,
      images: unknown,
      display: unknown,
      sessionRefs: unknown,
      squadId: unknown,
      agentRefs: unknown,
    ) => {
      const sessionId = asId(value)
      resetWakeupsIfUserRoot(sessionId)

      return start(
        sessionId,
        asId(containerId, 'container id'),
        agentId,
        model,
        effort,
        text,
        images,
        display,
        sessionRefs,
        squadId,
        agentRefs,
      )
    },
  )

  ipcMain.handle(
    ipcChannels.chat.send,
    (
      _event,
      value: unknown,
      text: unknown,
      images: unknown,
      display: unknown,
      sessionRefs: unknown,
      agentRefs: unknown,
    ) => {
      const sessionId = asId(value)
      resetWakeupsIfUserRoot(sessionId)

      return withChildTracking(sessionId, () =>
        send(sessionId, text, images, display, sessionRefs, agentRefs),
      )
    },
  )

  ipcMain.handle(
    ipcChannels.chat.enqueue,
    (
      _event,
      value: unknown,
      text: unknown,
      images: unknown,
      display: unknown,
      sessionRefs: unknown,
      agentRefs: unknown,
    ) => {
      const sessionId = asId(value)
      resetWakeupsIfUserRoot(sessionId)

      return withChildTracking(sessionId, () =>
        enqueue(sessionId, text, images, display, sessionRefs, agentRefs),
      )
    },
  )

  ipcMain.handle(
    ipcChannels.chat.steer,
    (
      _event,
      value: unknown,
      text: unknown,
      images: unknown,
      display: unknown,
      sessionRefs: unknown,
      agentRefs: unknown,
    ) => {
      const sessionId = asId(value)
      resetWakeupsIfUserRoot(sessionId)

      return withChildTracking(sessionId, () =>
        steer(sessionId, text, images, display, sessionRefs, agentRefs),
      )
    },
  )

  ipcMain.handle(ipcChannels.chat.removeQueued, (_event, value: unknown, promptId: unknown) =>
    removeQueued(asId(value), asId(promptId, 'queued prompt id')),
  )

  ipcMain.handle(ipcChannels.chat.takeQueued, (_event, value: unknown, promptId: unknown) =>
    takeQueued(asId(value), asId(promptId, 'queued prompt id')),
  )

  ipcMain.handle(ipcChannels.chat.sendQueuedNow, (_event, value: unknown, promptId: unknown) => {
    const sessionId = asId(value)

    return withChildTracking(sessionId, () =>
      sendQueuedNow(sessionId, asId(promptId, 'queued prompt id')),
    )
  })

  ipcMain.handle(ipcChannels.chat.regenerate, (_event, value: unknown) => {
    const sessionId = asId(value)

    return withChildTracking(sessionId, () => regenerate(sessionId))
  })

  ipcMain.handle(ipcChannels.chat.continueReply, (_event, value: unknown) => {
    const sessionId = asId(value)

    return withChildTracking(sessionId, () => continueReply(sessionId))
  })

  ipcMain.handle(
    ipcChannels.chat.switchVariant,
    (_event, value: unknown, messageId: unknown, direction: unknown) =>
      switchVariant(asId(value), asId(messageId, 'message id'), direction),
  )

  ipcMain.handle(ipcChannels.chat.exportChat, (_event, value: unknown) => exportChat(asId(value)))

  ipcMain.handle(ipcChannels.chat.importChat, (_event, fallbackTitle: unknown) =>
    importChat(fallbackTitle),
  )

  ipcMain.handle(
    ipcChannels.chat.editResend,
    async (
      _event,
      value: unknown,
      messageId: unknown,
      text: unknown,
      images: unknown,
      display: unknown,
      sessionRefs: unknown,
      agentRefs: unknown,
    ) => {
      const sessionId = asId(value)
      resetWakeupsIfUserRoot(sessionId)
      subagentManager.clearPending(sessionId)

      for (const childId of childSessionIdsOf(sessionId)) {
        abortRun(childId, 'now')
      }

      const result = await withChildTracking(sessionId, () =>
        editResend(
          sessionId,
          asId(messageId, 'message id'),
          text,
          images,
          display,
          sessionRefs,
          agentRefs,
        ),
      )

      emitSubagents(sessionId, { broadcastSessions: false })
      emitSharedBoard(sessionId)
      emitSharedTasks(sessionId)

      return result
    },
  )

  ipcMain.handle(ipcChannels.chat.rollbackPreview, (_event, value: unknown, messageId: unknown) =>
    rollbackPreview(asId(value), asId(messageId, 'message id')),
  )

  ipcMain.handle(
    ipcChannels.chat.rollback,
    (_event, value: unknown, messageId: unknown, restore: unknown, confirmation: unknown) =>
      rollback(
        asId(value),
        asId(messageId, 'message id'),
        restore,
        typeof confirmation === 'string' ? confirmation : undefined,
      ),
  )

  ipcMain.handle(ipcChannels.chat.setEffort, (_event, value: unknown, effort: unknown) =>
    setEffort(asId(value), effort),
  )

  ipcMain.handle(ipcChannels.chat.abort, (_event, value: unknown, mode: unknown) =>
    abortRun(asId(value), mode === 'afterThinking' ? 'afterThinking' : 'now'),
  )

  // The conversation has to be idle, so the summary reads a history nothing is appending to
  ipcMain.handle(ipcChannels.chat.compact, async (_event, value: unknown) => {
    const id = asId(value)
    assertSessionIdle(id)
    const session = load(id)
    const { providers, provider } = await assertModel(session.model)
    const result = await compactChatSession(session, providers, provider)

    // The user stopped it, which says nothing about the summary that was being written
    if (result.status === 'failed' && result.reason === 'aborted') {
      return 'cancelled'
    }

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

  // The run pushes the state the form came from, so answering only has to hand the answers over.
  // An answer to a pause restored after a restart lands on the row instead and continues the reply.
  ipcMain.handle(
    ipcChannels.chat.answerQuestion,
    async (_event, requestId: unknown, answers: unknown) => {
      const id = asId(requestId)
      const parsed = asAnswers(answers)

      if (answerQuestion(id, parsed)) {
        return true
      }

      const restored = answerRestoredQuestion(id, parsed)

      if (!restored) {
        return false
      }

      await resumeAfterRestoredPause(restored.sessionId)

      return true
    },
  )

  ipcMain.handle(ipcChannels.chat.answerLimit, (_event, requestId: unknown, decision: unknown) =>
    answerLimit(asId(requestId), asLimitDecision(decision)),
  )

  ipcMain.handle(
    ipcChannels.chat.answerApproval,
    async (_event, requestId: unknown, decision: unknown, remember: unknown) => {
      const id = asId(requestId)
      const parsed = asApprovalDecision(decision)

      if (answerApproval(id, parsed, remember === true)) {
        return true
      }

      const restored = answerRestoredApproval(id, parsed)

      if (!restored) {
        return false
      }

      await resumeAfterRestoredPause(restored.sessionId)

      return true
    },
  )

  ipcMain.handle(ipcChannels.chat.setModel, (_event, value: unknown, ref: unknown) =>
    setModel(asId(value), asModelRef(ref)),
  )

  ipcMain.handle(ipcChannels.chat.renameSession, (_event, value: unknown, title: unknown) => {
    let session: ReturnType<typeof renameChatSession>

    try {
      session = renameChatSession(asId(value), asText(title, 'session title'))
    } catch (error) {
      throw failedFrom(error)
    }

    broadcastSessions()
    // The window that has the renamed conversation on screen reads the title from its state, not
    // from the list
    emitSession(session)
  })

  ipcMain.handle(ipcChannels.chat.clearTodos, (_event, value: unknown) => {
    const id = asId(value)
    const meta = readChatSessionMeta(id)

    if (!meta) {
      throw new AppError('chat.notFound')
    }

    try {
      updateSessionTodos(id, [])
    } catch (error) {
      throw failedFrom(error)
    }

    emitSession({ ...meta, todos: [] })
  })

  ipcMain.handle(ipcChannels.chat.regenerateTitle, async (_event, value: unknown) => {
    const id = asId(value)
    const session = load(id)
    const { providers, provider } = await assertModel(session.model)

    try {
      await regenerateChatTitle(session, providers, provider)
    } catch (error) {
      throw failedFrom(error)
    }
  })

  ipcMain.handle(ipcChannels.chat.duplicate, (_event, value: unknown, untilSeq: unknown) => {
    const newId = randomUUID()

    const { origins } = duplicateSession({
      sourceId: asId(value),
      newId,
      ...(typeof untilSeq === 'number' && Number.isFinite(untilSeq)
        ? { untilSeq: Math.round(untilSeq) }
        : {}),
    })
    broadcastSessions()

    const view = readChatSessionView(newId)

    if (!view) {
      throw new AppError('chat.notFound')
    }

    // The copy's view and the origins of the rows it shows travel with its id, so opening it needs
    // no second read and the page can keep those rows on screen instead of remounting them.
    const originsOfView = view.session.messages.flatMap((message) => {
      const origin = origins.get(message.id)

      return origin ? [[message.id, origin] as const] : []
    })

    return {
      id: newId,
      state: stateOfWindow(view.session, view.history),
      origins: Object.fromEntries(originsOfView),
    }
  })

  ipcMain.handle(ipcChannels.chat.archive, (_event, value: unknown) => {
    const id = asId(value)
    const session = readChatSessionMeta(id)
    const roots = workspaceRootsOf(session?.containerId)

    try {
      if (session) {
        archiveChatSession(id, true)
      } else {
        // A conversation that was never sent has no messages to keep, so there is nothing to archive
        deleteChatSession(id, instanceId())
        void stopSessionBackground(id)
      }
    } catch (error) {
      throw failedFrom(error)
    }

    forgetInstructionAnnouncements(id)
    sharedBoardRouter.resetWakeups(id)
    subagentManager.clearPending(id)
    abortRun(id, 'now')
    closeTabsOfSession(id)
    void stopSessionBackground(id)

    for (const childId of childSessionIdsOf(id)) {
      abortRun(childId, 'now')
      closeTabsOfSession(childId)
      void stopSessionBackground(childId)
    }

    emitSessionEnd(id, 'other', roots)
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
    const roots = workspaceRootsOf(readChatSessionMeta(id)?.containerId)

    const teardownSession = (sessionId: string) => {
      dropRuntime(sessionId)
      clearRunSettledListeners(sessionId)
      clearSessionHooks(sessionId)
      clearHookReminders(sessionId)
      forgetInstructionAnnouncements(sessionId)
      closeTabsOfSession(sessionId)
      void stopSessionBackground(sessionId)
    }

    // Stop child subagents and the parent stream first before cascading deletion in SQLite.
    for (const childId of childSessionIdsOf(id)) {
      teardownSession(childId)
    }

    dropRuntime(id)
    clearRunSettledListeners(id)
    sharedBoardRouter.resetWakeups(id)

    try {
      deleteChatSession(id, instanceId())
    } catch (error) {
      throw failedFrom(error)
    }

    // Its messages and pictures are gone from the table; the pages go back to the file system
    reclaimSpace()
    clearSessionHooks(id)
    clearHookReminders(id)
    forgetInstructionAnnouncements(id)
    closeTabsOfSession(id)
    void stopSessionBackground(id)

    try {
      cleanupSessionResources(id)
    } catch (error) {
      logError('chat', 'failed to release provider resources', error)
    }
    emitSessionEnd(id, 'other', roots)
    broadcastSessions()
  })
}
