import type { HookEvent, HookInput, HookOutcome, HookOutput, HookResult } from './types.js'
import { isRecord } from '../core/guards.js'
import { emptyOutcome, isHookEvent } from './types.js'

export const outputLimit = 10_000
export const outputPreview = 2_000

export const stdinOf = (input: HookInput): string => JSON.stringify(input)

export type ParsedStdout = {
  output?: HookOutput
  plainText?: string
  error?: string
}

const copySpecific = (
  output: HookOutput,
  value: Record<string, unknown>,
  event: HookEvent | undefined,
) => {
  const specific = value.hookSpecificOutput

  if (!isRecord(specific) || !isHookEvent(specific.hookEventName)) {
    return 'hooks.output.hookEventInvalid'
  }

  // A decision written for another event is not this event's decision
  if (event && specific.hookEventName !== event) {
    return 'hooks.output.hookEventInvalid'
  }

  const target: NonNullable<HookOutput['hookSpecificOutput']> = {
    hookEventName: specific.hookEventName,
  }

  if (
    specific.permissionDecision === 'allow' ||
    specific.permissionDecision === 'deny' ||
    specific.permissionDecision === 'ask' ||
    specific.permissionDecision === 'defer'
  ) {
    target.permissionDecision = specific.permissionDecision
  }

  if (typeof specific.permissionDecisionReason === 'string') {
    target.permissionDecisionReason = specific.permissionDecisionReason
  }

  if (isRecord(specific.updatedInput)) {
    target.updatedInput = specific.updatedInput
  }

  if (typeof specific.updatedToolOutput === 'string') {
    target.updatedToolOutput = specific.updatedToolOutput
  }

  if (typeof specific.additionalContext === 'string') {
    target.additionalContext = specific.additionalContext
  }

  if (specific.retry === true) {
    target.retry = true
  }

  if (isRecord(specific.decision)) {
    const decision = specific.decision

    if (decision.behavior === 'allow' || decision.behavior === 'deny') {
      target.decision = {
        behavior: decision.behavior,
        ...(isRecord(decision.updatedInput) ? { updatedInput: decision.updatedInput } : {}),
        ...(decision.updatedPermissions !== undefined
          ? { updatedPermissions: decision.updatedPermissions }
          : {}),
      }
    }
  }

  output.hookSpecificOutput = target
  return undefined
}

/** Exit 0 JSON only: a lone object, nothing but whitespace around it. */
export const parseStdout = (text: string, event?: HookEvent): ParsedStdout => {
  const trimmed = text.trim()

  if (!trimmed || !trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return { plainText: trimmed }
  }

  let value: unknown

  try {
    value = JSON.parse(trimmed)
  } catch {
    return { error: 'hooks.output.invalidJson' }
  }

  if (!isRecord(value)) {
    return { plainText: trimmed }
  }

  const output: HookOutput = {}

  if (typeof value.continue === 'boolean') {
    output.continue = value.continue
  }

  if (typeof value.stopReason === 'string') {
    output.stopReason = value.stopReason
  }

  if (typeof value.systemMessage === 'string') {
    output.systemMessage = value.systemMessage
  }

  if (typeof value.terminalSequence === 'string') {
    output.terminalSequence = value.terminalSequence
  }

  if (typeof value.reason === 'string') {
    output.reason = value.reason
  }

  if (value.decision === 'block') {
    output.decision = 'block'
  }

  if (value.hookSpecificOutput !== undefined) {
    const error = copySpecific(output, value, event)

    if (error) {
      return { error }
    }
  }

  return { output }
}

export const capOutput = (text: string, limit = outputLimit) => ({
  text: text.length <= limit ? text : text.slice(0, outputPreview),
  overflow: text.length > limit,
  length: text.length,
})

const decisionRank = { deny: 3, ask: 2, allow: 1, defer: 0 } as const

/** One reducer for every event: blocking always wins, then permission, then additive fields. */
export const mergeResults = (results: readonly HookResult[]): HookOutcome => {
  const outcome = emptyOutcome([...results])

  for (const result of results) {
    const output = result.output
    const specific = output?.hookSpecificOutput
    const reason =
      specific?.permissionDecisionReason ??
      output?.reason ??
      result.stderr?.trim() ??
      result.error ??
      undefined

    if (result.status === 'blocked' || output?.decision === 'block') {
      outcome.blockReason ??= reason || 'A hook blocked this action'
    }

    if (specific?.permissionDecision && specific.permissionDecision !== 'defer') {
      const current = outcome.permissionDecision

      if (!current || decisionRank[specific.permissionDecision] > decisionRank[current]) {
        outcome.permissionDecision = specific.permissionDecision
        outcome.permissionReason = specific.permissionDecisionReason
      }
    }

    if (specific?.decision?.behavior) {
      const decision = specific.decision.behavior === 'deny' ? 'deny' : 'allow'

      if (
        !outcome.permissionDecision ||
        decisionRank[decision] > decisionRank[outcome.permissionDecision]
      ) {
        outcome.permissionDecision = decision
        outcome.permissionReason = reason
      }

      if (specific.decision.updatedInput) {
        outcome.updatedInput = specific.decision.updatedInput
      }

      if (specific.decision.updatedPermissions !== undefined) {
        outcome.updatedPermissions = specific.decision.updatedPermissions
      }
    }

    if (output?.continue === false) {
      outcome.stop = true
      outcome.stopReason = output.stopReason ?? outcome.stopReason
    }

    if (specific?.updatedInput) {
      outcome.updatedInput = specific.updatedInput
    }

    if (specific?.updatedToolOutput !== undefined) {
      outcome.updatedToolOutput = specific.updatedToolOutput
    }

    if (specific?.additionalContext) {
      outcome.additionalContext.push(specific.additionalContext)
    }

    if (Array.isArray(specific?.watchPaths)) {
      outcome.watchPaths.push(
        ...specific.watchPaths.filter((path): path is string => typeof path === 'string'),
      )
    }

    if (specific?.retry === true) {
      outcome.retry = true
    }

    if (output?.systemMessage) {
      outcome.notices.push({ kind: 'system', message: output.systemMessage })
    }

    if (output?.terminalSequence) {
      outcome.notices.push({ kind: 'terminal', message: output.terminalSequence })
    }
  }

  return outcome
}
