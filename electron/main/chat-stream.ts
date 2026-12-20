import type { AssistantMessage, AssistantMessageEvent, ToolCall } from '@earendil-works/pi-ai'

/**
 * What one model request offers to the reply: the normalized event stream and the final message
 * the SDK resolves for it. The round owns the open thought, the deferred stop and the decode stats.
 */
export type ModelRoundStream = AsyncIterable<AssistantMessageEvent> & {
  result(): Promise<AssistantMessage>
}

export type ModelRoundHooks = {
  /** A text delta arrived; any open thought was closed before it. */
  text(delta: string): void
  /** Whether the thinking delta was added to the open thought part. */
  thinkingDelta(delta: string): boolean
  /** The open thought ended without a completed block (text or a tool call began). */
  thinkingElapsed(durationMs: number): void
  /** A completed thinking block ended; the reply keeps it and only what follows is cut. */
  thinkingEnd(input: { text: string; durationMs: number; redacted?: true }): void
  /** A tool call card was opened in the reply. */
  toolCall(call: ToolCall): void
  /** Everything that is not a delta carries text of its own, so the delta buffer goes out first. */
  flushDeltas(): void
}

export type ModelRoundDeps = {
  controller: AbortController
  /** Monotonic ms the request was dispatched, so `firstTokenMs` describes the wait the user saw. */
  startedAt: number
  hooks: ModelRoundHooks
  now?: () => number
}

export type ModelRoundResult = {
  message: AssistantMessage
  calls: ToolCall[]
  /** Ms from request dispatch to the first content block; absent when none arrived. */
  firstTokenMs?: number
  /** Time between the first and the last streamed delta, for the decode rate. */
  decodeMs: number
  /** How many non-empty deltas this round streamed. */
  deltaCount: number
  /** Whether reasoning arrived as streamed deltas or only in the final usage figures. */
  streamedThinking: boolean
}

export type ModelRound = {
  /**
   * Defers a stop to the end of the open thought; false means nothing is open and the caller must
   * stop at once. A thought is already billed when it streams, and a block cut before `thinking_end`
   * has no signature, so the transcript can never carry it back.
   */
  deferStop(): boolean
  read(stream: ModelRoundStream): Promise<ModelRoundResult>
}

export const createModelRound = (deps: ModelRoundDeps): ModelRound => {
  const { controller, hooks } = deps
  const now = deps.now ?? (() => performance.now())
  let thinkingOpen = false
  let thinkingStartedAt = 0
  let thinkingLastDeltaAt = 0
  let stopAfterThinking = false
  let firstTokenMs: number | undefined
  let firstDeltaAt: number | undefined
  let lastDeltaAt: number | undefined
  let deltaCount = 0
  let streamedThinking = false
  const calls: ToolCall[] = []
  let current: AssistantMessage | undefined

  const stopIfDeferred = () => {
    if (!stopAfterThinking) {
      return
    }

    stopAfterThinking = false
    controller.abort()
  }

  /** Some adapters emit `thinking_end` only at the end; the first non-thinking event closes it. */
  const closeThinking = () => {
    if (!thinkingOpen) {
      return
    }

    const durationMs = Math.round((thinkingLastDeltaAt || now()) - thinkingStartedAt)

    thinkingOpen = false
    hooks.thinkingElapsed(durationMs)
    stopIfDeferred()
  }

  const deferStop = () => {
    if (!thinkingOpen) {
      stopAfterThinking = false

      return false
    }

    stopAfterThinking = true

    return true
  }

  const read = async (stream: ModelRoundStream): Promise<ModelRoundResult> => {
    for await (const event of stream) {
      // The model starts writing with one of these; the first request that says so answers ttft.
      if (
        firstTokenMs === undefined &&
        (event.type === 'text_start' ||
          event.type === 'thinking_start' ||
          event.type === 'toolcall_start')
      ) {
        firstTokenMs = Math.round(now() - deps.startedAt)
      }

      if (
        (event.type === 'text_delta' ||
          event.type === 'thinking_delta' ||
          event.type === 'toolcall_delta') &&
        event.delta.length > 0
      ) {
        const at = now()

        if (firstDeltaAt === undefined) {
          firstDeltaAt = at
        }

        lastDeltaAt = at
        deltaCount += 1

        if (event.type === 'thinking_delta') {
          streamedThinking = true
        }
      }

      // Everything that is not a delta carries text of its own, so the buffer goes out first
      if (!event.type.endsWith('_delta')) {
        hooks.flushDeltas()
      }

      if (event.type === 'text_delta') {
        closeThinking()
        hooks.text(event.delta)
        continue
      }

      if (event.type === 'thinking_start') {
        thinkingOpen = true
        thinkingStartedAt = now()
        thinkingLastDeltaAt = 0
        continue
      }

      if (event.type === 'thinking_delta') {
        if (thinkingOpen && hooks.thinkingDelta(event.delta)) {
          thinkingLastDeltaAt = now()
        }

        continue
      }

      if (event.type === 'thinking_end') {
        if (thinkingOpen) {
          const blocks = event.partial.content
          const block =
            blocks[event.contentIndex]?.type === 'thinking'
              ? blocks[event.contentIndex]
              : [...blocks].reverse().find((entry) => entry.type === 'thinking')

          hooks.thinkingEnd({
            text: event.content,
            durationMs: Math.round((thinkingLastDeltaAt || now()) - thinkingStartedAt),
            ...(block?.type === 'thinking' && block.redacted ? { redacted: true } : {}),
          })
        }

        thinkingOpen = false
        stopIfDeferred()
        continue
      }

      if (event.type === 'toolcall_end') {
        closeThinking()
        hooks.toolCall(event.toolCall)
        calls.push(event.toolCall)
        continue
      }

      if (event.type === 'done') {
        current = event.message
        continue
      }

      if (event.type === 'error') {
        current = event.error
      }
    }

    // A request that ended without closing its thought has no boundary left to wait for
    thinkingOpen = false
    stopIfDeferred()

    if (!current) {
      current = await stream.result()
    }

    const decodeMs =
      firstDeltaAt !== undefined && lastDeltaAt !== undefined
        ? Math.round(lastDeltaAt - firstDeltaAt)
        : 0

    return {
      message: current,
      calls,
      ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
      decodeMs,
      deltaCount,
      streamedThinking,
    }
  }

  return { deferStop, read }
}
