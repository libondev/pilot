import type { ApprovalMode } from '../settings/approval-mode.js'
import type { ConnectionId } from '../workspace/connections.js'

const hookEvents = [
  'SessionStart',
  'SessionEnd',
  'Setup',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'PreToolUse',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'MessageDisplay',
  'SubagentStart',
  'SubagentStop',
  'TaskCreated',
  'TaskCompleted',
  'Stop',
  'StopFailure',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'DirectoryAdded',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
] as const

export type HookEvent = (typeof hookEvents)[number]

export const wiredHookEvents: readonly HookEvent[] = hookEvents

export const isHookEvent = (value: unknown): value is HookEvent =>
  typeof value === 'string' && (hookEvents as readonly string[]).includes(value)

export type HookSource = 'user' | 'project' | 'local' | 'skill'

type HookCommandHandler = {
  type: 'command'
  command: string
  args?: string[]
  shell?: 'bash' | 'powershell' | 'cmd'
  async?: boolean
  asyncRewake?: boolean
}

type HookHttpHandler = {
  type: 'http'
  url: string
  headers?: Record<string, string>
  allowedEnvVars?: string[]
}

type HookMcpHandler = {
  type: 'mcp_tool'
  server: string
  tool: string
  input?: Record<string, unknown>
}

type HookModelHandler = {
  type: 'prompt' | 'agent'
  prompt: string
  model?: string
}

export type HookHandler = HookCommandHandler | HookHttpHandler | HookMcpHandler | HookModelHandler

export type CommonHookHandler = HookHandler & {
  if?: string
  timeout?: number
  statusMessage?: string
  once?: boolean
  /** Internal stable key for session-scoped once handlers, assigned at registration. */
  onceKey?: string
  onFailure?: 'continue' | 'block'
  async?: boolean
  asyncRewake?: boolean
}

export type HookMatcherGroup = {
  matcher?: string
  hooks: CommonHookHandler[]
  source: HookSource
  id: string
  /** Execution connection for session-scoped frontmatter hooks; workspace hooks use dispatch context. */
  connectionId?: ConnectionId
}

export type HookConfig = {
  version: 1
  hooks: Partial<Record<HookEvent, HookMatcherGroup[]>>
}

/** The JSON a hook receives on stdin, plus the Pilot-specific `pilot_*` fields. */
export type HookInput = {
  hook_event_name: HookEvent
  session_id: string
  cwd: string
  permission_mode?: string
  effort?: { level?: string }
  prompt_id?: string
  scratchpad_dir?: string
  tool_name?: string
  tool_name_raw?: string
  pilot_tool_name?: string
  tool_input?: Record<string, unknown>
  tool_use_id?: string
  tool_response?: Record<string, unknown>
  permission_suggestions?: unknown[]
  prompt?: string
  message?: string
  notification_type?: string
  source?: string
  reason?: string
  trigger?: string
  custom_instructions?: string
  agent_id?: string
  agent_type?: string
  stop_hook_active?: boolean
  last_assistant_message?: string
  task?: unknown
  task_content?: string
  task_status?: string
  part_id?: string
  from_model?: string
  to_model?: string
  file_path?: string
  /** The base name a file watch reported beside `file_path`. */
  matcher?: string
  [key: string]: unknown
}

/** What a call site supplies; dispatch fills the three fields common to every event. */
export type HookInputLike = Omit<HookInput, 'hook_event_name' | 'session_id' | 'cwd'> &
  Partial<Pick<HookInput, 'hook_event_name' | 'session_id' | 'cwd'>>

export type HookOutput = {
  continue?: boolean
  stopReason?: string
  systemMessage?: string
  terminalSequence?: string
  decision?: 'block'
  reason?: string
  hookSpecificOutput?: {
    hookEventName: HookEvent
    permissionDecision?: 'allow' | 'deny' | 'ask' | 'defer'
    permissionDecisionReason?: string
    updatedInput?: Record<string, unknown>
    updatedToolOutput?: string
    additionalContext?: string
    decision?: {
      behavior: 'allow' | 'deny'
      updatedInput?: Record<string, unknown>
      updatedPermissions?: unknown
    }
    retry?: boolean
    [key: string]: unknown
  }
}

type HookNoticeKind = 'status' | 'system' | 'terminal'

export type HookNotice = {
  kind: HookNoticeKind
  message: string
  /** The renderer i18n key for text Pilot wrote; a hook's own output has none and shows `message`. */
  translation?: { key: string; params?: Record<string, string> }
}

export type HookStatus = 'ok' | 'blocked' | 'error' | 'timeout'

export type HookResult = {
  id: string
  source: HookSource
  handler: CommonHookHandler
  status: HookStatus
  durationMs: number
  exitCode?: number
  stdout?: string
  stderr?: string
  output?: HookOutput
  error?: string
}

export type HookOutcome = {
  results: HookResult[]
  additionalContext: string[]
  notices: HookNotice[]
  blockReason?: string
  permissionDecision?: 'allow' | 'deny' | 'ask' | 'defer'
  permissionReason?: string
  updatedInput?: Record<string, unknown>
  updatedPermissions?: unknown
  updatedToolOutput?: string
  retry?: boolean
  stop?: boolean
  stopReason?: string
}

export const emptyOutcome = (results: HookResult[] = []): HookOutcome => ({
  results,
  additionalContext: [],
  notices: [],
})

export type HookRunRecord = {
  id: string
  at: number
  event: HookEvent
  source: HookSource
  handler: CommonHookHandler
  status: HookStatus
  durationMs: number
  exitCode?: number
  stdout?: string
  stderr?: string
  decision?: string
  reason?: string
  error?: string
}

export type HookView = {
  id: string
  source: HookSource
  event: HookEvent
  matcher?: string
  /** Where the handler sits inside its group's `hooks` list; the test action runs this one. */
  handlerIndex: number
  handler: CommonHookHandler
  /** Remote workspace hooks run through this connection in `cwd`; absent means the host. */
  connectionId?: ConnectionId
  cwd?: string
}

/** A workspace root trusted for project/local hooks; the connection keeps same paths apart. */
export type HookTrustedRoot = {
  connectionId: ConnectionId
  path: string
}

/** The renderer's mirror: every layer's hooks, trust state and latest run records. */
export type HookState = {
  hooks: HookView[]
  warnings: string[]
  trustedRoots: HookTrustedRoot[]
  records: HookRunRecord[]
}

export const hookPermissionMode = (mode: ApprovalMode | undefined): string =>
  mode === 'allow' ? 'bypassPermissions' : 'default'
