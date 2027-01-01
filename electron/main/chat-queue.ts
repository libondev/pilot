import type {
  ChatAgentRef,
  ChatImage,
  ChatQueueDrainMode,
  ChatQueuePromptMode,
  ChatQueuedPrompt,
  ChatSessionRef,
} from '../../shared/chat/chat.js'
import { chatDatabase, transaction } from '../../shared/chat/chat-db.js'
import {
  chatImageBytesOf,
  chatQueuePolicyOf,
  chatSessionIdPattern,
  isValidAgentRef,
  maxChatAgentRefs,
  maxChatSessionRefs,
} from '../../shared/chat/chat.js'
import { isRecord } from '../../shared/core/guards.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { currentSettings } from './settings-store.js'

export const currentQueuePolicy = () => {
  const settings = currentSettings()

  return chatQueuePolicyOf({
    afterFailedRun: settings[settingsKeys.chat.afterFailedRun],
    steeringMode: settings[settingsKeys.chat.steeringMode],
    followUpMode: settings[settingsKeys.chat.followUpMode],
  })
}

/**
 * Prompts waiting for a conversation's run to end. They live here rather than in the renderer: the run
 * outlives the page, and a page that closes must not turn them into a draft. Rows in sessions.db, so a
 * restart recovers them without a second file and a deleted session cannot leave one behind.
 */

export type QueuedPrompt = {
  id: string
  /** What the model is sent, already expanded. */
  text: string
  /** The box's shorthand when it differs from `text`. */
  display?: string
  images: readonly ChatImage[]
  sessionRefs?: readonly ChatSessionRef[]
  agentRefs?: readonly ChatAgentRef[]
  mode?: ChatQueuePromptMode
  internal?: boolean
}

type PromptRow = {
  id: string
  text: string
  display: string | null
  session_refs: string | null
  agent_refs: string | null
  mode: string | null
  internal: number | null
}

const modeOf = (raw: string | null | undefined): ChatQueuePromptMode =>
  raw === 'steer' ? 'steer' : 'followUp'

type ImageRow = {
  prompt_id: string
  mime_type: string
  name: string | null
  bytes: Uint8Array
}

const promptColumns = 'id, text, display, session_refs, agent_refs, mode, internal'

const parseSessionRefs = (raw: string | null): ChatSessionRef[] => {
  if (!raw) {
    return []
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    if (!Array.isArray(parsed)) {
      return []
    }

    const seen = new Set<string>()
    const refs: ChatSessionRef[] = []

    for (const entry of parsed) {
      if (
        !isRecord(entry) ||
        typeof entry.sessionId !== 'string' ||
        !chatSessionIdPattern.test(entry.sessionId) ||
        typeof entry.title !== 'string' ||
        seen.has(entry.sessionId)
      ) {
        continue
      }

      seen.add(entry.sessionId)
      refs.push({ sessionId: entry.sessionId, title: entry.title })

      if (refs.length >= maxChatSessionRefs) {
        break
      }
    }

    return refs
  } catch {
    return []
  }
}

const parseAgentRefs = (raw: string | null): ChatAgentRef[] => {
  if (!raw) {
    return []
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    if (!Array.isArray(parsed)) {
      return []
    }

    const seen = new Set<string>()
    const refs: ChatAgentRef[] = []

    for (const entry of parsed) {
      if (!isValidAgentRef(entry) || seen.has(entry.agentId)) {
        continue
      }

      seen.add(entry.agentId)
      refs.push({ agentId: entry.agentId, name: entry.name })

      if (refs.length >= maxChatAgentRefs) {
        break
      }
    }

    return refs
  } catch {
    return []
  }
}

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

  return prompts.map((prompt) => {
    const sessionRefs = parseSessionRefs(prompt.session_refs)
    const agentRefs = parseAgentRefs(prompt.agent_refs)

    return {
      id: prompt.id,
      text: prompt.text,
      ...(prompt.display ? { display: prompt.display } : {}),
      images: images.get(prompt.id) ?? [],
      ...(sessionRefs.length ? { sessionRefs } : {}),
      ...(agentRefs.length ? { agentRefs } : {}),
      mode: modeOf(prompt.mode),
      ...(prompt.internal === 1 ? { internal: true } : {}),
    }
  })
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
      'insert into queued_prompts (session_id, id, position, text, display, session_refs, agent_refs, mode, internal) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const insertImage = db.prepare(
      `insert into queued_prompt_images (session_id, prompt_id, position, mime_type, name, bytes)
       values (?, ?, ?, ?, ?, ?)`,
    )

    queue.forEach((prompt, position) => {
      insertPrompt.run(
        sessionId,
        prompt.id,
        position,
        prompt.text,
        prompt.display ?? null,
        prompt.sessionRefs?.length ? JSON.stringify(prompt.sessionRefs) : null,
        prompt.agentRefs?.length ? JSON.stringify(prompt.agentRefs) : null,
        modeOf(prompt.mode),
        prompt.internal ? 1 : 0,
      )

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

/** The state half: text and counts, never the bytes. */
export const queuedPromptsOf = (sessionId: string): readonly ChatQueuedPrompt[] => {
  const rows = chatDatabase()
    .prepare(
      `select id, text, display, session_refs, agent_refs, mode, internal,
              (select count(*) from queued_prompt_images i
               where i.session_id = p.session_id and i.prompt_id = p.id) as imageCount
         from queued_prompts p where session_id = ? order by position`,
    )
    .all(sessionId) as (PromptRow & { imageCount: number })[]

  return rows.map((prompt) => {
    const sessionRefCount = parseSessionRefs(prompt.session_refs).length
    const agentRefCount = parseAgentRefs(prompt.agent_refs).length

    return {
      id: prompt.id,
      text: prompt.text,
      ...(prompt.display ? { display: prompt.display } : {}),
      imageCount: prompt.imageCount,
      mode: modeOf(prompt.mode),
      ...(prompt.internal === 1 ? { internal: true } : {}),
      ...(sessionRefCount > 0 ? { sessionRefCount } : {}),
      ...(agentRefCount > 0 ? { agentRefCount } : {}),
    }
  })
}

export const enqueuePrompt = (sessionId: string, prompt: QueuedPrompt) => {
  write(sessionId, [...queueOf(sessionId), prompt])
}

/** Inserts a steered prompt after any leading steers and before follow-ups, keeping steer order. */
export const enqueueSteerPrompt = (sessionId: string, prompt: QueuedPrompt) => {
  const queue = queueOf(sessionId)
  const insertAt = queue.findIndex((entry) => entry.mode !== 'steer')
  const steered: QueuedPrompt = { ...prompt, mode: 'steer' }

  if (insertAt === -1) {
    write(sessionId, [...queue, steered])
    return
  }

  write(sessionId, [...queue.slice(0, insertAt), steered, ...queue.slice(insertAt)])
}

/** The steered prompts ready to be absorbed at the next boundary, without removing them. */
export const peekSteerPrompts = (sessionId: string, mode: ChatQueueDrainMode): QueuedPrompt[] => {
  const steers = queueOf(sessionId).filter((entry) => entry.mode === 'steer')

  return mode === 'all' ? steers : steers.slice(0, 1)
}

type QueueBatchLimits = {
  maxImages: number
  maxImageBytes: number
  maxSessionRefs: number
  maxAgentRefs: number
}

/**
 * Shifts the next prompt or a merged batch from the head of the queue. In `all` mode the first item
 * is always taken; following items join only while combined attachments stay within `limits`.
 */
export const shiftQueuedPrompts = (
  sessionId: string,
  mode: ChatQueueDrainMode,
  limits?: QueueBatchLimits,
): QueuedPrompt[] => {
  const queue = queueOf(sessionId)

  if (!queue.length) {
    return []
  }

  if (mode === 'one') {
    const [first, ...rest] = queue
    write(sessionId, rest)
    return [first]
  }

  const taken: QueuedPrompt[] = []
  let imageCount = 0
  let imageBytes = 0
  const sessionRefIds = new Set<string>()
  const agentRefIds = new Set<string>()

  for (const entry of queue) {
    const entryBytes = entry.images.reduce((sum, img) => sum + chatImageBytesOf(img.data), 0)
    const nextImageCount = imageCount + entry.images.length
    const nextImageBytes = imageBytes + entryBytes
    const nextRefs = new Set(sessionRefIds)
    const nextAgentRefs = new Set(agentRefIds)

    for (const ref of entry.sessionRefs ?? []) {
      nextRefs.add(ref.sessionId)
    }

    for (const ref of entry.agentRefs ?? []) {
      nextAgentRefs.add(ref.agentId)
    }

    if (taken.length > 0 && Boolean(entry.internal) !== Boolean(taken[0]?.internal)) {
      break
    }

    if (
      taken.length > 0 &&
      limits &&
      (nextImageCount > limits.maxImages ||
        nextImageBytes > limits.maxImageBytes ||
        nextRefs.size > limits.maxSessionRefs ||
        nextAgentRefs.size > limits.maxAgentRefs)
    ) {
      break
    }

    taken.push(entry)
    imageCount = nextImageCount
    imageBytes = nextImageBytes
    for (const id of nextRefs) {
      sessionRefIds.add(id)
    }
    for (const id of nextAgentRefs) {
      agentRefIds.add(id)
    }
  }

  write(sessionId, queue.slice(taken.length))
  return taken
}

export const unshiftQueuedPrompts = (sessionId: string, prompts: readonly QueuedPrompt[]) => {
  if (!prompts.length) {
    return
  }

  write(sessionId, [...prompts, ...queueOf(sessionId)])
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

/** Removes all queued prompts whose id is in `ids` and returns how many were removed. */
export const removeQueuedPrompts = (sessionId: string, ids: ReadonlySet<string>): number => {
  if (!ids.size) {
    return 0
  }

  const queue = queueOf(sessionId)
  const remaining = queue.filter((entry) => !ids.has(entry.id))
  const removed = queue.length - remaining.length

  if (removed > 0) {
    write(sessionId, remaining)
  }

  return removed
}

/** Deletes every queued prompt for a session (images cascade via FK) and returns the count. */
export const clearQueuedPrompts = (sessionId: string): number => {
  const result = chatDatabase()
    .prepare('delete from queued_prompts where session_id = ?')
    .run(sessionId)

  return Number(result.changes)
}

/** Moves one prompt to the front, so the next boundary sends it before the rest; a promotion steers. */
export const promoteQueuedPrompt = (
  sessionId: string,
  promptId: string,
  mode: ChatQueuePromptMode = 'steer',
): QueuedPrompt | undefined => {
  const queue = queueOf(sessionId)
  const prompt = queue.find((entry) => entry.id === promptId)

  if (prompt) {
    const promoted = { ...prompt, mode }

    write(sessionId, [promoted, ...queue.filter((entry) => entry.id !== promptId)])

    return promoted
  }

  return undefined
}
