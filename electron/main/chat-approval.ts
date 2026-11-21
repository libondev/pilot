import type {
  ChatApprovalDecision,
  ChatApprovalPause,
  ChatApprovalReason,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { ApprovalRule } from '../../shared/settings/approvals.js'
import type { ResolvedPath } from './tools/paths.js'
import { dirname, isAbsolute, relative } from 'node:path'
import { isRecord } from '../../shared/core/guards.js'
import { parseApprovalRules, withApprovalRule } from '../../shared/settings/approvals.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettingsOr, updateSettings } from '../../shared/settings/settings.js'
import { codemodeName } from '../../shared/tools/codemode.js'
import { emitHookEvent } from './hooks/emit.js'
import { logError } from './log.js'
import { createPauseRegistry } from './pause-registry.js'
import { pilotConfigName, pilotConfigWriteActions } from './tools/types.js'

/**
 * The gate a tool call passes before it runs: parameter rules first (a dangerous command, a path
 * outside the workspace), then the rules an "always" answer stored, then the mode and the tool
 * defaults. The mode and the rules are read per call, so a settings edit or a fresh "always" applies
 * from the next tool call on — these are run guards, not part of the frozen prompt.
 */

export type ApprovalMode = 'partial' | 'allow' | 'ask'

export type ApprovalVerdict = {
  action: 'allow' | 'ask' | 'deny'
  reason: ChatApprovalReason
  /** What an "always" answer would store; null when the call has no scope a rule can name. */
  scope: string | null
  /** The command or path lines the card shows. */
  command: string[]
}

/** Tools that ask on their own in the "partial" mode: they write, or they run anything. */
const guardedTools = new Set(['bash', 'write', 'edit'])

/** How much of a script the approval card shows before the reader opens the tool row. */
const scriptPreviewLines = 20

/**
 * Commands that ask even when a stored rule would let them through, and whose approval can never be
 * remembered. Heuristics on purpose: the mode is the real gate, these only refuse to be bypassed.
 */
const dangerousPatterns: RegExp[] = [
  // `rm -rf` in every flag order, one cluster (`-rf`, `-fr`, `-vrf`) or split (`rm -r -f`)
  /\brm\s+(?:-{1,2}[\w-]+\s+)*-{1,2}\w*r\w*f\b/i,
  /\brm\s+(?:-{1,2}[\w-]+\s+)*-{1,2}\w*f\w*r\b/i,
  /\brm\s+(?:-{1,2}[\w-]+\s+)*-{1,2}\w*r\b\s+(?:-{1,2}[\w-]+\s+)*-{1,2}\w*f\b/i,
  /\brm\s+(?:-{1,2}[\w-]+\s+)*-{1,2}\w*f\b\s+(?:-{1,2}[\w-]+\s+)*-{1,2}\w*r\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+push\b[^;&|]*(--force|\s-f)\b/i,
  /\bsudo\b/i,
]

const isInside = (root: string, path: string) => {
  const rest = relative(root, path)

  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest))
}

const argsOf = (args: unknown): Record<string, unknown> => (isRecord(args) ? args : {})

/** A config call names an action rather than a command or a file, and that is what a rule stores. */
const configActionOf = (tool: string, args: Record<string, unknown>): string | null =>
  tool === pilotConfigName && typeof args.action === 'string' ? args.action : null

/**
 * A config write is a write: it edits Pilot's own files and can start a process, so the "partial"
 * mode asks for it like it asks for `write`. The reads (`settings.get`, `mcp.list`) pass, because a
 * model that has to ask before looking will not look.
 */
const isConfigWrite = (tool: string, args: Record<string, unknown>) => {
  const action = configActionOf(tool, args)

  return action !== null && pilotConfigWriteActions.has(action)
}

const pathOf = (tool: string, args: Record<string, unknown>): string | null =>
  tool !== 'bash' && typeof args.path === 'string' && args.path.trim() ? args.path : null

const textOf = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '')

const commandOf = (tool: string, args: Record<string, unknown>): string | null =>
  tool === 'bash' && typeof args.command === 'string' && args.command.trim()
    ? args.command.trim()
    : null

/** One call, reduced to what a rule can name: the normalized command, the file's directory or the action. */
const scopeOf = (
  tool: string,
  args: Record<string, unknown>,
  resolvePath: (path: string) => ResolvedPath,
): string | null => {
  const configAction = configActionOf(tool, args)

  if (configAction) {
    return configAction
  }

  const command = commandOf(tool, args)

  if (command) {
    return command.replace(/\s+/g, ' ')
  }

  const path = pathOf(tool, args)

  return path ? dirname(resolvePath(path).path) : null
}

/** Same reduction, but what the card shows: the command, the resolved path, or the config target. */
const displayOf = (
  tool: string,
  args: Record<string, unknown>,
  resolvePath: (path: string) => ResolvedPath,
): string[] => {
  // A script is judged by reading it, and its first lines say what it is about to do
  if (tool === codemodeName) {
    const script = typeof args.code === 'string' ? args.code.trim() : ''

    return script ? script.split(/\r?\n/).slice(0, scriptPreviewLines) : []
  }

  const configAction = configActionOf(tool, args)

  if (configAction) {
    const target = textOf(args.key) || textOf(args.name)

    return [`${configAction}${target ? ` ${target}` : ''}`]
  }

  const command = commandOf(tool, args)

  if (command) {
    return [command]
  }

  const path = pathOf(tool, args)

  return path ? [resolvePath(path).path] : []
}

const matches = (rule: ApprovalRule, tool: string, scope: string | null) =>
  rule.tool === tool && rule.arg === (scope ?? '')

/** An unreadable or hand-edited settings file falls back to the defaults, never to an error. */
const policyOf = () => {
  const raw = readSettingsOr()
  const mode = raw[settingsKeys.tools.approvalMode]

  return {
    mode: mode === 'allow' || mode === 'ask' || mode === 'partial' ? mode : 'partial',
    rules: parseApprovalRules(raw[settingsKeys.tools.approvals]),
  }
}

export const reviewToolCall = (input: {
  tool: string
  args: unknown
  roots: readonly NamedRoot[]
  resolvePath: (path: string) => ResolvedPath
}): ApprovalVerdict => {
  const { mode, rules } = policyOf()
  const args = argsOf(input.args)
  const scope = scopeOf(input.tool, args, input.resolvePath)
  const command = displayOf(input.tool, args, input.resolvePath)

  // An explicit bypass: the user chose to let everything through, dangerous commands included
  if (mode === 'allow') {
    return { action: 'allow', reason: 'default', scope, command }
  }

  const bashCommand = typeof args.command === 'string' ? args.command : ''
  const isDangerous =
    input.tool === 'bash' && dangerousPatterns.some((pattern) => pattern.test(bashCommand))

  // A dangerous call always asks, and its approval is never stored: no rule may grow past it
  if (isDangerous) {
    return { action: 'ask', reason: 'dangerous', scope: null, command }
  }

  const rule = rules.find((entry) => matches(entry, input.tool, scope))

  if (rule) {
    return { action: rule.action, reason: 'default', scope, command }
  }

  if (mode === 'ask') {
    return { action: 'ask', reason: 'guarded', scope, command }
  }

  // The workspace's own files are not what this touches: it edits Pilot's configuration, which can
  // start a process the next time the app launches, so it asks even though it names no path
  if (isConfigWrite(input.tool, args)) {
    return { action: 'ask', reason: 'pilot-config', scope, command }
  }

  if (!guardedTools.has(input.tool)) {
    return { action: 'allow', reason: 'default', scope, command }
  }

  const path = pathOf(input.tool, args)

  if (path && !input.roots.some((root) => isInside(root.path, input.resolvePath(path).path))) {
    return { action: 'ask', reason: 'outside', scope, command }
  }

  return { action: 'ask', reason: 'default', scope, command }
}

export const saveHookPermissions = (value: unknown) => {
  const rules = parseApprovalRules(Array.isArray(value) ? value : [value])

  for (const rule of rules) {
    saveApprovalRule(rule)
  }
}

export const saveApprovalRule = (rule: ApprovalRule) => {
  try {
    updateSettings({
      [settingsKeys.tools.approvals]: withApprovalRule(policyOf().rules, rule),
    })
  } catch (error) {
    // The call was approved once anyway; only the "always" part is lost
    logError('chat', 'failed to store the approval rule', error)
  }
}

/**
 * The tool call a run is holding until the user decides. The `scope` rides along as meta rather than
 * in the pause, so the rule an "always" answer stores never has to reach the renderer.
 */
const pending = createPauseRegistry<ChatApprovalPause, ChatApprovalDecision, string | null>(
  'approval',
  () => ({ resolve: 'rejected' }),
)

/** The ask a session is waiting on, or undefined when its run is not asking anything. */
export const approvalPauseOf = pending.pauseOf

/** Publishes the ask and resolves with the user's decision; an aborted run resolves with `rejected`. */
export const askApproval = (input: {
  sessionId: string
  pause: Omit<ChatApprovalPause, 'requestId'>
  scope: string | null
  signal: AbortSignal | undefined
  notify: () => void
}): Promise<ChatApprovalDecision> => {
  emitHookEvent(
    'Notification',
    {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: input.pause.reason ?? input.pause.tool,
    },
    { signal: input.signal, sessionId: input.sessionId },
  )

  return pending.ask({
    sessionId: input.sessionId,
    pause: input.pause,
    meta: input.scope,
    signal: input.signal,
    notify: input.notify,
  })
}

/**
 * False when the ask is gone: it was answered already, or its run was stopped. With `remember`, the
 * rule is written here rather than by the run, so the next identical call passes unprompted.
 */
export const answerApproval = (
  requestId: string,
  decision: ChatApprovalDecision,
  remember: boolean,
) => {
  const entry = pending.answer(requestId, decision)

  if (!entry) {
    return false
  }

  if (decision === 'approved' && remember && typeof entry.meta === 'string') {
    saveApprovalRule({ tool: entry.pause.tool, arg: entry.meta, action: 'allow' })
  }

  return true
}
