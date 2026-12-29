import type {
  ChatApprovalPause,
  ChatPart,
  ChatPicture,
  ChatPromptPart,
  ChatQueuedPrompt,
  ChatSource,
  ChatToolPart,
} from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { sourcesOf } from '../../../shared/chat/tool-sources.js'
import { isRecord } from '../../../shared/core/guards.js'
import { splitFrontmatter } from '../../../shared/core/text-format.js'
import { pictureToolOf } from '../../../shared/tools/generate-image.js'

/** Read alike by a call's own row and by the batch that folds it. */
type ToolStatus = 'running' | 'error' | 'completed'

export const toolStatus = (part: ChatToolPart, streaming?: boolean): ToolStatus => {
  if (isNil(part.output)) {
    return streaming === true ? 'running' : 'error'
  }

  return part.isError === true ? 'error' : 'completed'
}

export const parseToolInput = (input: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(input)

    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const pathOf = (input: string): string => {
  const path = parseToolInput(input)?.path

  return typeof path === 'string' ? path : ''
}

const fieldOf = (head: string, key: string): string => {
  const raw = new RegExp(`^\\s*${key}:[ \\t]*(.*)$`, 'm').exec(head)?.[1] ?? ''

  return raw.trim().replace(/^(['"])(.*)\1$/, '$2')
}

/** The skill a `read` loaded: a `SKILL.md` with the description frontmatter a skill requires. */
export const skillNameOf = (part: ChatPart): string => {
  if (part.type !== 'tool' || part.name !== 'read' || !part.output) {
    return ''
  }

  const segments = pathOf(part.input)
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)

  if (segments.pop()?.toLowerCase() !== 'skill.md') {
    return ''
  }

  const head = splitFrontmatter(part.output).head

  if (!fieldOf(head, 'description')) {
    return ''
  }

  return fieldOf(head, 'name') || (segments.pop() ?? '')
}

/**
 * An approval card takes the row's place, so its call must not be folded into a batch. A card
 * restored after a restart stands over the call even though its row was already closed as interrupted.
 */
export const heldForApproval = (
  part: ChatPart,
  approval: ChatApprovalPause | undefined,
  streaming?: boolean,
) => {
  if (part.type !== 'tool' || approval?.partId !== part.id) {
    return false
  }

  if (approval.restored === true) {
    return true
  }

  return streaming === true && isNil(part.output)
}

/** `ordinal` numbers the reply's pictures from 1, and only for an output image. */
export type PartEntry = { part: ChatPart; ordinal?: number }

/** Hash and a trailing slash do not make a page a second source. */
const sourceKey = (url: string) => {
  try {
    const parsed = new URL(url)

    return `${parsed.host}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`
  } catch {
    return url
  }
}

/** The pages a reply read, in first-seen order, with repeats across calls collapsed. */
export const sourcesOfParts = (parts: readonly ChatPart[]): ChatSource[] => {
  const seen = new Set<string>()
  const sources: ChatSource[] = []

  for (const part of parts) {
    if (part.type !== 'tool') {
      continue
    }

    for (const source of part.sources ?? sourcesOf(part.name, part.output) ?? []) {
      const key = sourceKey(source.url)

      if (seen.has(key)) {
        continue
      }

      seen.add(key)
      sources.push(source)
    }
  }

  return sources
}

/** A reply reads as blocks: prose stands alone, consecutive steps fold into one batch wherever the run
 * speaks to the reader again, and consecutive pictures read as one set. A block's key is its first
 * part, which stays put while a batch grows at its tail — that is what keeps a fold open as parts are
 * appended. */
type PartBlock =
  | { kind: 'part'; key: string; entry: PartEntry }
  | { kind: 'steps'; key: string; entries: PartEntry[]; live: boolean }
  | { kind: 'gallery'; key: string; entries: PartEntry[] }

type GroupOptions = {
  /** A batch that ends on this part is still in flight. */
  liveId: string
  approval?: ChatApprovalPause
  streaming?: boolean
}

/** A generated picture is the answer, not a step of one: it keeps its own card outside a batch. */
const isStep = (part: ChatPart) =>
  part.type === 'thinking' || (part.type === 'tool' && !pictureToolOf(part.name)?.answer)

export const groupParts = (parts: readonly ChatPart[], options: GroupOptions): PartBlock[] => {
  const blocks: PartBlock[] = []
  let run: PartEntry[] = []
  let gallery: PartEntry[] = []
  let images = 0

  const flushRun = () => {
    const first = run[0]

    if (!first) {
      return
    }

    blocks.push(
      run.length > 1
        ? {
            kind: 'steps',
            key: `steps:${first.part.id}`,
            entries: run,
            live: run.at(-1)?.part.id === options.liveId,
          }
        : { kind: 'part', key: `part:${first.part.id}`, entry: first },
    )

    run = []
  }

  const flushGallery = () => {
    const first = gallery[0]

    if (!first) {
      return
    }

    blocks.push({ kind: 'gallery', key: `gallery:${first.part.id}`, entries: gallery })
    gallery = []
  }

  const flush = () => {
    flushRun()
    flushGallery()
  }

  for (const part of parts) {
    const entry: PartEntry = {
      part,
      ordinal: part.type === 'output-image' ? ++images : undefined,
    }

    if (isStep(part) && !heldForApproval(part, options.approval, options.streaming)) {
      flushGallery()
      run.push(entry)
      continue
    }

    if (part.type === 'output-image') {
      flushRun()
      gallery.push(entry)
      continue
    }

    flush()
    blocks.push({ kind: 'part', key: `part:${part.id}`, entry })
  }

  flush()

  return blocks
}

export const partsOf = (entries: readonly PartEntry[]) => entries.map((entry) => entry.part)

/** Display label for a queued or steered prompt bubble. */
export const queuedPromptLabel = (
  prompt: Pick<
    ChatQueuedPrompt,
    'display' | 'text' | 'imageCount' | 'sessionRefCount' | 'agentRefCount'
  >,
  t: (key: string, named: Record<string, number>, plural?: number) => string,
): string => {
  if (prompt.display) {
    return prompt.display
  }

  if (prompt.text) {
    return prompt.text
  }

  if (prompt.imageCount) {
    return t('chat.imageCount', { count: prompt.imageCount })
  }

  if (prompt.sessionRefCount) {
    return t('chat.sessionRef.count', { count: prompt.sessionRefCount }, prompt.sessionRefCount)
  }

  return prompt.agentRefCount
    ? t('chat.agentRef.count', { count: prompt.agentRefCount }, prompt.agentRefCount)
    : ''
}

export type ReplySegment =
  | { kind: 'reply'; key: string; parts: ChatPart[]; last: boolean }
  | { kind: 'prompt'; key: string; part: ChatPromptPart; last: boolean }

/**
 * A steered prompt splits its reply into surrounding assistant segments. The trailing segment is
 * always a reply so the message's footer and status have a bubble to sit in.
 */
export const splitReplySegments = (parts: readonly ChatPart[] | undefined): ReplySegment[] => {
  const segments: ReplySegment[] = []
  let current: ChatPart[] = []

  const flush = () => {
    if (!current.length) {
      return
    }

    segments.push({ kind: 'reply', key: `reply:${current[0]!.id}`, parts: current, last: false })
    current = []
  }

  for (const part of parts ?? []) {
    if (part.type === 'prompt') {
      flush()
      segments.push({ kind: 'prompt', key: `prompt:${part.id}`, part, last: false })
      continue
    }

    current.push(part)
  }

  flush()

  if (segments.at(-1)?.kind !== 'reply') {
    segments.push({ kind: 'reply', key: 'reply:end', parts: [], last: false })
  }

  segments[segments.length - 1]!.last = true

  return segments
}

/** The pictures one call returned, drawn outside every fold; the call keeps its arguments and text. */
export type ToolMedia = {
  partId: string
  name: string
  /** Every picture of the call, in the order it returned them. */
  images: readonly ChatPicture[]
}

/** A picture that is the answer draws in its own card, at the size it was made for; the rest join the
 * reply's gallery, every frame of a live view included. */
export const mediaOf = (parts: readonly ChatPart[]): ToolMedia[] =>
  parts.flatMap((part) =>
    part.type === 'tool' && part.images?.length && !pictureToolOf(part.name)?.answer
      ? [{ partId: part.id, name: part.name, images: part.images }]
      : [],
  )

/** Every picture the reply's steps returned, in the order the calls made them. */
export const mediaImagesOf = (media: readonly ToolMedia[]) => media.flatMap((group) => group.images)
