import type { ChatNestedCall } from '../../shared/chat/chat.js'
import type { CallGate } from './chat-gate.js'
import type { Limiter } from './chat-tools.js'
import type { NestedCallInput, NestedCallOutcome } from './tools/types.js'
import type { ToolCall } from '@earendil-works/pi-ai'
import { isRecord } from '../../shared/core/guards.js'

/**
 * The path a script's tool call takes. It is not a shortcut: the call is budgeted, shown on its
 * parent's row, cleared and run by the same `CallGate` a direct call uses, and its PostToolUse
 * context is handed back so the parent's result carries it.
 *
 * The one thing that differs is where it is displayed. A nested call has no part of its own, so its
 * state travels inside the parent tool part, and its id is namespaced with the parent's.
 */

export type NestedCalls = {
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

    // Numbered before anything can refuse it: a budget denial still gets its own line on the card
    const n = (seen.get(parentId) ?? 0) + 1

    seen.set(parentId, n)

    const id = `${parentId}/${n}`
    const shown: ChatNestedCall = { id, name, args: previewOf(args), status: 'running' }

    if (!deps.budget.take()) {
      const output = `This reply has used its budget of ${deps.budget.limit()} tool calls, so "${name}" did not run. Return what you have; the user can extend the budget.`

      deps.show(parentId, { ...shown, status: 'denied' })

      return { output, isError: true }
    }

    const toolCall: ToolCall = {
      type: 'toolCall',
      id,
      name,
      // A script's arguments made a JSON round trip already; anything else is not a call we can make
      arguments: (isRecord(args) ? args : {}) as ToolCall['arguments'],
    }

    deps.show(parentId, shown)

    // The user's stop and the script's end both cancel the call; the script's own signal also fires
    // when the sandbox closes, so a call it never awaited does not outlive its parent.
    const signal = AbortSignal.any([deps.runSignal, input.signal])
    const cancelled = (): NestedCallOutcome => {
      deps.show(parentId, { ...shown, status: 'cancelled' })

      return { output: '[aborted before the tool was started]', isError: true }
    }

    let release: (() => void) | undefined

    try {
      release = await deps.limiter.acquire(signal)
    } catch {
      // Waiting for a slot is still waiting to be told to stop
      return cancelled()
    }

    try {
      if (signal.aborted) {
        return cancelled()
      }

      const entry = await deps.gate.clear(toolCall, {
        signal,
        parent: { id: parentId, tool: parentTool },
      })

      if (entry.refused !== true) {
        await deps.gate.run(entry, { signal })
      }

      const status =
        entry.refused === true
          ? 'denied'
          : signal.aborted && entry.durationMs === undefined
            ? 'cancelled'
            : entry.isError === true
              ? 'error'
              : 'ok'

      deps.show(parentId, {
        ...shown,
        status,
        ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
      })

      if (entry.hookContext) {
        hooks.set(parentId, [...(hooks.get(parentId) ?? []), entry.hookContext])
      }

      return {
        output: entry.output ?? '',
        isError: entry.isError === true,
        ...(entry.structured === undefined ? {} : { structured: entry.structured }),
        ...(entry.images?.length ? { images: entry.images } : {}),
      }
    } finally {
      release()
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
