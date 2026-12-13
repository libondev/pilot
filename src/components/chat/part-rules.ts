import type {
  ChatApprovalPause,
  ChatPart,
  ChatPicture,
  ChatSource,
  ChatToolPart,
} from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { sourcesOf } from '../../../shared/chat/tool-sources.js'
import { pictureToolOf } from '../../../shared/tools/generate-image.js'

/** Read alike by a call's own row and by the batch that folds it. */
type ToolStatus = 'running' | 'error' | 'completed'

export const toolStatus = (part: ChatToolPart, streaming?: boolean): ToolStatus => {
  if (isNil(part.output)) {
    return streaming === true ? 'running' : 'error'
  }

  return part.isError === true ? 'error' : 'completed'
}

/** The skill a call loaded, empty for any other call; the main process read it off the file, so a
 * plain file that happens to be called `SKILL.md` is not announced as one. */
export const skillNameOf = (part: ChatPart): string =>
  part.type === 'tool' ? (part.skill ?? '') : ''

/** An approval card takes the row's place, so its call must not be folded into a batch. */
export const heldForApproval = (
  part: ChatPart,
  approval: ChatApprovalPause | undefined,
  streaming?: boolean,
) =>
  streaming === true && part.type === 'tool' && isNil(part.output) && approval?.partId === part.id

/** `ordinal` numbers the reply's pictures from 1, and only for an output image. */
export type PartEntry = { part: ChatPart; ordinal?: number }

export const shownParts = (parts: readonly ChatPart[]) =>
  parts.filter(
    (part) => part.type !== 'tools' && part.type !== 'suggestions' && part.type !== 'changes',
  )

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
