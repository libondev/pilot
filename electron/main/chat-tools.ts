import type { ChatImage } from '../../shared/chat/chat.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import { maxChatImageBytes, maxChatImages } from '../../shared/chat/chat.js'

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
  /** The call was refused before it ran, so a nested caller can tell a denial from a failure. */
  refused?: boolean
  /** What PostToolUse added for this call; the run folds it into the result it records. */
  hookContext?: string
  /** Machine-readable result, when the tool declared an `outputSchema`. */
  structured?: unknown
  /** Images the call returned; the words of the result are in `output`. */
  images?: ChatImage[]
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

/**
 * A counting semaphore for calls that arrive one at a time. `runLimited` needs the whole list up
 * front, which a script's calls do not give us; the release it hands back is idempotent so a caller
 * can free the slot in a `finally` without racing the abort it caught.
 */
export type Limiter = {
  /** Rejects with an `AbortError`-named error when `signal` fires while waiting. */
  acquire: (signal?: AbortSignal) => Promise<() => void>
}

const abortedWhileWaiting = () => {
  const error = new Error('The call was aborted while waiting for a free slot.')
  error.name = 'AbortError'

  return error
}

export const createLimiter = (limit: number): Limiter => {
  let active = 0
  const waiting: { grant: () => void; abort: (error: Error) => void }[] = []

  const admit = () => {
    while (waiting.length > 0 && active < limit) {
      active += 1
      waiting.shift()?.grant()
    }
  }

  const acquire = (signal?: AbortSignal) =>
    new Promise<() => void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortedWhileWaiting())

        return
      }

      let released = false
      const release = () => {
        if (released) {
          return
        }

        released = true
        active -= 1
        admit()
      }

      const entry = {
        grant: () => {
          cleanup()
          resolve(release)
        },
        abort: (error: Error) => {
          cleanup()
          reject(error)
        },
      }

      const onAbort = () => entry.abort(abortedWhileWaiting())
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)

        const at = waiting.indexOf(entry)

        if (at >= 0) {
          waiting.splice(at, 1)
        }
      }

      // One abort listener per waiter: a shared listener would have to scan the queue on every fire
      signal?.addEventListener('abort', onAbort, { once: true })
      waiting.push(entry)
      admit()
    })

  return { acquire }
}

export const toolOutputOf = (result: AgentToolResult<unknown>) =>
  result.content
    .map((block) => (block.type === 'text' ? block.text : `[${block.mimeType} image]`))
    .join('\n')
    .trim()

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
