import type { Agent } from '../../shared/agents/profile.js'
import type {
  ChatEffortLevel,
  ChatFileChange,
  ChatSession,
  ChatSubagentSummary,
  SharedBoardOutcome,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { AgentToolSnapshot } from '../../shared/tools/tool-catalog.js'
import type { ChatQueueActions } from './chat-queue-actions.js'
import type { ResolvedSquadContext } from './squad-runtime.js'
import type { SubagentHost, SubagentReadResult, SubagentSpawnResult } from './tools/types.js'
import type { Api, Model } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { startSession } from '../../shared/chat/chat-store.js'
import { titleFromPrompt } from '../../shared/chat/chat-title.js'
import { clampEffortLevel } from '../../shared/chat/chat.js'
import { dispatchSeqOfThread, postSharedBoard } from '../../shared/chat/shared-store.js'
import { messageOf } from '../../shared/core/guards.js'
import { escapeXmlAttr } from '../../shared/core/xml.js'
import { findProviderModel } from '../../shared/providers/model-runtime.js'
import { delegateName, subagentName } from '../../shared/tools/delegate.js'
import { emitSharedBoard, listSubagentSummaries } from './chat-broadcast.js'
import { instanceId } from './chat-instance.js'
import { beginTurn, onRunSettled } from './chat-run.js'
import { abortRun, isBusy } from './chat-runtime.js'
import { logWarn } from './log.js'
import { pauseKindOf } from './pause-registry.js'
import { buildSharedBrief, withSharedTools } from './squad-runtime.js'
import { askUserName } from './tools/ask-user.js'
import { agentToolSnapshot } from './tools/index.js'

export type SubagentHostFactoryInput = {
  session: ChatSession
  providers: readonly ModelProvider[]
  model: Model<Api>
  agent: Agent | null
  roots: readonly NamedRoot[]
  squadContext: ResolvedSquadContext
  signal: AbortSignal
  attachChildSession?: (callId: string, childSessionId: string) => void
}

const defaultMaxConcurrentSubagents = 8

type SubagentManagerDeps = {
  queueActions: ChatQueueActions
  readSession: (id: string) => ChatSession | undefined
  load: (id: string) => ChatSession
  notifyParent?: (parentId: string, prompt: string, display: string) => Promise<void>
  maxConcurrentSubagents?: number
}

const defaultWaitTimeoutMs = 300_000
const waitTickMs = 1_000

const escapeClosingResultTag = (value: string): string =>
  value.replace(
    /<\/(subagent-results|subagent-result|system-reminder)(\b[^>]*)>/gi,
    '&lt;/$1$2&gt;',
  )

const buildBackgroundReportPrompt = (
  results: readonly SubagentSpawnResult[],
  remainingRunning = 0,
) => {
  const names = [...new Set(results.map((item) => item.agentName))]
  const display = `[${names.join(', ')}] Background ${results.length === 1 ? 'task' : 'tasks'} finished`
  const blocks = results.map((item) => {
    const name = escapeXmlAttr(item.agentName, { collapseNewlines: true })
    const id = escapeXmlAttr(item.id, { collapseNewlines: true })
    const status = escapeXmlAttr(item.status, { collapseNewlines: true })
    const body = escapeClosingResultTag(item.text.trim())

    return `  <subagent-result id="${id}" agent="${name}" status="${status}">\n${body}\n  </subagent-result>`
  })
  const reminder =
    remainingRunning > 0
      ? `Background subagent task(s) finished (${remainingRunning} other background ${remainingRunning === 1 ? 'task is' : 'tasks are'} still running — you will be notified when they finish). React to any failures or findings now, or let the remaining work continue.`
      : 'Background subagent task(s) finished. Synthesize the results or take the next step for the user.'
  const prompt = [
    '<subagent-results>',
    ...blocks,
    '</subagent-results>',
    '<system-reminder>',
    reminder,
    '</system-reminder>',
  ].join('\n')

  return { prompt, display }
}

const extractLatestChanges = (child: ChatSession): ChatFileChange[] => {
  const messages = child.messages

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!

    if (message.role !== 'assistant') {
      continue
    }

    const parts = message.parts

    if (parts) {
      for (let j = parts.length - 1; j >= 0; j -= 1) {
        const part = parts[j]!

        if (part.type === 'changes') {
          return part.files.map((file) => ({
            ...file,
            sessionId: file.sessionId ?? child.id,
            seq: file.seq ?? part.seq,
          }))
        }
      }
    }

    return []
  }

  return []
}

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

const boardOutcomeOf = (status: SubagentSpawnResult['status']): SharedBoardOutcome => {
  if (status === 'error') {
    return 'error'
  }

  if (status === 'aborted') {
    return 'aborted'
  }

  return 'completed'
}

const buildChildToolSnapshot = (agent: Agent): AgentToolSnapshot => {
  const snapshot = withSharedTools(agentToolSnapshot(agent.profile), true)

  // One level of delegation prevents recursive spawn loops; child runs cannot prompt the user directly.
  snapshot.modes[delegateName] = 'off'
  snapshot.modes[subagentName] = 'off'
  snapshot.modes[askUserName] = 'off'

  return snapshot
}

type SettledBackground = {
  result: SubagentSpawnResult
  changes: ChatFileChange[]
}

export const createSubagentManager = (deps: SubagentManagerDeps) => {
  const pendingBgByParent = new Map<string, Set<string>>()
  const settledBgByParent = new Map<string, Map<string, SettledBackground>>()
  const readyChangesByParent = new Map<string, ChatFileChange[]>()
  const boardReportedByParent = new Map<string, Set<string>>()
  const parentWatchers = new Map<string, () => void>()
  const flushingParents = new Set<string>()

  const pushReadyChanges = (parentId: string, changes: readonly ChatFileChange[]) => {
    if (!changes.length) {
      return
    }

    let list = readyChangesByParent.get(parentId)

    if (!list) {
      list = []
      readyChangesByParent.set(parentId, list)
    }

    list.push(...changes)
  }

  const promoteSettledChanges = (parentId: string, childId: string): boolean => {
    const entry = settledBgByParent.get(parentId)?.get(childId)

    if (!entry?.changes.length) {
      return false
    }

    pushReadyChanges(parentId, entry.changes)

    return true
  }

  const takePendingChanges = (parentId: string): ChatFileChange[] => {
    const changes = readyChangesByParent.get(parentId)

    if (!changes) {
      return []
    }

    readyChangesByParent.delete(parentId)

    return changes
  }

  const dropParentWatcher = (parentId: string) => {
    const stop = parentWatchers.get(parentId)

    if (stop) {
      stop()
      parentWatchers.delete(parentId)
    }
  }

  const clearPending = (parentId: string) => {
    pendingBgByParent.delete(parentId)
    settledBgByParent.delete(parentId)
    readyChangesByParent.delete(parentId)
    boardReportedByParent.delete(parentId)
    dropParentWatcher(parentId)
  }

  const maybeFlushBackgroundReports = (parentId: string) => {
    if (!deps.notifyParent || flushingParents.has(parentId) || isBusy(parentId)) {
      return
    }

    const pending = pendingBgByParent.get(parentId)
    const settled = settledBgByParent.get(parentId)

    if (!settled?.size) {
      if (!pending?.size) {
        dropParentWatcher(parentId)
      }

      return
    }

    const entries = [...settled.values()]
    const results = entries.map((entry) => entry.result)
    const remainingRunning = pending ? [...pending].filter((childId) => isBusy(childId)).length : 0

    settledBgByParent.delete(parentId)

    if (!pending?.size) {
      dropParentWatcher(parentId)
    }

    for (const entry of entries) {
      pushReadyChanges(parentId, entry.changes)
    }

    const { prompt, display } = buildBackgroundReportPrompt(results, remainingRunning)

    flushingParents.add(parentId)
    void deps
      .notifyParent(parentId, prompt, display)
      .catch((error) => {
        logWarn('shared', 'failed to notify parent of background subagent completion', {
          parentId,
          error: messageOf(error),
        })
      })
      .finally(() => {
        flushingParents.delete(parentId)
        maybeFlushBackgroundReports(parentId)
      })
  }

  const ensureParentWatcher = (parentId: string) => {
    if (!deps.notifyParent || parentWatchers.has(parentId)) {
      return
    }

    const stop = onRunSettled(parentId, (outcome) => {
      if (outcome === 'aborted') {
        clearPending(parentId)
        return
      }

      maybeFlushBackgroundReports(parentId)
    })

    parentWatchers.set(parentId, stop)
  }

  const trackBackground = (parentId: string, childId: string) => {
    if (!deps.notifyParent) {
      return
    }

    let set = pendingBgByParent.get(parentId)

    if (!set) {
      set = new Set()
      pendingBgByParent.set(parentId, set)
    }

    set.add(childId)
    settledBgByParent.get(parentId)?.delete(childId)
    ensureParentWatcher(parentId)
  }

  const untrackBackground = (parentId: string, childId: string) => {
    const pending = pendingBgByParent.get(parentId)

    if (pending) {
      pending.delete(childId)

      if (!pending.size) {
        pendingBgByParent.delete(parentId)
      }
    }

    const settled = settledBgByParent.get(parentId)

    if (settled) {
      settled.delete(childId)

      if (!settled.size) {
        settledBgByParent.delete(parentId)
      }
    }

    const boardReported = boardReportedByParent.get(parentId)

    if (boardReported) {
      boardReported.delete(childId)

      if (!boardReported.size) {
        boardReportedByParent.delete(parentId)
      }
    }

    if (!pendingBgByParent.get(parentId)?.size && !settledBgByParent.get(parentId)?.size) {
      dropParentWatcher(parentId)
    }
  }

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
      promoteSettledChanges(parentSessionId, childId)
      untrackBackground(parentSessionId, childId)

      return extractResult(child, 'done')
    }

    const timeoutMs = options.timeoutMs ?? defaultWaitTimeoutMs
    let remainingMs = timeoutMs

    const outcome = await new Promise<'done' | 'error' | 'aborted' | 'timeout'>((resolve) => {
      let settled = false
      const finish = (value: 'done' | 'error' | 'aborted' | 'timeout') => {
        if (settled) {
          return
        }

        settled = true
        clearInterval(timer)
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
      // Pause the execution deadline while the child waits on user approval or a limit prompt.
      const timer = setInterval(() => {
        if (pauseKindOf(childId)) {
          return
        }

        remainingMs -= waitTickMs

        if (remainingMs <= 0) {
          finish('timeout')
        }
      }, waitTickMs)
      timer.unref()

      if (options.signal?.aborted) {
        onAbort()
      } else {
        options.signal?.addEventListener('abort', onAbort, { once: true })
      }
    })

    if (outcome === 'timeout') {
      trackBackground(parentSessionId, childId)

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

    const promoted = promoteSettledChanges(parentSessionId, childId)

    untrackBackground(parentSessionId, childId)

    const latestChild = assertChildOf(parentSessionId, childId)

    if (!promoted) {
      pushReadyChanges(parentSessionId, extractLatestChanges(latestChild))
    }

    return extractResult(latestChild, outcome)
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

        const maxConcurrent = deps.maxConcurrentSubagents ?? defaultMaxConcurrentSubagents
        const runningCount = listSubagentSummaries(parent.id).filter(
          (entry) => entry.running,
        ).length

        if (runningCount >= maxConcurrent) {
          throw new Error(
            `Cannot spawn another subagent: ${runningCount} subagent(s) are already running (limit: ${maxConcurrent}). Wait for an active subagent to finish or stop one before delegating again.`,
          )
        }

        const targetModelRef = member.model !== undefined ? member.model : member.agent.model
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
        const targetEffort = member.effort !== undefined ? member.effort : member.agent.effort
        let effort: ChatEffortLevel

        if (targetEffort !== null) {
          effort = levels.length
            ? clampEffortLevel(targetEffort, levels)
            : targetEffort === 'default'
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
        const brief = buildSharedBrief(parent.id, listSubagentSummaries(parent.id))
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

          beginTurn(deps.load(childId), runId, run, [...input.providers], found.provider, 'reset')
        })

        if (background === true) {
          trackBackground(parent.id, childId)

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

      resume: async ({ subagentId, agentId, prompt, background, parentToolCallId, signal }) => {
        const child = assertChildOf(parent.id, subagentId)

        if (agentId && child.agentId !== agentId) {
          throw new Error(
            `Subagent "${child.id}" belongs to "${child.agentId ?? 'unknown'}", not "${agentId}". Omit "subagent_id" to start a new "${agentId}" session.`,
          )
        }

        // Refusing a busy child prevents waitForChild from resolving on the in-flight turn before a queued prompt drains.
        if (isBusy(child.id)) {
          throw new Error(
            `Subagent "${child.id}" is currently running. Use \`subagent\` ("steer", "follow_up", or "wait") to guide or wait on it, or omit "subagent_id" to start a parallel instance.`,
          )
        }

        const maxConcurrent = deps.maxConcurrentSubagents ?? defaultMaxConcurrentSubagents
        const runningCount = listSubagentSummaries(parent.id).filter(
          (entry) => entry.running,
        ).length

        if (runningCount >= maxConcurrent) {
          throw new Error(
            `Cannot continue subagent: ${runningCount} subagent(s) are already running (limit: ${maxConcurrent}). Wait for an active subagent to finish or stop one before delegating again.`,
          )
        }

        promoteSettledChanges(parent.id, child.id)
        untrackBackground(parent.id, child.id)

        // Use send() so a concurrent race hits claimRun's busy error instead of silently queueing,
        // and omit <shared-brief> / duplicate dispatch entries to keep prefix caching and timeline spans intact.
        await deps.queueActions.send(child.id, prompt, [], undefined)

        if (parentToolCallId) {
          input.attachChildSession?.(parentToolCallId, child.id)
        }

        if (background === true) {
          trackBackground(parent.id, child.id)

          const resolvedAgentId = child.agentId ?? agentId ?? ''
          const agentName = child.subagentName ?? (resolvedAgentId || 'Member')

          return {
            id: child.id,
            agentId: resolvedAgentId,
            agentName,
            status: 'running',
            text: `Continued background task for ${agentName} (${resolvedAgentId || child.id}).\nSubagent ID: ${child.id}\nUse the \`subagent\` tool with actions "read", "wait", "steer", "follow_up", or "stop" to monitor or guide it.`,
            steps: 0,
            files: [],
          }
        }

        return waitForChild(parent.id, child.id, {
          signal: signal ?? input.signal,
          abortChildOnSignal: true,
        })
      },

      list: (): readonly ChatSubagentSummary[] => listSubagentSummaries(parent.id),

      read: (childId: string, fromSeq = 1): SubagentReadResult => {
        const child = assertChildOf(parent.id, childId)

        if (!isBusy(childId)) {
          promoteSettledChanges(parent.id, childId)
          untrackBackground(parent.id, childId)
        }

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
        trackBackground(parent.id, childId)

        return deps.queueActions.steer(childId, prompt, [], undefined)
      },

      followUp: async (childId, prompt) => {
        assertChildOf(parent.id, childId)
        trackBackground(parent.id, childId)

        try {
          await deps.queueActions.enqueue(childId, prompt, [], undefined)
        } catch (error) {
          untrackBackground(parent.id, childId)
          throw new Error(messageOf(error))
        }
      },

      stop: (childId) => {
        assertChildOf(parent.id, childId)
        untrackBackground(parent.id, childId)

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
        files: result.files,
        outcome: boardOutcomeOf(result.status),
      })
      emitSharedBoard(parentId)
    } catch (error) {
      logWarn('shared', 'failed to post settled child result to shared board', {
        rootSessionId: parentId,
        childId: child.id,
        error: messageOf(error),
      })
    }

    const boardReported = boardReportedByParent.get(parentId)
    const wasBoardReported = boardReported?.delete(child.id) ?? false

    if (wasBoardReported && !boardReported!.size) {
      boardReportedByParent.delete(parentId)
    }

    const pending = pendingBgByParent.get(parentId)
    const wasPending = pending?.delete(child.id) ?? false

    if (wasPending && !pending!.size) {
      pendingBgByParent.delete(parentId)
    }

    const latestChanges =
      wasBoardReported || (wasPending && outcome !== 'aborted') ? extractLatestChanges(child) : []

    if (wasBoardReported) {
      pushReadyChanges(parentId, latestChanges)
    }

    if (wasPending) {
      if (outcome !== 'aborted') {
        let settled = settledBgByParent.get(parentId)

        if (!settled) {
          settled = new Map()
          settledBgByParent.set(parentId, settled)
        }

        settled.set(child.id, { result, changes: latestChanges })
      }

      ensureParentWatcher(parentId)
      maybeFlushBackgroundReports(parentId)
    }
  }

  return {
    forParent,
    recordSettled,
    trackChild: (parentId: string, childId: string) => {
      if (deps.readSession(parentId)) {
        trackBackground(parentId, childId)
      }
    },
    untrackChild: (parentId: string, childId: string) => untrackBackground(parentId, childId),
    isTracked: (parentId: string, childId: string) =>
      Boolean(pendingBgByParent.get(parentId)?.has(childId)),
    markReportedByBoard: (parentId: string, childId: string) => {
      promoteSettledChanges(parentId, childId)
      untrackBackground(parentId, childId)

      if (isBusy(childId)) {
        let reported = boardReportedByParent.get(parentId)

        if (!reported) {
          reported = new Set()
          boardReportedByParent.set(parentId, reported)
        }

        reported.add(childId)
      }
    },
    takePendingChanges,
    clearPending,
  }
}
