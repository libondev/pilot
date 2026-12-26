import type { ChatNestedCall } from '../../shared/chat/chat.js'
import type { CallGate } from './chat-gate.js'
import type { Limiter } from './chat-tools.js'
import type { NestedCallInput, NestedCallOutcome } from './tools/types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import { isRecord } from '../../shared/core/guards.js'
import { logWarn } from './log.js'
import { subjectOfTool } from './tools/types.js'

const maxSubjectChars = 1024

const computeSubject = (
  tool: AgentTool<any> | undefined,
  args: unknown,
  outcome: { structured?: unknown; output?: string },
): Record<string, unknown> | undefined => {
  const fn = subjectOfTool(tool)

  if (!fn) {
    return undefined
  }

  try {
    const value = fn(args, outcome)

    if (!isRecord(value)) {
      return undefined
    }

    const encoded = JSON.stringify(value)

    if (encoded === undefined || encoded.length > maxSubjectChars) {
      logWarn('tools', `dropped oversized subject for ${tool?.name ?? 'tool'}`)

      return undefined
    }

    return JSON.parse(encoded) as Record<string, unknown>
  } catch (error) {
    logWarn(
      'tools',
      `subject() failed for ${tool?.name ?? 'tool'}: ${error instanceof Error ? error.message : String(error)}`,
    )

    return undefined
  }
}

/**
 * Not a shortcut: the call is budgeted, shown on its parent's row, cleared and run by the same
 * `CallGate` a direct call uses. It differs only in where it is displayed — no part of its own, so its
 * state travels inside the parent tool part under a namespaced id.
 */

type NestedCalls = {
  call: (input: NestedCallInput) => Promise<NestedCallOutcome>
  /** Every PostToolUse context collected under one parent call; taking it clears it. */
  takeHookContext: (parentId: string) => string | undefined
}

export const createNestedCalls = (deps: {
  gate: CallGate
  runSignal: AbortSignal
  budget: { take: () => boolean; limit: () => number }
  show: (parentId: string, call: ChatNestedCall) => void
  /** Shared by the whole run, so two scripts cannot double the concurrency */
  limiter: Limiter
}): NestedCalls => {
  const seen = new Map<string, number>()
  const hooks = new Map<string, string[]>()
  // Maps any nested call id back to its top-level ChatPart so multi-level nesting stays anchored
  const rootOf = new Map<string, string>()

  const argsPreviewLimit = 200

  /** The line the parent's card shows beside the call; the value itself stays in the script. */
  const previewOf = (args: unknown) => {
    const clamp = (text: string) =>
      text.length > argsPreviewLimit ? `${text.slice(0, argsPreviewLimit)}…` : text

    // The command or target is what a person reads; the rest of the arguments are noise
    if (isRecord(args)) {
      for (const key of ['command', 'query', 'pattern', 'url', 'path'] as const) {
        const value = args[key]

        if (typeof value === 'string' && value.trim()) {
          return clamp(value.trim())
        }
      }
    }

    try {
      return clamp(JSON.stringify(args) ?? '')
    } catch {
      return ''
    }
  }

  const call = async (input: NestedCallInput): Promise<NestedCallOutcome> => {
    const { parentId, parentTool, name, args } = input
    const rootId = rootOf.get(parentId) ?? parentId

    // Numbered before anything can refuse it: a budget denial still gets its own line on the card
    const n = (seen.get(rootId) ?? 0) + 1

    seen.set(rootId, n)

    const id = `${rootId}/${n}`
    const shown: ChatNestedCall = { id, name, args: previewOf(args), status: 'running' }

    if (!deps.budget.take()) {
      const output = `This reply has used its budget of ${deps.budget.limit()} tool calls, so "${name}" did not run. Return what you have; the user can extend the budget.`

      deps.show(rootId, { ...shown, status: 'denied' })

      return { output, isError: true }
    }

    const toolCall: ToolCall = {
      type: 'toolCall',
      id,
      name,
      // A script's arguments made a JSON round trip already; anything else is not a call we can make
      arguments: (isRecord(args) ? args : {}) as ToolCall['arguments'],
    }

    deps.show(rootId, shown)

    // The user's stop and the script's end both cancel the call; the script's signal also fires when
    // the sandbox closes, so a call it never awaited does not outlive its parent.
    const signal = AbortSignal.any([deps.runSignal, input.signal])
    const cancelled = (): NestedCallOutcome => {
      deps.show(rootId, { ...shown, status: 'cancelled' })

      return { output: '[aborted before the tool was started]', isError: true }
    }

    rootOf.set(id, rootId)

    try {
      if (signal.aborted) {
        return cancelled()
      }

      const entry = await deps.gate.clear(toolCall, {
        signal,
        parent: { id: rootId, tool: parentTool },
        ...(input.forceApproval ? { forceApproval: true } : {}),
        ...(input.tool ? { tool: input.tool } : {}),
        ...(input.onApprovalWait ? { onApprovalWait: input.onApprovalWait } : {}),
      })

      if (entry.refused !== true) {
        let release: (() => void) | undefined

        // The slot covers execution only: waiting for approval or a hook must not hold one
        try {
          try {
            release = await deps.limiter.acquire(signal)
          } catch {
            return cancelled()
          }

          if (signal.aborted) {
            return cancelled()
          }

          await deps.gate.run(entry, { signal })
        } finally {
          release?.()
        }
      }

      let status: ChatNestedCall['status'] = 'ok'

      if (entry.refused === true) {
        status = 'denied'
      } else if (signal.aborted && entry.durationMs === undefined) {
        status = 'cancelled'
      } else if (entry.isError === true) {
        status = 'error'
      }

      const subject =
        entry.refused === true
          ? undefined
          : computeSubject(entry.tool, entry.call.arguments, {
              structured: entry.structured,
              output: entry.output,
            })

      deps.show(rootId, {
        ...shown,
        status,
        ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
        ...(subject ? { subject } : {}),
      })

      if (entry.hookContext) {
        hooks.set(rootId, [...(hooks.get(rootId) ?? []), entry.hookContext])
      }

      return {
        output: entry.output ?? '',
        isError: entry.isError === true,
        ...(entry.structured === undefined ? {} : { structured: entry.structured }),
        ...(entry.images?.length ? { images: entry.images } : {}),
      }
    } finally {
      rootOf.delete(id)
    }
  }

  const takeHookContext = (parentId: string) => {
    const collected = hooks.get(parentId)

    if (!collected?.length) {
      return undefined
    }

    hooks.delete(parentId)

    return collected.join('\n\n')
  }

  return { call, takeHookContext }
}
