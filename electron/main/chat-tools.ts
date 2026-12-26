import type { ChatImage } from '../../shared/chat/chat.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import {
  chatImageBytesOf,
  isChatImageMimeType,
  maxChatImageBytes,
  maxChatImages,
  maxChatImagesTotalBytes,
} from '../../shared/chat/chat.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readToolConcurrency } from '../../shared/tools/tool-limits.js'
import { currentSettings } from './settings-store.js'

export type PlannedCall = {
  call: ToolCall
  tool?: AgentTool<any>
  /** Set for nested calls so PostToolUse hooks receive `pilot_parent_tool_use_id`. */
  parent?: { id: string; tool: string }
  /** Set when the call never reaches the tool: refused, denied, or the name is not one we have. */
  output?: string
  isError?: boolean
  durationMs?: number
  /** Set when the call was refused before it ran, so a nested caller can tell a denial from a failure. */
  refused?: boolean
  hookContext?: string
  /** Machine-readable result, when the tool declared an `outputSchema`. */
  structured?: unknown
  /** True when the tool asked to end the turn without another model request. */
  terminate?: boolean
  /** Images the call returned; the words of the result are in `output`. */
  images?: ChatImage[]
}

/**
 * How many concurrency-safe calls of one reply run at once. Read per run, like the budget, so a
 * changed cap applies from the next reply without rebuilding the conversation's prompt.
 */
export const toolConcurrencyLimit = () =>
  readToolConcurrency(currentSettings()[settingsKeys.tools.maxConcurrency])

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
 * For calls that arrive one at a time: `runLimited` needs the whole list up front, which a script's
 * calls do not give us. The release it hands back is idempotent so a caller can free the slot in a
 * `finally` without racing the abort it caught.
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

      // One abort listener per waiter: a shared one would scan the queue on every fire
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
 * to the renderer as thumbnails.
 */
export const toolImagesOf = (result: AgentToolResult<unknown>): ChatImage[] =>
  result.content.flatMap((block) =>
    block.type === 'image' && block.data ? [{ mimeType: block.mimeType, data: block.data }] : [],
  )

/**
 * A single oversized picture is left to the text that described it, and one call never carries more
 * pictures, or bytes, than a message could.
 */
export const cappedToolImages = (images: readonly ChatImage[]): ChatImage[] => {
  const kept: ChatImage[] = []
  let bytes = 0

  for (const image of images) {
    const size = chatImageBytesOf(image.data)

    if (
      !isChatImageMimeType(image.mimeType) ||
      size > maxChatImageBytes ||
      kept.length >= maxChatImages ||
      bytes + size > maxChatImagesTotalBytes
    ) {
      continue
    }

    kept.push(image)
    bytes += size
  }

  return kept
}

/** Said the same way whether a rule refused the call or the user did, so the model reacts the same. */
export const deniedOutput = (tool: string) =>
  `The user denied permission for the "${tool}" call, so it did not run. Continue without it, or ask the user how to proceed.`
