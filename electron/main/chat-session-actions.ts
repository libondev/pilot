import type {
  ChatEffortLevel,
  ChatImage,
  ChatModelRef,
  ChatSession,
  ChatSessionState,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ChatQueueActions, PromptInput } from './chat-queue-actions.js'
import { randomUUID } from 'node:crypto'
import {
  beginContinueRun,
  beginEditRun,
  beginRegenerateRun,
  startSession,
} from '../../shared/chat/chat-store.js'
import { AppError } from '../../shared/core/app-error.js'
import { instanceId } from './chat-instance.js'
import { abortBackgroundCompaction, isBusy } from './chat-runtime.js'
import { workspaceRootsOf } from './default-workspace.js'

type ChatSessionActionsDeps = {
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
  readSession: (id: string) => ChatSession | undefined
  readViewState: (id: string) => ChatSessionState
  load: (id: string) => ChatSession
  asAgentId: (value: unknown, roots: readonly NamedRoot[]) => Promise<string | null>
  asSquadId?: (value: unknown, roots: readonly NamedRoot[]) => Promise<string | null>
  asModelRef: (value: unknown) => ChatModelRef
  asEffort: (value: unknown) => ChatEffortLevel
  queue: Pick<
    ChatQueueActions,
    | 'send'
    | 'withRunClaim'
    | 'beginClaimedRun'
    | 'submitHooks'
    | 'fitAttached'
    | 'assertWorkspaceConnection'
  >
}

export const createChatSessionActions = (deps: ChatSessionActionsDeps) => {
  const { queue } = deps

  /**
   * First message of a draft: the session row is created in the same transaction, so an
   * opened-but-unused conversation never exists as a session.
   */
  const start = async (
    id: string,
    containerId: string,
    agentId: unknown,
    model: unknown,
    effort: unknown,
    text: unknown,
    images: unknown,
    display?: unknown,
    sessionRefs?: unknown,
    squadId?: unknown,
    agentRefs?: unknown,
  ): Promise<ChatSessionState> => {
    const {
      attached,
      body,
      shown,
      sessionRefs: parsedRefs,
      agentRefs: parsedAgentRefs,
    } = deps.readPrompt(text, images, display, sessionRefs, agentRefs)
    const refs = parsedRefs.filter((ref) => ref.sessionId !== id)
    const roots = workspaceRootsOf(containerId)
    const squad = deps.asSquadId ? await deps.asSquadId(squadId, roots) : null
    // A file deleted between the pick and the send falls back to the built-in behaviour
    const agent = await deps.asAgentId(agentId, roots)

    if (deps.readSession(id)) {
      await queue.send(id, body, attached, shown, refs, parsedAgentRefs)

      return deps.readViewState(id)
    }

    await queue.assertWorkspaceConnection(containerId)

    return queue.withRunClaim(id, async (run) => {
      const ref = deps.asModelRef(model)
      const level = deps.asEffort(effort)
      const prepared = await queue.fitAttached(attached, body, ref)
      const hookContext = await queue.submitHooks(id, prepared.body)

      if (hookContext) {
        run.hookContext.push(hookContext)
      }

      await queue.beginClaimedRun({
        id,
        run,
        model: ref,
        transcript: 'append',
        begin: (runId) =>
          startSession({
            id,
            containerId,
            agentId: agent,
            squadId: squad,
            model: ref,
            effort: level,
            runId,
            owner: instanceId(),
            replyId: randomUUID(),
            prompt: prepared.body,
            ...(shown ? { display: shown } : {}),
            images: prepared.images,
            ...(refs.length ? { sessionRefs: refs } : {}),
            ...(parsedAgentRefs.length ? { agentRefs: parsedAgentRefs } : {}),
          }),
      })

      return deps.readViewState(id)
    })
  }

  const regenerate = async (id: string): Promise<void> => {
    if (isBusy(id)) {
      throw new AppError('chat.busy')
    }

    const session = deps.load(id)
    abortBackgroundCompaction(id)

    await queue.withRunClaim(id, async (run) =>
      queue.beginClaimedRun({
        id,
        run,
        model: session.model,
        transcript: 'reopen',
        begin: (runId) => beginRegenerateRun({ sessionId: id, runId, owner: instanceId() }),
      }),
    )
  }

  const continueReply = async (id: string): Promise<void> => {
    if (isBusy(id)) {
      throw new AppError('chat.busy')
    }

    const session = deps.load(id)

    await queue.withRunClaim(id, async (run) =>
      queue.beginClaimedRun({
        id,
        run,
        model: session.model,
        transcript: 'reopen',
        begin: (runId) => {
          const begun = beginContinueRun({ sessionId: id, runId, owner: instanceId() })

          // The row is already on screen, so the run appends to its parts; follow-ups of the answer that
          // just ended are dropped before the new text lands.
          run.parts = begun.parts.filter((part) => part.type !== 'suggestions')
          run.continuing = true

          if (begun.usage) {
            run.resumeUsage = begun.usage
          }

          if (begun.responseMs) {
            run.resumeResponseMs = begun.responseMs
          }

          if (begun.durationMs !== undefined) {
            run.resumeDurationMs = begun.durationMs
          }
        },
      }),
    )
  }

  const editResend = async (
    id: string,
    messageId: string,
    text: unknown,
    images: unknown,
    display?: unknown,
    sessionRefs?: unknown,
    agentRefs?: unknown,
  ): Promise<void> => {
    const {
      attached,
      body,
      shown,
      sessionRefs: parsedRefs,
      agentRefs: parsedAgentRefs,
    } = deps.readPrompt(text, images, display, sessionRefs, agentRefs)
    const refs = parsedRefs.filter((ref) => ref.sessionId !== id)

    if (isBusy(id)) {
      throw new AppError('chat.busy')
    }

    const session = deps.load(id)

    await queue.assertWorkspaceConnection(session.containerId)
    abortBackgroundCompaction(id)
    const prepared = await queue.fitAttached(attached, body, session.model)

    await queue.withRunClaim(id, async (run) =>
      queue.beginClaimedRun({
        id,
        run,
        model: session.model,
        transcript: 'reset',
        begin: (runId) =>
          beginEditRun({
            sessionId: id,
            messageId,
            runId,
            owner: instanceId(),
            replyId: randomUUID(),
            // The box holds the prompt's own images and session chips too, so the edit replaces them
            text: prepared.body,
            ...(shown ? { display: shown } : {}),
            images: prepared.images,
            ...(refs.length ? { sessionRefs: refs } : {}),
            ...(parsedAgentRefs.length ? { agentRefs: parsedAgentRefs } : {}),
          }),
      }),
    )
  }

  return { start, regenerate, continueReply, editResend }
}
