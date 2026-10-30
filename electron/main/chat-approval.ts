import type {
  ChatApprovalDecision,
  ChatApprovalPause,
  ChatApprovalReason,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { ApprovalRule } from '../../shared/settings/approvals.js'
import type { ResolvedPath } from './tools/paths.js'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, relative } from 'node:path'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { parseApprovalRules, withApprovalRule } from '../../shared/settings/approvals.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings, updateSettings } from '../../shared/settings/settings.js'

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

const pathOf = (tool: string, args: Record<string, unknown>): string | null =>
  tool !== 'bash' && typeof args.path === 'string' && args.path.trim() ? args.path : null

const commandOf = (tool: string, args: Record<string, unknown>): string | null =>
  tool === 'bash' && typeof args.command === 'string' && args.command.trim()
    ? args.command.trim()
    : null

/** One call, reduced to what a rule can name: the normalized command, or the file's directory. */
const scopeOf = (
  tool: string,
  args: Record<string, unknown>,
  resolvePath: (path: string) => ResolvedPath,
): string | null => {
  const command = commandOf(tool, args)

  if (command) {
    return command.replace(/\s+/g, ' ')
  }

  const path = pathOf(tool, args)

  return path ? dirname(resolvePath(path).path) : null
}

/** Same reduction, but what the card shows: the command, or the resolved path. */
const displayOf = (
  tool: string,
  args: Record<string, unknown>,
  resolvePath: (path: string) => ResolvedPath,
): string[] => {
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
  let raw: Record<string, unknown> = {}

  try {
    raw = readSettings() as Record<string, unknown>
  } catch {
    raw = {}
  }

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

  if (!guardedTools.has(input.tool)) {
    return { action: 'allow', reason: 'default', scope, command }
  }

  const path = pathOf(input.tool, args)

  if (path && !input.roots.some((root) => isInside(root.path, input.resolvePath(path).path))) {
    return { action: 'ask', reason: 'outside', scope, command }
  }

  return { action: 'ask', reason: 'default', scope, command }
}

const readRules = (): ApprovalRule[] => {
  try {
    return parseApprovalRules(
      (readSettings() as Record<string, unknown>)[settingsKeys.tools.approvals],
    )
  } catch {
    return []
  }
}

export const saveApprovalRule = (rule: ApprovalRule) => {
  try {
    updateSettings({ [settingsKeys.tools.approvals]: withApprovalRule(readRules(), rule) })
  } catch (error) {
    // The call was approved once anyway; only the "always" part is lost
    console.error('[chat] failed to store the approval rule:', redactSecrets(messageOf(error)))
  }
}

/**
 * The tool call a run is holding until the user decides. Same shape as the limit pause: a session
 * has at most one run in flight, so one pending ask per session, keyed by request id for the answer
 * and by session id for the state. Nothing here survives the process.
 */

type Pending = {
  sessionId: string
  pause: ChatApprovalPause
  scope: string | null
  answer: (decision: ChatApprovalDecision) => void
}

const pending = new Map<string, Pending>()
const waiting = new Map<string, string>()

const release = (requestId: string) => {
  const entry = pending.get(requestId)

  if (!entry) {
    return
  }

  pending.delete(requestId)

  if (waiting.get(entry.sessionId) === requestId) {
    waiting.delete(entry.sessionId)
  }
}

/** The ask a session is waiting on, or undefined when its run is not asking anything. */
export const approvalPauseOf = (sessionId: string): ChatApprovalPause | undefined => {
  const requestId = waiting.get(sessionId)

  return requestId ? pending.get(requestId)?.pause : undefined
}

/**
 * Publishes the ask and resolves with the user's decision. An aborted run resolves with `rejected`:
 * a stopped run must not be left waiting on a card nobody can answer any more. With `remember`, an
 * approval is stored before it resolves, so the next identical call passes without asking.
 */
export const askApproval = (input: {
  sessionId: string
  pause: Omit<ChatApprovalPause, 'requestId'>
  scope: string | null
  signal: AbortSignal | undefined
  notify: () => void
}): Promise<ChatApprovalDecision> =>
  new Promise<ChatApprovalDecision>((resolve) => {
    const requestId = randomUUID()
    const settle = () => {
      release(requestId)
      input.signal?.removeEventListener('abort', onAbort)
      input.notify()
    }
    const onAbort = () => {
      settle()
      resolve('rejected')
    }

    pending.set(requestId, {
      sessionId: input.sessionId,
      pause: { ...input.pause, requestId },
      scope: input.scope,
      answer: (decision) => {
        settle()
        resolve(decision)
      },
    })
    waiting.set(input.sessionId, requestId)

    if (input.signal?.aborted) {
      onAbort()

      return
    }

    input.signal?.addEventListener('abort', onAbort, { once: true })
    input.notify()
  })

/** False when the ask is gone: it was answered already, or its run was stopped. */
export const answerApproval = (
  requestId: string,
  decision: ChatApprovalDecision,
  remember: boolean,
) => {
  const entry = pending.get(requestId)

  if (!entry) {
    return false
  }

  if (decision === 'approved' && remember && entry.scope !== null) {
    saveApprovalRule({ tool: entry.pause.tool, arg: entry.scope, action: 'allow' })
  }

  entry.answer(decision)

  return true
}
