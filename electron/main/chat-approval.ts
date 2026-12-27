import type {
  ChatApprovalDecision,
  ChatApprovalPause,
  ChatApprovalReason,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ApprovalRule } from '../../shared/settings/approvals.js'
import type { ResolvedPath } from './tools/paths.js'
import { dirname } from 'node:path'
import {
  removeStoredPause,
  rewritePauseResult,
  saveStoredPause,
  storedPauseByRequest,
  storedPausesOfSession,
  type StoredPause,
} from '../../shared/chat/pauses.js'
import { isRecord } from '../../shared/core/guards.js'
import { isApprovalMode, defaultApprovalMode } from '../../shared/settings/approval-mode.js'
import { parseApprovalRules, withApprovalRule } from '../../shared/settings/approvals.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { codemodeName } from '../../shared/tools/codemode.js'
import { deniedOutput } from './chat-tools.js'
import { emitHookEvent } from './hooks/emit.js'
import { logError } from './log.js'
import { createPauseRegistry } from './pause-registry.js'
import { currentSettings } from './settings-store.js'
import { writeSettings } from './settings-write.js'
import { isInside } from './tools/paths.js'
import { pilotConfigName, pilotConfigWriteActions } from './tools/types.js'

/**
 * The gate a tool call passes before it runs: parameter rules first (a dangerous command, a path
 * outside the workspace), then the rules an "always" answer stored, then the mode and the tool
 * defaults. Both are read per call, so these are run guards, not part of the frozen prompt.
 */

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

/** Lines of a script the card shows before the reader opens the tool row. */
const scriptPreviewLines = 20

/**
 * Commands that ask even when a stored rule would let them through, and can never be remembered.
 * Heuristics on purpose: the mode is the real gate, these only refuse to be bypassed.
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

const argsOf = (args: unknown): Record<string, unknown> => (isRecord(args) ? args : {})

/** A config call names an action rather than a command or a file, and that is what a rule stores. */
const configActionOf = (tool: string, args: Record<string, unknown>): string | null =>
  tool === pilotConfigName && typeof args.action === 'string' ? args.action : null

/**
 * A config write is a write: it edits Pilot's own files and can start a process, so "partial" asks
 * for it like for `write`. The reads pass, because a model that must ask before looking will not look.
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
    const serialized =
      configAction === 'settings.set' && args.value !== undefined
        ? JSON.stringify(args.value)?.slice(0, 120)
        : undefined
    const detail = serialized ? ` = ${serialized}` : ''

    return [`${configAction}${target ? ` ${target}` : ''}${detail}`]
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
  const raw = currentSettings()
  const mode = raw[settingsKeys.tools.approvalMode]

  return {
    mode: isApprovalMode(mode) ? mode : defaultApprovalMode,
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

  // Dangerous commands and config writes can never be bypassed or remembered by stored rules.
  if (isDangerous) {
    return { action: 'ask', reason: 'dangerous', scope: null, command }
  }

  if (isConfigWrite(input.tool, args)) {
    return { action: 'ask', reason: 'pilot-config', scope: null, command }
  }

  const rule = rules.find((entry) => matches(entry, input.tool, scope))

  if (rule) {
    return { action: rule.action, reason: 'default', scope, command }
  }

  if (mode === 'ask') {
    return { action: 'ask', reason: 'guarded', scope, command }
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

const saveApprovalRule = (rule: ApprovalRule) => {
  try {
    writeSettings({
      [settingsKeys.tools.approvals]: withApprovalRule(policyOf().rules, rule),
    })
  } catch (error) {
    // The call was approved once anyway; only the "always" part is lost
    logError('chat', 'failed to store the approval rule', error)
  }
}

/** An approval of a call a rule can name becomes that rule; a hard ask has no scope to store. */
const rememberApproval = (pause: ChatApprovalPause, scope: string | null) => {
  if (pause.rememberable && typeof scope === 'string') {
    saveApprovalRule({ tool: pause.tool, arg: scope, action: 'allow' })
  }
}

/**
 * The `scope` rides along as meta rather than in the pause, so the rule an "always" answer stores
 * never reaches the renderer. The pause itself is kept on the row while unanswered, so a crash
 * leaves the card to be answered after the restart.
 */
const pending = createPauseRegistry<ChatApprovalPause, ChatApprovalDecision, string | null>(
  'approval',
  () => ({ resolve: 'rejected' }),
  {
    asked: (entry) => {
      saveStoredPause({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        kind: 'approval',
        callId: entry.pause.partId,
        payload: entry.pause,
        scope: entry.meta ?? null,
      })
    },
    settled: (requestId) => removeStoredPause(requestId),
  },
)

/** Undefined when the session's run is not asking anything. */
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
    callId: input.pause.partId,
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

  if (decision === 'approved' && remember) {
    rememberApproval(entry.pause, entry.meta ?? null)
  }

  return true
}

const approvalPayloadOf = (
  payload: unknown,
): Omit<ChatApprovalPause, 'requestId' | 'restored'> | undefined => {
  if (
    !isRecord(payload) ||
    typeof payload.partId !== 'string' ||
    typeof payload.tool !== 'string' ||
    typeof payload.reason !== 'string' ||
    !Array.isArray(payload.command) ||
    typeof payload.rememberable !== 'boolean'
  ) {
    return undefined
  }

  return payload as unknown as Omit<ChatApprovalPause, 'requestId' | 'restored'>
}

/** Picks the first valid approval pause from a pre-read session pause list. */
export const approvalFromPauses = (
  pauses: readonly StoredPause[],
): ChatApprovalPause | undefined => {
  for (const pause of pauses) {
    if (pause.kind !== 'approval') {
      continue
    }

    const payload = approvalPayloadOf(pause.payload)

    if (payload) {
      return { ...payload, requestId: pause.requestId, restored: true }
    }
  }

  return undefined
}

/** An approval whose run died: shown again on its tool card until it is answered. */
export const restoredApprovalOf = (sessionId: string): ChatApprovalPause | undefined =>
  approvalFromPauses(storedPausesOfSession(sessionId, 'approval'))

/**
 * Applies an answer to an approval whose run died. An approval of a call a rule can name is kept as
 * that rule, so the continued reply's retry passes without asking twice; a refusal takes the
 * interrupted call's place in the transcript. The caller continues the reply.
 */
export const answerRestoredApproval = (
  requestId: string,
  decision: ChatApprovalDecision,
): { sessionId: string } | undefined => {
  const pause = storedPauseByRequest(requestId)

  if (!pause || pause.kind !== 'approval') {
    return undefined
  }

  const payload = approvalPayloadOf(pause.payload)

  if (!payload) {
    return undefined
  }

  const restored: ChatApprovalPause = { ...payload, requestId: pause.requestId }

  if (decision === 'approved') {
    rememberApproval(restored, pause.scope)
  } else if (!restored.via) {
    // A script's nested call has no row of its own in the transcript, so only the card can say no
    rewritePauseResult({
      pause,
      toolName: restored.tool,
      output: deniedOutput(restored.tool),
      isError: true,
    })
  }

  removeStoredPause(requestId)

  return { sessionId: pause.sessionId }
}
