import type { Agent } from '../../shared/agents/profile.js'
import type { ChatSession, ChatUsageRequest } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { DispatchContext } from './hooks/dispatch.js'
import type {
  NestedCallInput,
  NestedCallOutcome,
  SubagentHost,
  ToolDeclaration,
  ToolHost,
} from './tools/types.js'
import type { Api, Message, Model, Models } from '@earendil-works/pi-ai'
import {
  applyCodemodeStoreWrites,
  readCodemodeStore,
  updateSessionTodos,
} from '../../shared/chat/chat-store.js'
import { isChatThinkingLevel } from '../../shared/chat/chat.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readAdvisorTurns } from '../../shared/tools/advisor-context.js'
import { runAdvisor } from './advisor.js'
import { askUser } from './chat-questions.js'
import { makeDecision } from './decision.js'
import { dispatch } from './hooks/dispatch.js'
import { readHookEnv } from './hooks/env-file.js'
import { drawPicture } from './image-draw.js'
import { logError } from './log.js'
import {
  mcpToolsOfServer,
  pendingMcpNamespaces,
  snapshot as mcpSnapshot,
  whenMcpServerReady,
} from './mcp/manager.js'
import { currentSettings } from './settings-store.js'
import { configuredModelOf, runExplore, runWorker } from './subagent.js'
import { createCodemodeModelsGlobals } from './tools/codemode-models.js'
import { toolLimits } from './tools/index.js'
import { createPathResolver } from './tools/paths.js'
import { workspacePathOptions } from './workspace/registry.js'

/** A stored side-job thinking level; empty or stale values keep the job's own default. */
const sideEffortOf = (raw: unknown) => (isChatThinkingLevel(raw) ? raw : undefined)

export type ToolHostDeps = {
  session: ChatSession
  runId: string
  roots: readonly NamedRoot[]
  cwd: string
  signal: AbortSignal
  providers: readonly ModelProvider[]
  models: Models
  model: Model<Api>
  effort: ChatSession['effort']
  agent: Agent | null
  /** Re-emits the run state when a pause appears or clears. */
  notifyPause: () => void
  notify: () => void
  notifySession: () => void
  /** The hook context a ToolHost's own `setTodos` hooks dispatch through. */
  hookCtx: (cwd: string) => DispatchContext
  /** The run's transcript as it stands when the advisor is called. */
  transcript: () => Message[]
  addSideUsage: (requests: readonly ChatUsageRequest[]) => void
  callable: () => readonly ToolDeclaration[]
  callTool: (input: NestedCallInput) => Promise<NestedCallOutcome>
  subagents?: SubagentHost
}

export const createToolHost = (deps: ToolHostDeps): ToolHost => {
  const { session, roots, models, model, agent, signal } = deps
  const host: ToolHost = {
    cwd: deps.cwd,
    sessionId: session.id,
    env: () => readHookEnv(session.id),
    resolvePath: createPathResolver(roots, workspacePathOptions()),
    roots,
    notify: deps.notify,
    ask: (questions, callId) => askUser(session.id, questions, signal, deps.notifyPause, callId),
    ...(deps.subagents ? { subagents: deps.subagents } : {}),
    explore: async (prompt, abortSignal) => {
      const settings = currentSettings()
      const subagentEffort = sideEffortOf(settings[settingsKeys.tools.subagentEffort])
      const result = await runExplore({
        prompt,
        roots,
        host,
        agent,
        models,
        limits: toolLimits(),
        model: configuredModelOf({
          providers: deps.providers,
          models,
          fallback: model,
          stored: settings[settingsKeys.tools.subagentModel],
        }),
        ...(subagentEffort ? { effort: subagentEffort } : {}),
        signal: abortSignal ?? signal,
        sessionId: session.id,
      })

      deps.addSideUsage(result.requests)

      return { text: result.text, steps: result.steps }
    },
    work: async (prompt, abortSignal, parentId) => {
      const settings = currentSettings()
      const subagentEffort = sideEffortOf(settings[settingsKeys.tools.subagentEffort])
      const result = await runWorker({
        prompt,
        roots,
        host,
        agent,
        models,
        limits: toolLimits(),
        model: configuredModelOf({
          providers: deps.providers,
          models,
          fallback: model,
          stored: settings[settingsKeys.tools.subagentModel],
        }),
        ...(subagentEffort ? { effort: subagentEffort } : {}),
        signal: abortSignal ?? signal,
        sessionId: session.id,
        parentId,
        callTool: deps.callTool,
      })

      deps.addSideUsage(result.requests)

      return { text: result.text, steps: result.steps, files: result.files }
    },
    // Read when the tool runs, not when the host is built: the run keeps appending to this list
    advise: async (question, abortSignal) => {
      const settings = currentSettings()
      const advisorModel = configuredModelOf({
        providers: deps.providers,
        models,
        fallback: model,
        stored: settings[settingsKeys.tools.advisorModel],
      })
      const advisorEffort = sideEffortOf(settings[settingsKeys.tools.advisorEffort])

      const result = await runAdvisor({
        question,
        transcript: deps.transcript(),
        turns: readAdvisorTurns(settings[settingsKeys.tools.advisorTurns]),
        roots,
        agent,
        models,
        model: advisorModel,
        ...(advisorEffort ? { effort: advisorEffort } : {}),
        // Without a configured level only the chat's own model inherits the session's effort;
        // a separate advisor model uses its own saved default or the endpoint preset.
        ...(advisorModel === model ? { sessionEffort: deps.effort } : {}),
        sessionId: session.id,
        signal: abortSignal ?? signal,
      })

      deps.addSideUsage(result.requests)

      return { text: result.text, trimmed: result.trimmed }
    },
    generateImage: async (prompt, options) => {
      const result = await drawPicture(prompt, {
        ...(options.images?.length ? { images: options.images } : {}),
        ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
        ...(options.size ? { size: options.size } : {}),
        signal: options.signal ?? signal,
        models,
      })

      // Billed to this reply, but priced at the drawing model's own rates: the request named it
      if (result.request) {
        deps.addSideUsage([result.request])
      }

      return result
    },
    decide: async (context, options) => {
      const result = await makeDecision(context, {
        ...options,
        sessionId: session.id,
        signal: options?.signal ?? signal,
        models,
      })

      if (result.request) {
        deps.addSideUsage([result.request])
      }

      return result
    },
    callable: deps.callable,
    callTool: deps.callTool,
    codemodeStore: {
      read: () => readCodemodeStore(session.id),
      apply: (writes) => applyCodemodeStoreWrites(session.id, writes),
    },
    pendingMcp: pendingMcpNamespaces,
    resolvePendingMcpTool: async (serverId, name, abortSignal, timeoutMs) => {
      await whenMcpServerReady(serverId, timeoutMs, abortSignal)

      const state = mcpSnapshot().servers.find((entry) => entry.id === serverId)

      if (state?.status === 'connecting') {
        throw new Error(`MCP server "${serverId}" is still connecting; retry shortly.`)
      }

      const modules = mcpToolsOfServer(serverId)
      const { findToolNamed } = await import('@earendil-works/pi-codemode')
      const matched = findToolNamed(modules, name)

      if (!matched) {
        const available = modules.map((entry) => entry.name)
        const reason =
          available.length > 0
            ? `Available tools: ${available.join(', ')}.`
            : state?.error
              ? `Server error: ${state.error}`
              : 'The server exposed no tools.'

        throw new Error(`MCP tool "${name}" was not found on server "${serverId}". ${reason}`)
      }

      return matched.create(host)
    },
    codemodeModels: () =>
      createCodemodeModelsGlobals({
        models,
        addSideUsage: deps.addSideUsage,
        signal,
      }),
    setTodos: async (todos) => {
      const before = session.todos ?? []
      const ctx = deps.hookCtx(deps.cwd)
      const accepted: typeof todos = []

      for (const item of todos) {
        const previous = before.find((entry) => entry.label === item.label)
        // `task_content` is the hook payload's own field name, fixed by the hook contract.
        const taskInput = (event: 'TaskCreated' | 'TaskCompleted') => ({
          hook_event_name: event,
          task: item,
          task_content: item.label,
          task_status: item.status,
        })

        if (!previous) {
          const created = await dispatch('TaskCreated', taskInput('TaskCreated'), ctx)

          if (created.blockReason) {
            ctx.onNotice?.({
              kind: 'system',
              message: `Task creation blocked: ${created.blockReason}`,
              translation: {
                key: 'chat.hookNotice.taskCreatedBlocked',
                params: { reason: created.blockReason },
              },
            })
            continue
          }
        }

        const next = { ...item }

        if (next.status === 'completed' && previous?.status !== 'completed') {
          const completed = await dispatch('TaskCompleted', taskInput('TaskCompleted'), ctx)

          if (completed.blockReason) {
            ctx.onNotice?.({
              kind: 'system',
              message: `Task completion blocked: ${completed.blockReason}`,
              translation: {
                key: 'chat.hookNotice.taskCompletedBlocked',
                params: { reason: completed.blockReason },
              },
            })
            next.status = previous?.status ?? 'pending'
          }
        }

        accepted.push(next)
      }

      session.todos = accepted

      try {
        updateSessionTodos(session.id, accepted)
      } catch (writeError) {
        // A list the user can still see beats a failed tool call: the write only matters later
        logError('chat', 'failed to store the plan', writeError)
      }

      deps.notifySession()
    },
  }

  return host
}
