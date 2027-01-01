import type {
  ChatAnswers,
  ChatQuestion,
  ChatSubagentSummary,
  ChatTodo,
  SharedBoardEntry,
  SharedBoardKind,
  SharedNote,
  SharedTask,
  SharedTaskCreateInput,
  SharedTaskFileConflict,
  SharedTaskUpdateInput,
} from '../../../shared/chat/chat.js'
import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { DecideOptions, DecideResult } from '../../../shared/tools/decision.js'
import type { DrawImageOptions, GeneratedImages } from '../../../shared/tools/generate-image.js'
import type { ToolGroup, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { ResolvedPath } from './paths.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ClassifierContext } from '@earendil-works/pi-ai'
import type { CodemodeTool } from '@earendil-works/pi-codemode'
import { isRecord } from '../../../shared/core/guards.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'

export const connectionIdOfHost = (host: Pick<ToolHost, 'roots'>): ConnectionId =>
  host.roots[0]?.connectionId ?? localConnectionId

/** Declared here so the approval gate recognises config writes without importing `pilot-config.ts`. */
export const pilotConfigName = 'pilot_config'

export const pilotConfigActions = [
  'settings.get',
  'settings.set',
  'command.save',
  'command.delete',
  'mcp.list',
  'mcp.save',
  'mcp.delete',
  'agent.list',
  'agent.save',
  'agent.delete',
  'squad.list',
  'squad.save',
  'squad.delete',
] as const

export const pilotConfigWriteActions: ReadonlySet<string> = new Set([
  'settings.set',
  'command.save',
  'command.delete',
  'mcp.save',
  'mcp.delete',
  'agent.save',
  'agent.delete',
  'squad.save',
  'squad.delete',
])

export type ToolCaller = 'model' | 'tools'

export const isCallableBy = (
  callers: readonly ToolCaller[] | undefined,
  caller: ToolCaller,
): boolean => callers === undefined || callers.includes(caller)

export type ToolResultControl = {
  /** When every call in a model tool round sets `terminate: true`, end the turn without another model request. */
  readonly terminate?: boolean
}

export type ToolDeclaration = Pick<
  AgentTool<any>,
  'name' | 'description' | 'parameters' | 'outputSchema'
> & {
  callers?: readonly ToolCaller[]
}

export type NestedCallInput = {
  parentId: string
  parentTool: string
  name: string
  args: unknown
  signal: AbortSignal
  /** Pre-resolved tool for a side agent whose fixed tool set is independent of parent toggles. */
  tool?: AgentTool<any>
  /** Fires around user approval waits so a caller's script deadline can pause while blocked on the UI. */
  onApprovalWait?: (waiting: boolean) => void
}

export type NestedCallOutcome = {
  output: string
  isError: boolean
  structured?: unknown
  images?: readonly { mimeType: string; data: string }[]
}

export type ToolSubjectFn = (
  args: unknown,
  outcome?: { structured?: unknown; output?: string },
) => Record<string, unknown> | undefined

type PendingMcpNamespace = {
  serverId: string
  namespace: string
}

type SubagentSpawnInput = {
  agentId: string
  prompt: string
  title?: string
  background?: boolean
  parentToolCallId?: string
  signal?: AbortSignal
  /** Skips auto-posting a dispatch board entry when spawned by an @mention already on the board. */
  skipDispatchBoard?: boolean
}

type SubagentResumeInput = {
  subagentId: string
  agentId?: string
  prompt: string
  background?: boolean
  parentToolCallId?: string
  signal?: AbortSignal
}

export type SubagentSpawnResult = {
  id: string
  agentId: string
  agentName: string
  status: 'running' | 'done' | 'error' | 'aborted'
  text: string
  steps: number
  files: readonly string[]
}

export type SubagentReadResult = {
  id: string
  title: string
  agentId: string | null
  agentName: string
  status: 'running' | 'done' | 'error' | 'interrupted' | 'idle'
  messages: readonly { seq: number; role: 'user' | 'assistant'; text: string; error?: string }[]
}

export type SharedBoardWakeFailure = {
  target: string
  reason: string
}

type SharedBoardPostResult = {
  entry: SharedBoardEntry
  woken: string[]
  skippedBudget: string[]
  failed: SharedBoardWakeFailure[]
  ignoredMentions: string[]
  availableTargets: string[]
  truncated: boolean
  peerDisabled: boolean
}

export type SharedToolsHost = {
  notes: {
    list: () => readonly SharedNote[]
    read: (name: string) => SharedNote | null
    write: (name: string, content: string, expectedUpdatedAt?: string) => SharedNote
    append: (name: string, content: string) => SharedNote
    delete: (name: string) => boolean
  }
  tasks: {
    list: () => readonly SharedTask[]
    create: (input: SharedTaskCreateInput) => {
      task: SharedTask
      conflicts: SharedTaskFileConflict[]
      unfinishedDeps: number[]
    }
    update: (
      id: number,
      patch: SharedTaskUpdateInput,
    ) => {
      task: SharedTask
      conflicts: SharedTaskFileConflict[]
      newlyUnblocked: SharedTask[]
      unfinishedDeps: number[]
    }
    delete: (id: number) => boolean
  }
  board: {
    list: (fromSeq?: number, limit?: number) => readonly SharedBoardEntry[]
    handles?: () => ReadonlyMap<string, string>
    post: (
      kind: Exclude<SharedBoardKind, 'dispatch'>,
      body: string,
    ) => Promise<SharedBoardPostResult> | SharedBoardPostResult
  }
}

export type SubagentHost = {
  spawn: (input: SubagentSpawnInput) => Promise<SubagentSpawnResult>
  resume: (input: SubagentResumeInput) => Promise<SubagentSpawnResult>
  list: () => readonly ChatSubagentSummary[]
  read: (childId: string, fromSeq?: number) => SubagentReadResult
  wait: (
    childId: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<SubagentSpawnResult>
  steer: (childId: string, prompt: string) => Promise<boolean>
  followUp: (childId: string, prompt: string) => Promise<void>
  stop: (childId: string) => boolean
}

type CodemodeStoreHost = {
  read: () => Record<string, unknown>
  apply: (writes: { set: Record<string, unknown>; delete: readonly string[] }) => void
}

/** Run-scoped capabilities injected into tools so tools never import `chat-run.ts`. */
export type ToolHost = {
  sessionId?: string
  cwd: string
  env?: Record<string, string> | (() => Record<string, string>)
  resolvePath: (path: string) => ResolvedPath
  roots: readonly NamedRoot[]
  notify: () => void
  ask: (questions: ChatQuestion[], callId?: string) => Promise<ChatAnswers>
  setTodos: (todos: ChatTodo[]) => void | Promise<void>
  advise?: (question: string, signal?: AbortSignal) => Promise<{ text: string }>
  generateImage?: (prompt: string, options: DrawImageOptions) => Promise<GeneratedImages>
  decide?: (context: ClassifierContext, options?: DecideOptions) => Promise<DecideResult>
  subagents?: SubagentHost
  shared?: SharedToolsHost
  /** Declarations only, so scripts cannot bypass the gate by invoking `execute` directly. */
  callable?: () => readonly ToolDeclaration[]
  callTool?: (input: NestedCallInput) => Promise<NestedCallOutcome>
  codemodeStore?: CodemodeStoreHost
  pendingMcp?: () => readonly PendingMcpNamespace[]
  resolvePendingMcpTool?: (
    serverId: string,
    name: string,
    signal: AbortSignal,
    timeoutMs: number,
  ) => Promise<AgentTool<any>>
  codemodeModels?: () => CodemodeTool[]
}

export type ToolModule = {
  name: string
  group: ToolGroup
  serverId?: string
  displayName?: string
  description?: string
  /** Absent means `lazy`. */
  defaultMode?: ToolMode
  locked?: boolean
  guideline?: string | ((reachable: ReadonlySet<string>) => string)
  /** One-directional companions loaded automatically alongside this tool. */
  loadsWith?: readonly string[]
  /**
   * `safe` means the call only reads: nothing outside this process changed, so a crash may run it
   * again. Absent (or `unsafe`) means its outcome is unknown after a crash.
   */
  replay?: 'safe' | 'unsafe'
  /**
   * Only reads, with no shared state two calls could race on: consecutive calls like this run
   * together, while every other call is a serial barrier of its own. Absent means serial.
   */
  concurrencySafe?: boolean
  /** Small structured target kept whole for nested-call displays when raw args are truncated. */
  subject?: ToolSubjectFn
  /** Who may invoke this tool; absent means both model and codemode scripts. */
  callers?: readonly ToolCaller[]
  create: (host: ToolHost) => AgentTool<any>
}

export type DeferredTool = {
  name: string
  description: string
  serverId?: string
}

export type Toolset = {
  tools: AgentTool<any>[]
  /** Tools announced through the transcript, outside the frozen top-level `tools`. */
  additions: AgentTool<any>[]
  deferred: DeferredTool[]
  /** Declared or loaded tools that are no longer available in this conversation. */
  unavailable: string[]
  guidelines: string[]
  names: string[]
  /** Includes deferred tools loaded mid-conversation via transcript without widening `tools`. */
  available: ReadonlyMap<string, AgentTool<any>>
  disabled: ReadonlySet<string>
}

/** Reads the marker carried on the built tool, so it survives every wrapper that copies the tool. */
export const isConcurrencySafe = (tool: AgentTool<any> | undefined): boolean =>
  (tool as (AgentTool<any> & { concurrencySafe?: unknown }) | undefined)?.concurrencySafe === true

export const subjectOfTool = (tool: AgentTool<any> | undefined): ToolSubjectFn | undefined => {
  const fn = (tool as (AgentTool<any> & { subject?: unknown }) | undefined)?.subject

  return typeof fn === 'function' ? (fn as ToolSubjectFn) : undefined
}

export const callersOfTool = (
  tool: AgentTool<any> | undefined,
): readonly ToolCaller[] | undefined => {
  const raw = (tool as (AgentTool<any> & { callers?: unknown }) | undefined)?.callers

  return Array.isArray(raw) ? (raw as readonly ToolCaller[]) : undefined
}

export const toolControlOf = (result: unknown): ToolResultControl | undefined => {
  if (!isRecord(result) || !isRecord(result.control)) {
    return undefined
  }

  return result.control.terminate === true ? { terminate: true } : undefined
}
