import type { Agent } from '../../shared/agents/profile.js'
import type { ChatEffortLevel, ChatSession, ChatSubagentSummary } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { AgentToolSnapshot } from '../../shared/tools/tool-catalog.js'
import type { ChatQueueActions } from './chat-queue-actions.js'
import type { ResolvedSquadContext } from './squad-runtime.js'
import type { SubagentHost, SubagentReadResult, SubagentSpawnResult } from './tools/types.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { startSession } from '../../shared/chat/chat-store.js'
import { titleFromPrompt } from '../../shared/chat/chat-title.js'
import { clampEffortLevel } from '../../shared/chat/chat.js'
import { dispatchSeqOfThread, postSharedBoard } from '../../shared/chat/shared-store.js'
import { messageOf } from '../../shared/core/guards.js'
import { findProviderModel } from '../../shared/providers/model-runtime.js'
import { delegateName, subagentName } from '../../shared/tools/delegate.js'
import { emitSharedBoard, emitSubagents, listSubagentSummaries } from './chat-broadcast.js'
import { instanceId } from './chat-instance.js'
import { beginTurn, onRunSettled } from './chat-run.js'
import { abortRun, isBusy } from './chat-runtime.js'
import { logWarn } from './log.js'
import { buildSharedBrief, withSharedTools } from './squad-runtime.js'
import { agentToolSnapshot } from './tools/index.js'

export type SubagentHostFactoryInput = {
  session: ChatSession
  providers: readonly ModelProvider[]
  models: Models
  model: Model<Api>
  agent: Agent | null
  roots: readonly NamedRoot[]
  squadContext: ResolvedSquadContext
  signal: AbortSignal
  attachChildSession?: (callId: string, childSessionId: string) => void
}

type SubagentManagerDeps = {
  queueActions: ChatQueueActions
  readSession: (id: string) => ChatSession | undefined
  load: (id: string) => ChatSession
}

const defaultWaitTimeoutMs = 300_000

const extractResult = (
  child: ChatSession,
  fallbackStatus: 'done' | 'error' | 'aborted',
): SubagentSpawnResult => {
  const replies = child.messages.filter((message) => message.role === 'assistant')
  const latest = replies.at(-1)
  const files = new Set<string>()
  let steps = 0

  for (const reply of replies) {
    steps += 1

    for (const part of reply.parts ?? []) {
      if (part.type === 'changes') {
        for (const file of part.files) {
          files.add(file.path)
        }
      }
    }
  }

  let status: SubagentSpawnResult['status'] = fallbackStatus

  if (latest?.stopped || latest?.interrupted) {
    status = 'aborted'
  } else if (latest?.error) {
    status = 'error'
  }

  const changed = [...files].sort()
  const baseText =
    latest?.content?.trim() ||
    latest?.error?.trim() ||
    (status === 'aborted'
      ? 'The sub-agent was stopped before producing a conclusion.'
      : 'The sub-agent did not produce a conclusion.')
  const fileNote = changed.length ? `\n\nFiles changed: ${changed.join(', ')}` : ''

  return {
    id: child.id,
    agentId: child.agentId ?? '',
    agentName: child.subagentName ?? child.agentId ?? 'Member',
    status,
    text: `${baseText}${fileNote}`,
    steps,
    files: changed,
  }
}

const buildChildToolSnapshot = (agent: Agent): AgentToolSnapshot => {
  const snapshot = withSharedTools(agentToolSnapshot(agent.profile), true)

  // One level of delegation in phase 1 prevents recursive spawn loops.
  snapshot.modes[delegateName] = 'off'
  snapshot.modes[subagentName] = 'off'

  return snapshot
}

export const createSubagentManager = (deps: SubagentManagerDeps) => {
  const assertChildOf = (parentSessionId: string, childId: string): ChatSession => {
    const child = deps.readSession(childId)

    if (!child || child.parentSessionId !== parentSessionId) {
      throw new Error(`No subagent "${childId}" belongs to this conversation.`)
    }

    return child
  }

  const waitForChild = async (
    parentSessionId: string,
    childId: string,
    options: { signal?: AbortSignal; timeoutMs?: number; abortChildOnSignal?: boolean } = {},
  ): Promise<SubagentSpawnResult> => {
    const child = assertChildOf(parentSessionId, childId)

    if (!isBusy(childId)) {
      return extractResult(child, 'done')
    }

    const timeoutMs = options.timeoutMs ?? defaultWaitTimeoutMs

    const outcome = await new Promise<'done' | 'error' | 'aborted' | 'timeout'>((resolve) => {
      let settled = false
      const finish = (value: 'done' | 'error' | 'aborted' | 'timeout') => {
        if (settled) {
          return
        }

        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        stopListening()
        resolve(value)
      }

      const stopListening = onRunSettled(childId, (result) => finish(result))
      const onAbort = () => {
        if (options.abortChildOnSignal) {
          abortRun(childId, 'now')
        }

        finish('aborted')
      }
      const timer = setTimeout(() => finish('timeout'), timeoutMs)
      timer.unref()

      if (options.signal?.aborted) {
        onAbort()
      } else {
        options.signal?.addEventListener('abort', onAbort, { once: true })
      }
    })

    if (outcome === 'timeout') {
      return {
        id: childId,
        agentId: child.agentId ?? '',
        agentName: child.subagentName ?? child.agentId ?? 'Member',
        status: 'running',
        text: `Subagent "${childId}" is still running after ${Math.round(timeoutMs / 1000)}s.`,
        steps: 0,
        files: [],
      }
    }

    return extractResult(assertChildOf(parentSessionId, childId), outcome)
  }

  const forParent = (input: SubagentHostFactoryInput): SubagentHost => {
    const parent = input.session
    const parentInSquad = Boolean(parent.squadId)

    return {
      spawn: async ({
        agentId,
        prompt,
        title,
        background,
        parentToolCallId,
        signal,
        skipDispatchBoard,
      }) => {
        const roster = input.squadContext.roster
        const member = roster.find((entry) => entry.agent.id === agentId)

        if (!member) {
          const valid = roster.map((entry) => entry.agent.id)
          const hint = valid.length
            ? `Available agents: ${valid.join(', ')}.`
            : 'No agents are available in the current roster.'

          throw new Error(`Agent "${agentId}" is not in the current delegation roster. ${hint}`)
        }

        const targetModelRef = member.agent.model
        let found = targetModelRef ? findProviderModel([...input.providers], targetModelRef) : null

        if (!found || found.provider.disabled === true) {
          found = findProviderModel([...input.providers], {
            providerId: input.model.provider,
            modelId: input.model.id,
          })
        }

        if (!found) {
          throw new Error(`No enabled provider found for agent "${member.agent.id}" model.`)
        }

        const levels = found.model.thinkingLevels ?? []
        let effort: ChatEffortLevel

        if (member.agent.effort !== null) {
          effort = levels.length
            ? clampEffortLevel(member.agent.effort, levels)
            : member.agent.effort === 'default'
              ? 'default'
              : 'off'
        } else {
          effort = levels.length ? 'default' : 'off'
        }

        const memberInSquad =
          parentInSquad &&
          (input.squadContext.squad?.members.some((entry) => entry.agentId === agentId) ?? false)
        const agentTools = buildChildToolSnapshot(member.agent)
        const resolvedTitle = title?.trim() || `[${member.agent.name}] ${titleFromPrompt(prompt)}`
        const brief = buildSharedBrief(parent.id)
        const childPrompt = brief ? `${brief}\n\n${prompt}` : prompt
        const childId = randomUUID()
        const runId = randomUUID()
        const replyId = randomUUID()

        await deps.queueActions.withRunClaim(childId, async (run) => {
          startSession({
            id: childId,
            containerId: parent.containerId,
            agentId: member.agent.id,
            squadId: memberInSquad ? (parent.squadId ?? null) : null,
            parentSessionId: parent.id,
            parentToolCallId,
            subagentName: member.agent.name,
            subagentRole: member.role,
            title: resolvedTitle,
            agentTools,
            model: { providerId: found.provider.id, modelId: found.model.id },
            effort,
            prompt: childPrompt,
            runId,
            owner: instanceId(),
            replyId,
          })

          if (parentToolCallId) {
            input.attachChildSession?.(parentToolCallId, childId)
          }

          if (!skipDispatchBoard) {
            const leaderName = input.agent?.name ?? 'Leader'

            try {
              postSharedBoard(parent.id, {
                authorSessionId: parent.id,
                authorAgentId: input.agent?.id ?? null,
                authorName: leaderName,
                kind: 'dispatch',
                body: `Assigned "${resolvedTitle}" to ${member.agent.name}:\n${prompt.trim()}`,
                threadId: childId,
                targetAgentId: member.agent.id,
              })
              emitSharedBoard(parent.id)
            } catch (error) {
              logWarn('shared', 'failed to post dispatch entry to shared board', {
                rootSessionId: parent.id,
                childId,
                error: messageOf(error),
              })
            }
          }

          emitSubagents(parent.id)
          beginTurn(deps.load(childId), runId, run, [...input.providers], found.provider, 'reset')
        })

        if (background === true) {
          return {
            id: childId,
            agentId: member.agent.id,
            agentName: member.agent.name,
            status: 'running',
            text: `Started background task for ${member.agent.name} (${member.agent.id}).\nSubagent ID: ${childId}\nUse the \`subagent\` tool with actions "read", "wait", "steer", "follow_up", or "stop" to monitor or guide it.`,
            steps: 0,
            files: [],
          }
        }

        return waitForChild(parent.id, childId, {
          signal: signal ?? input.signal,
          abortChildOnSignal: true,
        })
      },

      list: (): readonly ChatSubagentSummary[] => listSubagentSummaries(parent.id),

      read: (childId: string, fromSeq = 1): SubagentReadResult => {
        const child = assertChildOf(parent.id, childId)
        const summary = listSubagentSummaries(parent.id).find((entry) => entry.id === childId)
        let status: SubagentReadResult['status'] = 'idle'

        if (summary?.running) {
          status = 'running'
        } else if (summary?.runStatus === 'done') {
          status = 'done'
        } else if (summary?.runStatus === 'error') {
          status = 'error'
        } else if (summary?.runStatus === 'interrupted') {
          status = 'interrupted'
        }

        return {
          id: child.id,
          title: child.title,
          agentId: child.agentId,
          agentName: child.subagentName ?? child.agentId ?? 'Member',
          status,
          messages: child.messages
            .filter((message) => message.seq >= fromSeq)
            .map((message) => ({
              seq: message.seq,
              role: message.role,
              text: message.content,
              ...(message.error ? { error: message.error } : {}),
            })),
        }
      },

      wait: (childId, options) => waitForChild(parent.id, childId, options),

      steer: async (childId, prompt) => {
        assertChildOf(parent.id, childId)

        return deps.queueActions.steer(childId, prompt, [], undefined)
      },

      followUp: async (childId, prompt) => {
        assertChildOf(parent.id, childId)

        try {
          await deps.queueActions.enqueue(childId, prompt, [], undefined)
        } catch (error) {
          throw new Error(messageOf(error))
        }
      },

      stop: (childId) => {
        assertChildOf(parent.id, childId)

        return abortRun(childId, 'now')
      },
    }
  }

  const recordSettled = (child: ChatSession, outcome: 'done' | 'error' | 'aborted') => {
    const parentId = child.parentSessionId

    if (!parentId || !deps.readSession(parentId)) {
      return
    }

    const result = extractResult(child, outcome)
    let kind: 'error' | 'update' | 'result' = 'result'

    if (result.status === 'error') {
      kind = 'error'
    } else if (result.status === 'aborted') {
      kind = 'update'
    }

    try {
      const replyToSeq = dispatchSeqOfThread(parentId, child.id)

      postSharedBoard(parentId, {
        authorSessionId: child.id,
        authorAgentId: child.agentId ?? null,
        authorName: child.subagentName ?? child.agentId ?? 'Member',
        kind,
        body: result.text.trim(),
        threadId: child.id,
        ...(replyToSeq === null ? {} : { replyToSeq }),
      })
      emitSharedBoard(parentId)
    } catch (error) {
      logWarn('shared', 'failed to post settled child result to shared board', {
        rootSessionId: parentId,
        childId: child.id,
        error: messageOf(error),
      })
    }
  }

  return {
    forParent,
    list: (parentSessionId: string) => listSubagentSummaries(parentSessionId),
    recordSettled,
  }
}
