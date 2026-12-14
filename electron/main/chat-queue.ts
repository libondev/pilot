import type { ChatImage, ChatQueuedPrompt } from '../../shared/chat/chat.js'
import { chatDatabase, transaction } from '../../shared/chat/chat-db.js'

/**
 * Prompts waiting for a conversation's run to end. They live here rather than in the renderer: the run
 * outlives the page, and a page that closes must not turn them into a draft. Rows in sessions.db, so a
 * restart recovers them without a second file and a deleted session cannot leave one behind.
 */

type QueuedPrompt = {
  id: string
  /** What the model is sent, already expanded. */
  text: string
  /** The box's shorthand when it differs from `text`. */
  display?: string
  images: readonly ChatImage[]
}

type PromptRow = {
  id: string
  text: string
  display: string | null
}

type ImageRow = {
  prompt_id: string
  mime_type: string
  name: string | null
  bytes: Uint8Array
}

const promptColumns = 'id, text, display'

const imagesOf = (sessionId: string): Map<string, ChatImage[]> => {
  const rows = chatDatabase()
    .prepare(
      `select prompt_id, mime_type, name, bytes from queued_prompt_images
       where session_id = ? order by prompt_id, position`,
    )
    .all(sessionId) as ImageRow[]

  const byPrompt = new Map<string, ChatImage[]>()

  for (const row of rows) {
    const images = byPrompt.get(row.prompt_id) ?? []

    images.push({
      data: Buffer.from(row.bytes).toString('base64'),
      mimeType: row.mime_type,
      ...(row.name ? { name: row.name } : {}),
    })
    byPrompt.set(row.prompt_id, images)
  }

  return byPrompt
}

const queueOf = (sessionId: string): QueuedPrompt[] => {
  const prompts = chatDatabase()
    .prepare(`select ${promptColumns} from queued_prompts where session_id = ? order by position`)
    .all(sessionId) as PromptRow[]

  if (!prompts.length) {
    return []
  }

  const images = imagesOf(sessionId)

  return prompts.map((prompt) => ({
    id: prompt.id,
    text: prompt.text,
    ...(prompt.display ? { display: prompt.display } : {}),
    images: images.get(prompt.id) ?? [],
  }))
}

/**
 * Replaces a session's whole queue. The prompts are a handful of small rows and the pictures follow
 * them through the cascade, so deleting and re-inserting costs one statement per row, not a rewrite of
 * every other session's queue.
 */
const write = (sessionId: string, queue: readonly QueuedPrompt[]) => {
  const db = chatDatabase()

  transaction(() => {
    db.prepare('delete from queued_prompts where session_id = ?').run(sessionId)

    const insertPrompt = db.prepare(
      'insert into queued_prompts (session_id, id, position, text, display) values (?, ?, ?, ?, ?)',
    )
    const insertImage = db.prepare(
      `insert into queued_prompt_images (session_id, prompt_id, position, mime_type, name, bytes)
       values (?, ?, ?, ?, ?, ?)`,
    )

    queue.forEach((prompt, position) => {
      insertPrompt.run(sessionId, prompt.id, position, prompt.text, prompt.display ?? null)

      prompt.images.forEach((image, index) => {
        insertImage.run(
          sessionId,
          prompt.id,
          index,
          image.mimeType,
          image.name ?? null,
          Buffer.from(image.data, 'base64'),
        )
      })
    })
  })
}

/** The state half: text and a picture count, never the bytes. */
export const queuedPromptsOf = (sessionId: string): readonly ChatQueuedPrompt[] => {
  const rows = chatDatabase()
    .prepare(
      `select id, text, display,
              (select count(*) from queued_prompt_images i
               where i.session_id = p.session_id and i.prompt_id = p.id) as imageCount
         from queued_prompts p where session_id = ? order by position`,
    )
    .all(sessionId) as (PromptRow & { imageCount: number })[]

  return rows.map((prompt) => ({
    id: prompt.id,
    text: prompt.text,
    ...(prompt.display ? { display: prompt.display } : {}),
    imageCount: prompt.imageCount,
  }))
}

export const enqueuePrompt = (sessionId: string, prompt: QueuedPrompt) => {
  write(sessionId, [...queueOf(sessionId), prompt])
}

/** The front of the queue: an interjected prompt goes before what is already waiting. */
export const enqueuePromptFirst = (sessionId: string, prompt: QueuedPrompt) => {
  write(sessionId, [prompt, ...queueOf(sessionId)])
}

export const shiftQueuedPrompt = (sessionId: string): QueuedPrompt | undefined => {
  const [first, ...rest] = queueOf(sessionId)

  if (first) {
    write(sessionId, rest)
  }

  return first
}

export const unshiftQueuedPrompt = (sessionId: string, prompt: QueuedPrompt) => {
  write(sessionId, [prompt, ...queueOf(sessionId)])
}

/** Removes one prompt and answers it, or undefined when the id is no longer queued. */
export const removeQueuedPrompt = (
  sessionId: string,
  promptId: string,
): QueuedPrompt | undefined => {
  const queue = queueOf(sessionId)
  const prompt = queue.find((entry) => entry.id === promptId)

  if (prompt) {
    write(
      sessionId,
      queue.filter((entry) => entry.id !== promptId),
    )
  }

  return prompt
}

/** Moves one prompt to the front, so the run's end sends it before the rest. */
export const promoteQueuedPrompt = (
  sessionId: string,
  promptId: string,
): QueuedPrompt | undefined => {
  const queue = queueOf(sessionId)
  const prompt = queue.find((entry) => entry.id === promptId)

  if (prompt) {
    write(sessionId, [prompt, ...queue.filter((entry) => entry.id !== promptId)])
  }

  return prompt
}
