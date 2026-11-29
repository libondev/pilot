import type { ApprovalMode } from '../settings/approval-mode.js'
import { isApprovalMode } from '../settings/approval-mode.js'

/** The hook wire format's name for the approval mode; the values live in settings. */
export type HookApprovalMode = ApprovalMode

/**
 * Every event name Pilot understands; events with no trigger point yet stay in the union so
 * configurations can be written ahead of their call sites.
 */
export const hookEvents = [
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
  'TeammateIdle',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'DirectoryAdded',
  'FileChanged',
  'WorktreeCreate',
  'WorktreeRemove',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'Elicitation',
  'ElicitationResult',
] as const

export type HookEvent = (typeof hookEvents)[number]

/**
 * Kept for shape compatibility but never emitted: configurations may name them, the form does not.
 */
const unwiredHookEvents = new Set<HookEvent>([
  'TeammateIdle',
  'WorktreeCreate',
  'WorktreeRemove',
  'Elicitation',
  'ElicitationResult',
])

export const wiredHookEvents = hookEvents.filter((event) => !unwiredHookEvents.has(event))

export const isHookEvent = (value: unknown): value is HookEvent =>
  typeof value === 'string' && (hookEvents as readonly string[]).includes(value)

export type HookSource = 'user' | 'project' | 'local' | 'skill'

export type HookCommandHandler = {
  type: 'command'
  command: string
  args?: string[]
  shell?: 'bash' | 'powershell' | 'cmd'
  async?: boolean
  asyncRewake?: boolean
}

export type HookHttpHandler = {
  type: 'http'
  url: string
  headers?: Record<string, string>
  allowedEnvVars?: string[]
}

export type HookMcpHandler = {
  type: 'mcp_tool'
  server: string
  tool: string
  input?: Record<string, unknown>
}

export type HookModelHandler = {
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
  transcript_path?: string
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
  agent_transcript_path?: string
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
  suppressOutput?: boolean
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
    watchPaths?: string[]
    sessionTitle?: string
    reloadSkills?: boolean
    initialUserMessage?: string
    displayContent?: string
    worktreePath?: string
    action?: 'accept' | 'decline' | 'cancel'
    content?: Record<string, unknown>
    [key: string]: unknown
  }
}

export type HookNoticeKind = 'status' | 'system' | 'terminal'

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
  watchPaths: string[]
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
  watchPaths: [],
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
}

/** The renderer's mirror: every layer's hooks, trust state and latest run records. */
export type HookState = {
  hooks: HookView[]
  warnings: string[]
  trustedRoots: string[]
  records: HookRunRecord[]
}

export const hookPermissionMode = (mode: HookApprovalMode | undefined, raw?: unknown): string => {
  if (isApprovalMode(raw)) {
    return raw === 'allow' ? 'bypassPermissions' : 'default'
  }

  return mode === 'allow' ? 'bypassPermissions' : 'default'
}
