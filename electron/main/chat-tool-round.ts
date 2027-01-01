import type { HookEvent } from '../../shared/hooks/types.js'
import type { CallGate } from './chat-gate.js'
import type { ReplyWriter } from './chat-reply.js'
import type { PlannedCall } from './chat-tools.js'
import type { DispatchContext } from './hooks/dispatch.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { Message, ToolCall } from '@earendil-works/pi-ai'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { randomUUID } from 'node:crypto'
import { toolResultText } from '../../shared/chat/tool-result.js'
import { sourcesOf } from '../../shared/chat/tool-sources.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { withNewPart, withToolOutput } from './chat-parts.js'
import { capToolOutput } from './chat-prune.js'
import { isConcurrencySafe } from './tools/types.js'

export type ToolRoundDeps = {
  gate: CallGate
  signal: AbortSignal
  nested: { takeHookContext: (parentId: string) => string | undefined }
  reply: Pick<ReplyWriter, 'parts' | 'commit' | 'flushNestedShows' | 'setParts'>
  record: (message: Message, images?: readonly string[]) => void
  /**
   * Marks the calls this batch is about to run. The transcript already carries their tool calls, so
   * a crash leaves recovery a record of which ones had started.
   */
  recordIntents: (entries: readonly PlannedCall[]) => void
  /** The hook context every dispatch of this batch runs with. */
  hookCtx: () => DispatchContext
  dispatch: typeof import('./hooks/dispatch.js').dispatch
  /** A PreToolUse stop held back until the batch finished, if one was asked for. */
  takeDeferredStop: () => string | undefined
  stopFromHook: (reason: string, event: HookEvent) => void
  pushHookContext: (text: string) => void
  /** Tools the model loaded mid-turn, owed a declaration after this batch's results. */
  takeDeclarations: () => AgentTool<any>[]
  /** How many concurrency-safe calls may run at once in this reply. */
  concurrency: number
}

type ToolRound = {
  /** Clears and runs one model batch, writing its results into the transcript. */
  run: (calls: readonly ToolCall[]) => Promise<{ terminate: boolean }>
}

type ToolBatch = {
  parallel: boolean
  entries: PlannedCall[]
}

/**
 * Consecutive concurrency-safe calls form one parallel batch; every other call is a barrier of its
 * own, so a write in the middle of a reply cannot overlap a read or another write.
 */
const toolBatchesOf = (entries: readonly PlannedCall[]): ToolBatch[] => {
  const batches: ToolBatch[] = []

  for (const entry of entries) {
    const parallel = isConcurrencySafe(entry.tool)
    const last = batches.at(-1)

    if (parallel && last?.parallel) {
      last.entries.push(entry)
    } else {
      batches.push({ parallel, entries: [entry] })
    }
  }

  return batches
}

export const createToolRound = (deps: ToolRoundDeps): ToolRound => {
  const run = async (calls: readonly ToolCall[]) => {
    const planned: PlannedCall[] = []

    for (const call of calls) {
      planned.push(await deps.gate.clear(call, { signal: deps.signal }))
    }

    const ready = planned.filter((entry) => entry.tool && entry.output === undefined)

    deps.recordIntents(ready)

    for (const batch of toolBatchesOf(ready)) {
      if (batch.parallel) {
        await mapWithConcurrency(batch.entries, deps.concurrency, (entry) =>
          deps.gate.run(entry, { signal: deps.signal }),
        )
        continue
      }

      for (const entry of batch.entries) {
        await deps.gate.run(entry, { signal: deps.signal })
      }
    }

    // Results are recorded in call order, whatever order they finished in: a transcript only reads
    // back if every call is followed by its result. A script's last transition may still be queued.
    deps.reply.flushNestedShows()

    for (const entry of planned) {
      const hookText = [entry.hookContext, deps.nested.takeHookContext(entry.call.id)]
        .filter(Boolean)
        .join('\n\n')
      const toolOutput = capToolOutput(entry.output ?? '')
      const output = hookText
        ? `${toolOutput}\n\n<system-reminder>${hookText.replace(/</g, '&lt;')}</system-reminder>`
        : toolOutput
      const images = (entry.images ?? []).map((image) => ({ id: randomUUID(), ...image }))
      const sources = entry.isError ? undefined : sourcesOf(entry.call.name, output)

      deps.reply.commit(
        withToolOutput(deps.reply.parts(), entry.call.id, {
          output,
          ...(entry.isError ? { isError: true } : {}),
          ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
          ...(sources ? { sources } : {}),
          ...(images.length ? { images } : {}),
        }),
      )

      deps.record(
        {
          role: 'toolResult',
          toolCallId: entry.call.id,
          toolName: entry.call.name,
          // The picture goes in as a block, which is the only shape a provider reads it from
          content: [
            { type: 'text', text: toolResultText(entry.call.name, output) },
            ...images.map((image) => ({
              type: 'image' as const,
              data: image.data,
              mimeType: image.mimeType,
            })),
          ],
          isError: entry.isError === true,
          timestamp: Date.now(),
          durationMs: entry.durationMs,
        },
        // Every block of this result names the part that owns its bytes, in this order
        images.map((image) => image.id),
      )
    }

    const deferredStop = deps.takeDeferredStop()

    if (deferredStop) {
      deps.stopFromHook(deferredStop, 'PostToolBatch')
    }

    const batch = await deps.dispatch(
      'PostToolBatch',
      {
        tool_name: planned[0]?.call.name ?? '',
        tool_results: planned.map((entry) => ({
          tool_use_id: entry.call.id,
          tool_name: entry.call.name,
          output: entry.output ?? '',
          isError: entry.isError === true,
        })),
      },
      deps.hookCtx(),
    )

    if (batch.additionalContext.length) {
      deps.pushHookContext(batch.additionalContext.join('\n\n'))
    }

    if (batch.blockReason) {
      deps.stopFromHook(batch.blockReason, 'PostToolBatch')
    }

    // A load widened what is callable. The declaration is replayed as a part, not by widening
    // `tools`, so the cached prefix stays the same.
    const declarations = deps.takeDeclarations()

    if (declarations.length) {
      const added = declarations.map((tool) => toToolDeclaration(tool))

      deps.record({
        role: 'system',
        content: '',
        toolsAdded: added,
        timestamp: Date.now(),
      })
      const folded = withNewPart(deps.reply.parts(), (partId) => ({
        id: partId,
        type: 'tools',
        declarations: added,
      }))

      deps.reply.setParts(folded.parts)
    }

    const terminate =
      planned.length > 0 &&
      planned.every((entry) => entry.terminate === true && entry.isError !== true)

    return { terminate }
  }

  return { run }
}
