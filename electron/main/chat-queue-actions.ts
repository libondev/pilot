import type {
  ChatAgentRef,
  ChatImage,
  ChatModelRef,
  ChatQueuedPromptContent,
  ChatSession,
  ChatSessionRef,
} from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { ChatRun } from './chat-runtime.js'
import { randomUUID } from 'node:crypto'
import { beginRun } from '../../shared/chat/chat-store.js'
import {
  maxChatAgentRefs,
  maxChatImages,
  maxChatImagesTotalBytes,
  maxChatSessionRefs,
} from '../../shared/chat/chat.js'
import { AppError } from '../../shared/core/app-error.js'
import { isLocalConnectionId } from '../../shared/workspace/connections.js'
import { emitQueue } from './chat-broadcast.js'
import { instanceId } from './chat-instance.js'
import {
  clearQueuedPrompts,
  currentQueuePolicy,
  enqueuePrompt,
  enqueueSteerPrompt,
  promoteQueuedPrompt,
  removeQueuedPrompt,
  shiftQueuedPrompts,
  unshiftQueuedPrompts,
  type QueuedPrompt,
} from './chat-queue.js'
import { beginTurn, setRunError } from './chat-run.js'
import { claimRun, isBusy, releaseRun, runInFlight } from './chat-runtime.js'
import { workspaceRootsOf } from './default-workspace.js'
import { dispatch } from './hooks/dispatch.js'
import { logError, logInfo } from './log.js'
import {
  ensureWorkspaceConnection,
  readWorkspaceConnection,
  workspaceConnectionState,
} from './workspace/registry.js'

export type PromptInput = {
  attached: ChatImage[]
  body: string
  shown: string | undefined
  sessionRefs: ChatSessionRef[]
  agentRefs: ChatAgentRef[]
}

type ChatQueueActionsDeps = {
  readPrompt: (
    text: unknown,
    images: unknown,
    display?: unknown,
    sessionRefs?: unknown,
    agentRefs?: unknown,
  ) => PromptInput
  fitPromptImages?: (
    images: readonly ChatImage[],
    modelRef?: ChatModelRef,
  ) => Promise<{ images: ChatImage[]; notes: readonly string[] }>
  load: (id: string) => ChatSession
  /** Absent for an id with no stored session. */
  readSession: (id: string) => ChatSession | undefined
  assertModel: (
    ref: ChatModelRef,
  ) => Promise<{ providers: ModelProvider[]; provider: ModelProvider }>
  failedFrom: (error: unknown) => Error
}

export type ChatQueueActions = {
  send: (
    id: string,
    text: unknown,
    images: unknown,
    display?: unknown,
    sessionRefs?: unknown,
    agentRefs?: unknown,
    options?: { internal?: boolean },
  ) => Promise<void>
  /** Starts the prompt(s) a session queued while its last run was still working. */
  drain: (id: string) => Promise<void>
  /** Runs the configured queue policy once a run settles. */
  afterRun: (id: string, outcome: 'done' | 'error' | 'aborted') => Promise<void>
  /** A prompt sent while the run streams: queued for its end, or started at once if it already ended. */
  enqueue: (
    id: string,
    text: unknown,
    images: unknown,
    display: unknown,
    sessionRefs?: unknown,
    agentRefs?: unknown,
    options?: { internal?: boolean },
  ) => Promise<void>
  /**
   * Puts this prompt at the front so the run in flight absorbs it at its next boundary, without an
   * abort. Returns whether a run took the steer; an idle conversation starts the prompt straight away.
   */
  steer: (
    id: string,
    text: unknown,
    images: unknown,
    display: unknown,
    sessionRefs?: unknown,
    agentRefs?: unknown,
  ) => Promise<boolean>
  removeQueued: (id: string, promptId: string) => void
  /** Takes a prompt back into the box; its pictures come with it, unlike in the state. */
  takeQueued: (id: string, promptId: string) => ChatQueuedPromptContent | null
  sendQueuedNow: (id: string, promptId: string) => Promise<boolean>
  withRunClaim: <T>(id: string, start: (run: ChatRun) => Promise<T>) => Promise<T>
  fitAttached: (
    attached: ChatImage[],
    body: string,
    modelRef?: ChatModelRef,
  ) => Promise<{ images: ChatImage[]; body: string }>
  beginClaimedRun: (options: {
    id: string
    run: ChatRun
    model: ChatModelRef
    transcript: 'append' | 'reopen' | 'reset'
    begin: (runId: string) => void
  }) => Promise<void>
  submitHooks: (id: string, prompt: string) => Promise<string>
  assertWorkspaceConnection: (containerId: string) => Promise<void>
}

export const createChatQueueActions = (deps: ChatQueueActionsDeps): ChatQueueActions => {
  const withRunClaim: ChatQueueActions['withRunClaim'] = async (id, start) => {
    const run = claimRun(id)

    try {
      return await start(run)
    } catch (error) {
      releaseRun(id, run)
      throw error
    }
  }

  const beginClaimedRun: ChatQueueActions['beginClaimedRun'] = async (options) => {
    const { providers, provider } = await deps.assertModel(options.model)
    const runId = randomUUID()

    try {
      options.begin(runId)
    } catch (error) {
      throw deps.failedFrom(error)
    }

    return beginTurn(
      deps.load(options.id),
      runId,
      options.run,
      providers,
      provider,
      options.transcript,
    )
  }

  const submitHooks: ChatQueueActions['submitHooks'] = async (id, prompt) => {
    const session = deps.readSession(id)
    const roots = workspaceRootsOf(session?.containerId)
    const cwd = roots[0].path
    const outcome = await dispatch(
      'UserPromptSubmit',
      { hook_event_name: 'UserPromptSubmit', prompt, cwd },
      {
        signal: new AbortController().signal,
        sessionId: id,
        cwd,
        roots: roots.map((root) => root.path),
        rootConnectionId: roots[0]?.connectionId,
        ...(session?.effort ? { effort: session.effort } : {}),
        onNotice: (notice) => logInfo('hooks', notice.message),
      },
    )

    if (outcome.blockReason) {
      throw new AppError('hooks.promptBlocked', { reason: outcome.blockReason })
    }

    if (outcome.stop) {
      throw new AppError('hooks.promptStopped', { reason: outcome.stopReason ?? '' })
    }

    return outcome.additionalContext.join('\n\n')
  }

  const assertWorkspaceConnection: ChatQueueActions['assertWorkspaceConnection'] = async (
    containerId,
  ) => {
    const roots = workspaceRootsOf(containerId)
    const remoteRoot = roots.find((root) => !isLocalConnectionId(root.connectionId))

    if (!remoteRoot) {
      return
    }

    const connection = readWorkspaceConnection(remoteRoot.connectionId)

    if (!connection) {
      throw new AppError('chat.connectionMissing')
    }

    const name = connection.kind === 'wsl' ? connection.distro : connection.name
    let state = workspaceConnectionState(remoteRoot.connectionId)

    if (state.state === 'unavailable') {
      throw new AppError('chat.connectionUnavailable', { name })
    }

    if (state.state !== 'ready') {
      state = await ensureWorkspaceConnection(remoteRoot.connectionId)

      if (state.state !== 'ready') {
        throw new AppError('chat.connectionUnavailable', { name })
      }
    }
  }

  const fitAttached = async (
    attached: ChatImage[],
    body: string,
    modelRef?: ChatModelRef,
  ): Promise<{ images: ChatImage[]; body: string }> => {
    if (attached.length === 0 || !deps.fitPromptImages) {
      return { images: attached, body }
    }

    const fitted = await deps.fitPromptImages(attached, modelRef)

    if (fitted.notes.length === 0) {
      return { images: fitted.images, body }
    }

    const noteText = fitted.notes.join(' ')

    return { images: fitted.images, body: body ? `${body}\n\n${noteText}` : noteText }
  }

  const send: ChatQueueActions['send'] = async (
    id,
    text,
    images,
    display,
    sessionRefs,
    agentRefs,
    options,
  ) => {
    const internal = options?.internal === true
    const {
      attached,
      body,
      shown,
      sessionRefs: parsedRefs,
      agentRefs: parsedAgentRefs,
    } = deps.readPrompt(text, images, display, sessionRefs, agentRefs)
    const refs = parsedRefs.filter((ref) => ref.sessionId !== id)

    return withRunClaim(id, async (run) => {
      const session = deps.load(id)

      await assertWorkspaceConnection(session.containerId)

      const prepared = await fitAttached(attached, body, session.model)

      if (!internal) {
        const hookContext = await submitHooks(id, prepared.body)

        if (hookContext) {
          run.hookContext.push(hookContext)
        }
      }

      return beginClaimedRun({
        id,
        run,
        model: session.model,
        transcript: 'append',
        begin: (runId) =>
          // The prompt and the lease are one transaction: a crash leaves a recoverable run, not a question
          beginRun({
            sessionId: id,
            runId,
            owner: instanceId(),
            replyId: randomUUID(),
            prompt: prepared.body,
            ...(shown ? { display: shown } : {}),
            images: prepared.images,
            ...(refs.length ? { sessionRefs: refs } : {}),
            ...(parsedAgentRefs.length ? { agentRefs: parsedAgentRefs } : {}),
            ...(internal ? { internal: true } : {}),
          }),
      })
    })
  }

  const mergeQueuedPrompts = (prompts: readonly QueuedPrompt[]) => {
    if (prompts.length === 1) {
      const [only] = prompts

      return {
        text: only.text,
        display: only.display,
        images: [...only.images],
        sessionRefs: [...(only.sessionRefs ?? [])],
        agentRefs: [...(only.agentRefs ?? [])],
        internal: only.internal === true,
      }
    }

    const text = prompts
      .map((entry) => entry.text)
      .filter(Boolean)
      .join('\n\n')
    const hasDisplay = prompts.some((entry) => Boolean(entry.display))
    const mergedDisplay = hasDisplay
      ? prompts
          .map((entry) => entry.display ?? entry.text)
          .filter(Boolean)
          .join('\n\n')
      : undefined
    const display = mergedDisplay && mergedDisplay !== text ? mergedDisplay : undefined
    const images = prompts.flatMap((entry) => entry.images)
    const seenRefs = new Set<string>()
    const sessionRefs: ChatSessionRef[] = []
    const seenAgentRefs = new Set<string>()
    const agentRefs: ChatAgentRef[] = []

    for (const entry of prompts) {
      for (const ref of entry.sessionRefs ?? []) {
        if (!seenRefs.has(ref.sessionId)) {
          seenRefs.add(ref.sessionId)
          sessionRefs.push(ref)
        }
      }

      for (const ref of entry.agentRefs ?? []) {
        if (!seenAgentRefs.has(ref.agentId) && agentRefs.length < maxChatAgentRefs) {
          seenAgentRefs.add(ref.agentId)
          agentRefs.push(ref)
        }
      }
    }

    return {
      text,
      display,
      images,
      sessionRefs,
      agentRefs,
      internal: prompts.every((entry) => entry.internal === true),
    }
  }

  const drain: ChatQueueActions['drain'] = async (id) => {
    if (isBusy(id)) {
      return
    }

    const prompts = shiftQueuedPrompts(id, currentQueuePolicy().followUpMode, {
      maxImages: maxChatImages,
      maxImageBytes: maxChatImagesTotalBytes,
      maxSessionRefs: maxChatSessionRefs,
      maxAgentRefs: maxChatAgentRefs,
    })

    if (!prompts.length) {
      return
    }

    const merged = mergeQueuedPrompts(prompts)

    try {
      await send(
        id,
        merged.text,
        merged.images,
        merged.display,
        merged.sessionRefs,
        merged.agentRefs,
        merged.internal ? { internal: true } : undefined,
      )
    } catch (error) {
      // They stay queued: the user can fix the model or key, or take them back into the box
      unshiftQueuedPrompts(id, prompts)
      setRunError(id, error)
      emitQueue(id)
      logError('chat', 'failed to send a queued prompt', error)
    }
  }

  const afterRun: ChatQueueActions['afterRun'] = async (id, outcome) => {
    if (outcome !== 'error') {
      await drain(id)
      return
    }

    const policy = currentQueuePolicy().afterFailedRun

    if (policy === 'continue') {
      await drain(id)
    } else if (policy === 'withdraw') {
      if (clearQueuedPrompts(id) > 0) {
        emitQueue(id)
      }
    }
  }

  const enqueue: ChatQueueActions['enqueue'] = async (
    id,
    text,
    images,
    display,
    sessionRefs,
    agentRefs,
    options,
  ) => {
    const internal = options?.internal === true
    const {
      attached,
      body,
      shown,
      sessionRefs: parsedRefs,
      agentRefs: parsedAgentRefs,
    } = deps.readPrompt(text, images, display, sessionRefs, agentRefs)
    const refs = parsedRefs.filter((ref) => ref.sessionId !== id)

    if (!isBusy(id)) {
      await send(
        id,
        body,
        attached,
        shown,
        refs,
        parsedAgentRefs,
        internal ? { internal: true } : undefined,
      )

      return
    }

    const session = deps.readSession(id)
    const prepared = await fitAttached(attached, body, session?.model)

    enqueuePrompt(id, {
      id: randomUUID(),
      text: prepared.body,
      ...(shown ? { display: shown } : {}),
      images: prepared.images,
      ...(refs.length ? { sessionRefs: refs } : {}),
      ...(parsedAgentRefs.length ? { agentRefs: parsedAgentRefs } : {}),
      mode: 'followUp',
      ...(internal ? { internal: true } : {}),
    })
    emitQueue(id)
  }

  const steer: ChatQueueActions['steer'] = async (
    id,
    text,
    images,
    display,
    sessionRefs,
    agentRefs,
  ) => {
    const {
      attached,
      body,
      shown,
      sessionRefs: parsedRefs,
      agentRefs: parsedAgentRefs,
    } = deps.readPrompt(text, images, display, sessionRefs, agentRefs)
    const refs = parsedRefs.filter((ref) => ref.sessionId !== id)

    if (!isBusy(id)) {
      await send(id, body, attached, shown, refs, parsedAgentRefs)

      return false
    }

    const session = deps.readSession(id)
    const prepared = await fitAttached(attached, body, session?.model)

    enqueueSteerPrompt(id, {
      id: randomUUID(),
      text: prepared.body,
      ...(shown ? { display: shown } : {}),
      images: prepared.images,
      ...(refs.length ? { sessionRefs: refs } : {}),
      ...(parsedAgentRefs.length ? { agentRefs: parsedAgentRefs } : {}),
      mode: 'steer',
    })
    emitQueue(id)

    const steered = runInFlight(id)

    // The run ended as the flag arrived; there is no settle left to drain what is waiting
    if (!steered && !isBusy(id)) {
      void drain(id)
    }

    return steered
  }

  const removeQueued: ChatQueueActions['removeQueued'] = (id, promptId) => {
    deps.load(id)

    if (removeQueuedPrompt(id, promptId)) {
      emitQueue(id)
    }
  }

  const takeQueued: ChatQueueActions['takeQueued'] = (id, promptId) => {
    deps.load(id)

    const prompt = removeQueuedPrompt(id, promptId)

    if (!prompt) {
      return null
    }

    emitQueue(id)

    return {
      text: prompt.text,
      ...(prompt.display ? { display: prompt.display } : {}),
      images: [...prompt.images],
      sessionRefs: [...(prompt.sessionRefs ?? [])],
      agentRefs: [...(prompt.agentRefs ?? [])],
    }
  }

  const sendQueuedNow: ChatQueueActions['sendQueuedNow'] = async (id, promptId) => {
    deps.load(id)

    if (!isBusy(id)) {
      const prompt = removeQueuedPrompt(id, promptId)

      if (!prompt) {
        return false
      }

      emitQueue(id)

      try {
        await send(
          id,
          prompt.text,
          prompt.images,
          prompt.display,
          prompt.sessionRefs,
          prompt.agentRefs,
          prompt.internal ? { internal: true } : undefined,
        )
      } catch (error) {
        unshiftQueuedPrompts(id, [prompt])
        emitQueue(id)
        throw error
      }

      return false
    }

    // It becomes the head and steers: the run in flight absorbs it at its next boundary
    if (!promoteQueuedPrompt(id, promptId)) {
      return false
    }

    emitQueue(id)

    const steered = runInFlight(id)

    if (!steered && !isBusy(id)) {
      void drain(id)
    }

    return steered
  }

  return {
    send,
    drain,
    afterRun,
    enqueue,
    steer,
    removeQueued,
    takeQueued,
    sendQueuedNow,
    withRunClaim,
    beginClaimedRun,
    submitHooks,
    fitAttached,
    assertWorkspaceConnection,
  }
}
