import type { Agent } from '../../shared/agents/profile.js'
import type { ChatSession, ChatSubagentKind, ChatSubagentSummary } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { ChatQueueActions } from './chat-queue-actions.js'
import type { SubagentHost, SubagentReadResult, SubagentSpawnResult } from './tools/types.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { startSession } from '../../shared/chat/chat-store.js'
import { titleFromPrompt } from '../../shared/chat/chat-title.js'
import { isChatThinkingLevel } from '../../shared/chat/chat.js'
import { messageOf } from '../../shared/core/guards.js'
import { findProviderModel } from '../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { subagentProfiles } from '../../shared/tools/subagent-profiles.js'
import { emitSubagents, listSubagentSummaries } from './chat-broadcast.js'
import { instanceId } from './chat-instance.js'
import { beginTurn, onRunSettled } from './chat-run.js'
import { abortRun, isBusy } from './chat-runtime.js'
import { currentSettings } from './settings-store.js'
import { buildSubagentSystemPrompt, configuredModelOf } from './subagent.js'
import { toolLimits } from './tools/index.js'

export type SubagentHostFactoryInput = {
  session: ChatSession
  providers: readonly ModelProvider[]
  models: Models
  model: Model<Api>
  agent: Agent | null
  roots: readonly NamedRoot[]
  signal: AbortSignal
  attachChildSession?: (callId: string, childSessionId: string) => void
}

export type SubagentManagerDeps = {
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
  const fileNote =
    child.subagentKind === 'worker'
      ? `\n\n${changed.length ? `Files changed: ${changed.join(', ')}` : 'No files changed.'}`
      : ''

  return {
    id: child.id,
    status,
    text: `${baseText}${fileNote}`,
    steps,
    files: changed,
  }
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

    return {
      spawn: async ({ kind, prompt, title, background, parentToolCallId, signal }) => {
        const settings = currentSettings()
        const resolvedModel = configuredModelOf({
          providers: input.providers,
          models: input.models,
          fallback: input.model,
          stored: settings[settingsKeys.tools.subagentModel],
        })
        const found = findProviderModel([...input.providers], {
          providerId: resolvedModel.provider,
          modelId: resolvedModel.id,
        })

        if (!found) {
          throw new Error(
            `No provider found for subagent model ${resolvedModel.provider}/${resolvedModel.id}.`,
          )
        }

        const rawEffort = settings[settingsKeys.tools.subagentEffort]
        const effort = isChatThinkingLevel(rawEffort) ? rawEffort : 'off'
        const systemPrompt = await buildSubagentSystemPrompt(
          kind,
          input.roots,
          toolLimits().limitsEnabled,
          input.agent,
        )
        const toolNames = [...subagentProfiles[kind].toolNames]
        const label = kind === 'worker' ? 'Worker' : 'Explore'
        const resolvedTitle = title?.trim() || `[${label}] ${titleFromPrompt(prompt)}`
        const childId = randomUUID()
        const runId = randomUUID()
        const replyId = randomUUID()

        await deps.queueActions.withRunClaim(childId, async (run) => {
          startSession({
            id: childId,
            containerId: parent.containerId,
            agentId: parent.agentId,
            parentSessionId: parent.id,
            parentToolCallId,
            subagentKind: kind,
            title: resolvedTitle,
            systemPrompt,
            toolNames,
            model: { providerId: found.provider.id, modelId: found.model.id },
            effort,
            prompt,
            runId,
            owner: instanceId(),
            replyId,
          })

          if (parentToolCallId) {
            input.attachChildSession?.(parentToolCallId, childId)
          }

          emitSubagents(parent.id)
          beginTurn(deps.load(childId), runId, run, [...input.providers], found.provider, 'reset')
        })

        if (background === true) {
          return {
            id: childId,
            status: 'running',
            text: `Started background ${kind} subagent.\nSubagent ID: ${childId}\nUse the \`subagent\` tool with actions "read", "wait", "steer", "follow_up", or "stop" to monitor or guide it.`,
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
          kind: (child.subagentKind ?? 'explore') as ChatSubagentKind,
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

  return {
    forParent,
    list: (parentSessionId: string) => listSubagentSummaries(parentSessionId),
  }
}
