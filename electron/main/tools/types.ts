import type { ChatAnswers, ChatQuestion, ChatTodo } from '../../../shared/chat/chat.js'
import type { NamedRoot } from '../../../shared/chat/workspace-roots.js'
import type { DrawImageOptions, GeneratedImages } from '../../../shared/tools/generate-image.js'
import type { ToolGroup, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ResolvedPath } from './paths.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'

/**
 * A tool is a self-contained module: schema, description and execution in one file, and the only
 * thing it may use from the run is this host. Nothing here imports the run engine, which is what
 * keeps adding a tool from touching chat-run.ts.
 */

/**
 * The tool that changes Pilot's own configuration. Its vocabulary lives here rather than in its own
 * module because the approval gate has to recognise a config write without importing the tool.
 */
export const pilotConfigName = 'pilot_config'

/** Every action the tool accepts; the schema is built from this list. */
export const pilotConfigActions = [
  'settings.get',
  'settings.set',
  'command.save',
  'command.delete',
  'mcp.list',
  'mcp.save',
  'mcp.delete',
] as const

/**
 * The actions that change something. Everything else only reads, which is what lets the gate ask
 * for a config write and let a lookup through.
 */
export const pilotConfigWriteActions: ReadonlySet<string> = new Set([
  'settings.set',
  'command.save',
  'command.delete',
  'mcp.save',
  'mcp.delete',
])

/** What a tool declares: enough for another tool to call it without holding its `execute`. */
export type ToolDeclaration = Pick<
  AgentTool<any>,
  'name' | 'description' | 'parameters' | 'outputSchema'
>

/** One tool call a script asked for, on behalf of the tool that is running it. */
export type NestedCallInput = {
  parentId: string
  parentTool: string
  name: string
  args: unknown
  /** The script's own toolbox signal: script end, timeout and the user's stop all abort it. */
  signal: AbortSignal
  /** A write a side agent may not make without the user seeing it. */
  forceApproval?: boolean
}

/** What a nested call resolved to; `isError` is a result, not a rejection. */
export type NestedCallOutcome = {
  output: string
  isError: boolean
  structured?: unknown
  /** Pictures the tool returned, so a script can show them with `image()`. */
  images?: readonly { mimeType: string; data: string }[]
}

/** What a writable sub-agent answers: the report and the files it changed. */
export type WorkerResult = {
  text: string
  steps: number
  files: readonly string[]
}

/** What a tool may use from the run it belongs to. Injected, never imported. */
export type ToolHost = {
  sessionId?: string
  /** The primary folder: what a tool is built with, and where a command runs when it names none. */
  cwd: string
  /** Environment overlay for spawned tools, built from the session's hook env file. */
  env?: Record<string, string> | (() => Record<string, string>)
  /**
   * A leading folder label picks one of the workspace's folders, the rest is relative to it; without
   * it a tool could only ever reach the primary folder.
   */
  resolvePath: (path: string) => ResolvedPath
  /** The workspace's folders: a tool that hides part of a tree needs one as its base. */
  roots: readonly NamedRoot[]
  /** Pushes the session state the renderer reads (an open questionnaire, for example). */
  notify: () => void
  /** Blocks the run until the user answers; rejects when the run is stopped. */
  ask: (questions: ChatQuestion[]) => Promise<ChatAnswers>
  /** Replaces the conversation's plan, stores it and pushes the new state to the renderer. */
  setTodos: (todos: ChatTodo[]) => void | Promise<void>
  /**
   * Runs a read-only sub-agent and returns its conclusion. Absent where there is no model to run one
   * with; `signal` is the calling tool's own, so a script that ends also ends the sub-agent.
   */
  explore?: (prompt: string, signal?: AbortSignal) => Promise<{ text: string; steps: number }>
  /**
   * Runs a writable sub-agent that edits through this run's gate. `parentId` is the worker tool's own
   * call id, so its nested calls and approval cards sit on that row.
   */
  work?: (
    prompt: string,
    signal: AbortSignal | undefined,
    parentId: string,
  ) => Promise<WorkerResult>
  /** Consults the advisor model with the conversation so far. Absent outside a run. */
  advise?: (question: string, signal?: AbortSignal) => Promise<{ text: string; trimmed: boolean }>
  /** Draws a picture with the configured image model. Absent when none is set up. */
  generateImage?: (prompt: string, options: DrawImageOptions) => Promise<GeneratedImages>
  /**
   * Declarations only, so a script cannot reach another tool's `execute` and skip the gate. Absent
   * outside a run.
   */
  callable?: () => readonly ToolDeclaration[]
  /**
   * Runs another tool as this one's child, through the same policy, hooks, approval card and snapshot
   * a direct call gets. A tool failure is a result, not a rejection.
   */
  callTool?: (input: NestedCallInput) => Promise<NestedCallOutcome>
}

export type ToolModule = {
  /** The pi tool name, which is also the id the toggle is stored under. */
  name: string
  group: ToolGroup
  /** Set for a tool that came from an MCP server, so the settings list can group by server. */
  serverId?: string
  /** What the settings list shows when the name it stores is not what a person should read. */
  displayName?: string
  /** One line for the settings list; only the tools no locale catalog knows have one. */
  description?: string
  /** How the tool loads until the user says otherwise. Absent means `lazy`. */
  defaultMode?: ToolMode
  /** The app cannot work without it, so it is always declared and the control renders locked. */
  locked?: boolean
  /** One sentence appended to the system prompt while the tool is enabled. */
  guideline?: string
  /** Tools that are useless without this one, loaded alongside it. One-directional. */
  loadsWith?: readonly string[]
  create: (host: ToolHost) => AgentTool<any>
}

/** A tool the model can load but has not been given yet: index entry plus the tool it builds. */
export type DeferredTool = {
  name: string
  /** One line derived from the tool's own description, for the index in the system prompt. */
  description: string
  /** Set for a tool that came from an MCP server, so the index can list the built-ins first. */
  serverId?: string
}

/** One run's tools, already filtered by the user's modes. */
export type Toolset = {
  /** Declared when the run starts: the `always` tools, whatever was loaded earlier, and `tool_search`. */
  tools: AgentTool<any>[]
  /** Enabled but not declared; the system prompt lists them so the model knows what to load. */
  deferred: DeferredTool[]
  /** System-prompt additions of every enabled tool, declared or deferred, in registry order. */
  guidelines: string[]
  /** Declared names, in declaration order; the token estimate is cached under them. */
  names: string[]
  /**
   * Every enabled tool, declared or not: a load mid-conversation delivers its declaration through the
   * transcript instead of widening `tools`, so the run must still execute it.
   */
  available: ReadonlyMap<string, AgentTool<any>>
  /** Registered but turned off, so a call to one can say why it failed. */
  disabled: ReadonlySet<string>
}
