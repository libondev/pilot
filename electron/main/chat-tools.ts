import type { ChatImage, ChatUsage } from '../../shared/chat/chat.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import { maxChatImageBytes, maxChatImages } from '../../shared/chat/chat.js'
import { isRecord } from '../../shared/core/guards.js'

/**
 * The pieces of a tool batch that do not depend on the conversation: how many run at once, how a
 * batch is widened without letting the worker pool out of control, and how a result or a refusal is
 * worded. The batch itself stays in the run engine, because clearing and running a call reach into
 * the transcript, the approval gate and the pause state.
 */

/** One call of a batch, from the moment it is cleared to the moment its result is emitted. */
export type PlannedCall = {
  call: ToolCall
  tool?: AgentTool<any>
  /** Set when the call never reaches the tool: refused, denied, or the name is not one we have. */
  output?: string
  isError?: boolean
  durationMs?: number
  /** What a tool that runs its own model spent, reported through its result details. */
  usage?: ChatUsage
  /** Images the call returned; the words of the result are in `output`. */
  images?: ChatImage[]
  /** Unified diff, when the tool produced one; the panel shows it instead of the summary text. */
  patch?: string
}

/**
 * At most this many calls of one batch run at once. A batch is what the model asked to do in the
 * same breath, so running them one after another only adds their durations together; the cap keeps a
 * model that asks for twelve commands from opening twelve processes at once.
 */
export const toolConcurrency = 4

/** Runs the items with at most `limit` in flight; each writes its own result, so order is the caller's. */
export const runLimited = async <T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>,
) => {
  let next = 0

  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]

      await run(item)
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
}

export const toolOutputOf = (result: AgentToolResult<unknown>) =>
  result.content
    .map((block) => (block.type === 'text' ? block.text : `[${block.mimeType} image]`))
    .join('\n')
    .trim()

/** pi's edit tool puts the patch in `details`, which the model never reads; only the panel wants it. */
export const toolPatchOf = (result: AgentToolResult<unknown>) => {
  const details = result.details

  return isRecord(details) && typeof details.patch === 'string' ? details.patch : undefined
}

/**
 * The pictures a call returned, kept beside the text: they travel to the model as content blocks and
 * to the renderer as thumbnails, neither of which a `[image/png image]` line can do.
 */
export const toolImagesOf = (result: AgentToolResult<unknown>): ChatImage[] =>
  result.content.flatMap((block) =>
    block.type === 'image' && block.data ? [{ mimeType: block.mimeType, data: block.data }] : [],
  )

/**
 * The same caps a prompt gets, because a result is one too: a single oversized picture is left to
 * the text that described it, and one call never carries more pictures than a message could.
 */
export const cappedToolImages = (images: readonly ChatImage[]): ChatImage[] =>
  images
    .filter((image) => Math.ceil((image.data.length * 3) / 4) <= maxChatImageBytes)
    .slice(0, maxChatImages)

/** Said the same way whether a rule refused the call or the user did, so the model reacts the same. */
export const deniedOutput = (tool: string) =>
  `The user denied permission for the "${tool}" call, so it did not run. Continue without it, or ask the user how to proceed.`
